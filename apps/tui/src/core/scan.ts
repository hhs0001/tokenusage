/**
 * Scan operation for discovering and normalizing sessions.
 * 
 * Implements the architecture: discover -> parse -> normalize -> dedupe
 * 
 * The dedupe stage is explicit and can be optionally skipped by setting
 * includeSynced=true in scan options.
 */

import type {
  SourceAdapter,
  ScanOptions,
  ScanResult,
  ParseResult,
  NormalizedSessionPayload,
  CostEnrichmentResult,
} from "./types";
import { getAdapter, getAllAdapters } from "./registry";
import { dedupeSessions, loadSyncState, type DedupeResult, type SyncState } from "./dedupe";
import { getCachedParseResult, saveCachedParseResult } from "./scanCache";
import { enrichWithCost } from "./costEnrichment";

/**
 * Result of a scan with dedupe applied.
 * This is the full scan flow result that includes dedupe information.
 */
export interface ScanWithDedupeResult extends ScanResult {
  /** Result of the dedupe stage */
  dedupe: DedupeResult;
  /** Sessions ready to send (new only, unless includeSynced was true) */
  sessionsToSend: NormalizedSessionPayload[];
  /** Result of cost enrichment from models.dev */
  costEnrichment?: CostEnrichmentResult;
}

/**
 * Run a scan operation using a specific adapter.
 * 
 * Flow: discover -> parse -> normalize
 * (Dedupe is applied separately via scanWithDedupe for explicit staging)
 */
export async function scanWithAdapter(
  adapter: SourceAdapter,
  options: ScanOptions = {}
): Promise<ScanResult> {
  const discovery = await adapter.discover(options.path ?? "");
  const parsed: ParseResult[] = [];
  const normalized: NormalizedSessionPayload[] = [];
  let skippedCount = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  
  // Limit sessions if specified
  const sessions = options.limit
    ? discovery.sessions.slice(0, options.limit)
    : discovery.sessions;
  
  // Parse and normalize each session
  for (const session of sessions) {
    const cachedParseResult = getCachedParseResult(adapter.sourceApp, session);
    const parseResult = cachedParseResult ?? await adapter.parse(session);

    if (cachedParseResult) {
      cacheHits++;
    } else {
      cacheMisses++;
      saveCachedParseResult(adapter.sourceApp, session, parseResult);
    }

    parsed.push(parseResult);
    
    if (!parseResult.success || !parseResult.session) {
      skippedCount++;
      continue;
    }
    
    const normalizeResult = adapter.normalize(
      parseResult.session,
      parseResult.sourcePath
    );
    
    if (!normalizeResult.success) {
      skippedCount++;
      continue;
    }
    
    normalized.push(normalizeResult.payload!);
  }

  // Stage 5: Cost enrichment from models.dev
  const costEnrichment = await enrichWithCost(normalized);
  
  return {
    discovery,
    parsed,
    normalized: costEnrichment.payloads,
    costEnrichment,
    stats: {
      discovered: discovery.sessions.length,
      parsed: parsed.filter((p) => p.success).length,
      normalized: normalized.length,
      errors: discovery.errors.length,
      skipped: skippedCount,
      cacheHits,
      cacheMisses,
    },
  };
}

/**
 * Run the full scan flow with explicit dedupe stage.
 * 
 * Architecture: discover -> parse -> normalize -> dedupe
 * 
 * This is the recommended scan function for the CLI workflow as it
 * makes the dedupe stage explicit and provides clear feedback about
 * which sessions are new vs already synced.
 */
export async function scanWithDedupe(
  adapter: SourceAdapter,
  options: ScanOptions = {}
): Promise<ScanWithDedupeResult> {
  // Stage 1-3: discover -> parse -> normalize
  const scanResult = await scanWithAdapter(adapter, options);
  
  // Stage 4: dedupe
  const syncState = loadSyncState();
  
  // If includeSynced is true, skip dedupe and return all sessions
  let dedupeResult: DedupeResult;
  let sessionsToSend: NormalizedSessionPayload[];
  
  if (options.includeSynced) {
    // Skip dedupe - all sessions are included
    dedupeResult = {
      newSessions: scanResult.normalized,
      duplicateSessions: [],
      totalInput: scanResult.normalized.length,
      syncState,
    };
    sessionsToSend = scanResult.normalized;
  } else {
    // Apply dedupe
    dedupeResult = dedupeSessions(scanResult.normalized, syncState);
    sessionsToSend = dedupeResult.newSessions;
  }
  
  return {
    ...scanResult,
    dedupe: dedupeResult,
    sessionsToSend,
    stats: {
      ...scanResult.stats,
      // Add dedupe stats
      duplicates: dedupeResult.duplicateSessions.length,
      new: dedupeResult.newSessions.length,
    } as ScanResult["stats"] & { duplicates: number; new: number },
  };
}

/**
 * Scan for Claude Code sessions (convenience function).
 */
export async function scanClaudeCode(
  options: ScanOptions = {}
): Promise<ScanResult> {
  const adapter = getAdapter("claude-code");
  
  if (!adapter) {
    return {
      discovery: {
        sourceApp: "claude-code",
        sessions: [],
        errors: [
          {
            path: "",
            message: "Claude Code adapter not available",
            recoverable: false,
          },
        ],
        scannedPath: "",
      },
      parsed: [],
      normalized: [],
      stats: {
        discovered: 0,
        parsed: 0,
        normalized: 0,
        errors: 1,
      },
    };
  }
  
  return scanWithAdapter(adapter, options);
}

/**
 * Scan all available sources.
 */
export async function scanAllSources(
  options: ScanOptions = {}
): Promise<Map<string, ScanResult>> {
  const results = new Map<string, ScanResult>();
  const adapters = getAllAdapters();
  
  for (const adapter of adapters) {
    const result = await scanWithAdapter(adapter, options);
    results.set(adapter.sourceApp, result);
  }
  
  return results;
}
