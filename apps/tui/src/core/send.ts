/**
 * Send operation for ingesting normalized sessions into the backend.
 * 
 * Orchestrates the full pipeline:
 * 1. Load configuration
 * 2. Scan for sessions (discover -> parse -> normalize -> dedupe)
 * 3. Send to backend with authentication
 * 4. Mark sessions as sent locally
 * 5. Report results with actionable feedback
 */

import type { ScanResult, ScanWithDedupeResult, NormalizedSessionPayload } from "./types";
import { loadConfig, validateConfig, updateLastSync, redactApiKey } from "./config";
import { getAdapter } from "./registry";
import { scanWithDedupe } from "./scan";
import { markSessionsSent, getSyncStats } from "./dedupe";
import { sendIngestionRequest, formatIngestionResponse, checkBackendHealth } from "./transport";
import type { IngestionResponse } from "@tokenusage/backend/contract";
import { createClaudeCodeArtifactAdapter } from "../adapters/claudeCode";

/**
 * Options for the send operation.
 */
export interface SendOptions {
  /** Custom path to scan (defaults to Claude Code default) */
  path?: string;
  /** Maximum sessions to send */
  limit?: number;
  /** Force sending even if token data is incomplete */
  force?: boolean;
  /** Dry run - don't actually send */
  dryRun?: boolean;
  /** Source app to scan (defaults to claude-code) */
  sourceApp?: string;
  /** Include already-synced sessions (skip local dedupe) */
  includeSynced?: boolean;
  /** Claude Code scan mode */
  mode?: "sessions" | "artifacts";
  /** Include debug details about bad sessions */
  debug?: boolean;
}

/**
 * Result of the send operation.
 */
export interface SendResult {
  /** Whether the operation succeeded */
  success: boolean;
  /** Whether the operation completed with only non-fatal skips/warnings */
  softFailure?: boolean;
  /** Human-readable summary */
  message: string;
  /** Scan result if available */
  scanResult?: ScanWithDedupeResult;
  /** Ingestion response if available */
  ingestionResponse?: IngestionResponse;
  /** Warnings encountered */
  warnings: string[];
  /** Local dedupe stats */
  dedupeStats?: {
    localDuplicates: number;
    newSessions: number;
  };
}

function formatDebugFailures(scanResult: ScanWithDedupeResult): string {
  const parseFailures = scanResult.parsed.filter((item) => !item.success);
  const parsedPaths = new Set(
    scanResult.parsed
      .filter((item) => item.success)
      .map((item) => item.sourcePath)
  );
  const normalizedPaths = new Set(scanResult.normalized.map((item) => item.sourcePath).filter(Boolean));
  const normalizeFailures = scanResult.parsed.filter(
    (item) => item.success && item.sourcePath && parsedPaths.has(item.sourcePath) && !normalizedPaths.has(item.sourcePath)
  );

  const lines: string[] = [];

  if (parseFailures.length > 0) {
    lines.push("Parse failures:");
    for (const failure of parseFailures.slice(0, 20)) {
      lines.push(`  - ${failure.sourceSessionId}`);
      lines.push(`    ${failure.error ?? "Unknown parse error"}`);
      lines.push(`    ${failure.sourcePath}`);
    }
  }

  if (normalizeFailures.length > 0) {
    lines.push("Normalization failures:");
    for (const failure of normalizeFailures.slice(0, 20)) {
      lines.push(`  - ${failure.sourceSessionId}`);
      lines.push(`    Could not normalize parsed session`);
      lines.push(`    ${failure.sourcePath}`);
    }
  }

  return lines.join("\n");
}

/**
 * Execute the send operation.
 * 
 * This is the main entry point for sending usage data to the backend.
 * Uses the full pipeline: discover -> parse -> normalize -> dedupe -> send
 */
export async function sendSessions(options: SendOptions = {}): Promise<SendResult> {
  const warnings: string[] = [];
  const sourceApp = options.sourceApp ?? "claude-code";

  // Step 1: Load and validate configuration
  const config = loadConfig();
  
  if (!config) {
    return {
      success: false,
      message:
        "Not configured. Run:\n" +
        "  tokenusage config <deployment-url> <api-key>\n\n" +
        "Get these values from the dashboard.",
      warnings,
    };
  }

  const validation = validateConfig(config);
  
  if (!validation.valid) {
    return {
      success: false,
      message:
        `Configuration is invalid:\n${validation.errors.join("\n")}\n\n` +
        "Please reconfigure with:\n" +
        "  tokenusage config <deployment-url> <api-key>",
      warnings,
    };
  }

  // Step 2: Scan for sessions with explicit dedupe stage
  let scanResult: ScanWithDedupeResult;
  const mode = options.mode ?? "sessions";
  
  if (sourceApp === "claude-code" || !options.sourceApp) {
    const adapter = mode === "artifacts"
      ? createClaudeCodeArtifactAdapter()
      : getAdapter("claude-code");
    if (!adapter) {
      return {
        success: false,
        message: "Claude Code adapter not available",
        warnings,
      };
    }
    
    scanResult = await scanWithDedupe(adapter, {
      path: options.path,
      limit: options.limit,
      includeSynced: options.includeSynced,
    });
  } else {
    const adapter = getAdapter(sourceApp as Parameters<typeof getAdapter>[0]);
    if (!adapter) {
      return {
        success: false,
        message: `Unknown source: ${sourceApp}. Available: claude-code, codex, factory-droid, opencode`,
        warnings,
      };
    }

    scanResult = await scanWithDedupe(adapter, {
      path: options.path,
      limit: options.limit,
      includeSynced: options.includeSynced,
    });
  }

  // Check for scan errors
  if (scanResult.discovery.errors.length > 0 && scanResult.normalized.length === 0) {
    const errorMessages = scanResult.discovery.errors
      .map((e) => `  ${e.path}: ${e.message}`)
      .join("\n");
    
    return {
      success: false,
      message: `Scan failed:\n${errorMessages}${options.debug ? `\n\n${formatDebugFailures(scanResult)}` : ""}`,
      scanResult,
      warnings,
    };
  }

  // Check for no sessions to send
  if (scanResult.sessionsToSend.length === 0) {
    // Check if it's because all sessions were duplicates
    const localDuplicates = scanResult.dedupe.duplicateSessions.length;
    
    if (localDuplicates > 0) {
      return {
        success: true,
        message:
          `No new sessions to send.\n` +
          `  Already synced locally: ${localDuplicates}\n` +
          `  Use --include-synced to send anyway.`,
        scanResult,
        warnings,
        dedupeStats: {
          localDuplicates,
          newSessions: 0,
        },
      };
    }
    
    const hasData = scanResult.discovery.sessions.length > 0;
    
    return {
      success: hasData,
      message: hasData
        ? "Sessions discovered but none could be normalized. Check the scan output for errors."
        : "No sessions found to send.",
      scanResult,
      warnings,
    };
  }

  // Step 3: Check for incomplete token data warnings
  const incompleteTokenSessions = scanResult.sessionsToSend.filter(
    (session) => !session.inputTokens && !session.outputTokens && !session.totalTokens
  );
  let sessionsToSend = scanResult.sessionsToSend;

  if (incompleteTokenSessions.length > 0 && !options.force) {
    const sourceHint = sourceApp === "codex"
      ? "Some Codex session logs may not include token_count events for every session."
      : sourceApp === "factory-droid"
      ? "Factory Droid token usage is read from sibling .settings.json files, so sessions without that metadata may have incomplete counts."
      : sourceApp === "opencode"
      ? "Some OpenCode sessions may have message files without model/provider metadata, which are skipped during aggregation."
      : "This may be due to streaming placeholder values in Claude Code JSONL logs.";

    const warningPrefix = sourceApp === "factory-droid"
      ? `WARNING: ${incompleteTokenSessions.length} Factory Droid session(s) have incomplete token data and will be skipped.\n`
      : `WARNING: ${incompleteTokenSessions.length} session(s) have incomplete token data and will be skipped.\n`;
    const warningSuffix = sourceApp === "factory-droid"
      ? "Use --force to include them anyway."
      : "Use --force to send them anyway.";
    const incompleteIds = new Set(incompleteTokenSessions.map((session) => session.sourceSessionId));
    sessionsToSend = scanResult.sessionsToSend.filter((session) => !incompleteIds.has(session.sourceSessionId));

    warnings.push(
      warningPrefix +
      `${sourceHint}\n` +
      "See: https://gille.ai/en/blog/claude-code-jsonl-logs-undercount-tokens/\n" +
      warningSuffix
    );

    if (sessionsToSend.length === 0) {
      return {
        success: true,
        softFailure: true,
        message:
          `No complete ${sourceApp} sessions are ready to send.\n` +
          `Skipped incomplete sessions: ${incompleteTokenSessions.length}` +
          (options.debug
            ? `\n\nIncomplete sessions:\n${incompleteTokenSessions
                .slice(0, 20)
                .map((session) => `  - ${session.sourceSessionId}\n    ${session.sourcePath ?? "(no path)"}`)
                .join("\n")}` : ""),
        scanResult,
        warnings,
        dedupeStats: {
          localDuplicates: scanResult.dedupe.duplicateSessions.length,
          newSessions: 0,
        },
      };
    }
  }

  // Step 4: Dry run check
  if (options.dryRun) {
    const localDuplicates = scanResult.dedupe.duplicateSessions.length;
    
    return {
      success: true,
      message:
        `Dry run - would send ${sessionsToSend.length} sessions:\n` +
        formatSessionSummary(sessionsToSend) +
        (sourceApp === "factory-droid" && incompleteTokenSessions.length > 0 && !options.force
          ? `\n\nSkipped incomplete sessions: ${incompleteTokenSessions.length}`
          : "") +
        (localDuplicates > 0 ? `\n\nAlready synced locally: ${localDuplicates}` : ""),
      scanResult,
      warnings,
      dedupeStats: {
        localDuplicates,
        newSessions: sessionsToSend.length,
      },
    };
  }

  // Step 5: Send to backend
  const transportResult = await sendIngestionRequest(
    {
      deploymentUrl: config.deploymentUrl,
      apiKey: config.apiKey,
    },
    sessionsToSend
  );

  // Step 6: Handle transport errors
  if (!transportResult.success) {
    // Check if this is an auth failure
    const isAuthError = 
      transportResult.error?.toLowerCase().includes("authentication") ||
      transportResult.error?.toLowerCase().includes("invalid api key") ||
      transportResult.error?.toLowerCase().includes("api key is revoked");

    let actionableMessage = transportResult.error || "Unknown error";
    
    if (isAuthError) {
      actionableMessage =
        `${transportResult.error}\n\n` +
        "Your API key may be invalid or revoked. Please:\n" +
        "1. Check your API keys in the dashboard\n" +
        "2. Generate a new key if needed\n" +
        "3. Update your CLI config:\n" +
        "   tokenusage config <deployment-url> <new-api-key>";
    } else if (transportResult.error?.toLowerCase().includes("network")) {
      actionableMessage =
        `${transportResult.error}\n\n` +
        "Please check:\n" +
        "1. Your internet connection\n" +
        "2. The deployment URL is correct\n" +
        "3. The Convex deployment is running";
    }

    return {
      success: false,
      message: actionableMessage,
      scanResult,
      warnings,
    };
  }

  const ingestionResponse = transportResult.data!;

  // Step 7: Mark successfully processed sessions as sent locally
  if (ingestionResponse.success) {
    const processedSessions = sessionsToSend.filter((session) =>
      ingestionResponse.results?.some(
        (r) => r.sourceSessionId === session.sourceSessionId && r.status === "processed"
      )
    );
    
    if (processedSessions.length > 0) {
      markSessionsSent(processedSessions);
    }
    
    // Update last sync timestamp
    if (ingestionResponse.processed > 0) {
      updateLastSync();
    }
  }

  // Step 8: Build success message
  let message = formatIngestionResponse(ingestionResponse);
  
  // Add local dedupe info
  const localDuplicates = scanResult.dedupe.duplicateSessions.length;
  if (localDuplicates > 0) {
    message += `\n\nAlready synced locally: ${localDuplicates}`;
  }
  
  // Add warning about incomplete token data if present
  if (incompleteTokenSessions.length > 0) {
    const skippedCount = scanResult.sessionsToSend.length - sessionsToSend.length;
    message += `\n\nNote: ${incompleteTokenSessions.length} session(s) had incomplete token data.`;
    if (!options.force && skippedCount > 0) {
      message += `\nSkipped incomplete sessions: ${skippedCount}`;
    }
  }

  return {
    success: ingestionResponse.success,
    message,
    scanResult,
    ingestionResponse,
      warnings,
      dedupeStats: {
        localDuplicates,
        newSessions: sessionsToSend.length,
      },
    };
  }

/**
 * Check if the send operation can proceed (config and backend connectivity).
 */
export async function checkSendReadiness(): Promise<{
  ready: boolean;
  issues: string[];
}> {
  const issues: string[] = [];

  // Check config
  const config = loadConfig();
  
  if (!config) {
    issues.push("Not configured. Run: tokenusage config <deployment-url> <api-key>");
    return { ready: false, issues };
  }

  const validation = validateConfig(config);
  
  if (!validation.valid) {
    issues.push(...validation.errors);
    return { ready: false, issues };
  }

  // Check backend connectivity
  const backendReachable = await checkBackendHealth(config.deploymentUrl);
  
  if (!backendReachable) {
    issues.push(
      `Cannot reach backend at ${config.deploymentUrl}. ` +
      "Please check your internet connection and deployment URL."
    );
  }

  return { ready: issues.length === 0, issues };
}

/**
 * Format a summary of sessions for display.
 */
function formatSessionSummary(sessions: NormalizedSessionPayload[]): string {
  const lines: string[] = [];
  
  for (const session of sessions.slice(0, 10)) {
    const tokens = [
      session.inputTokens && `in: ${session.inputTokens}`,
      session.outputTokens && `out: ${session.outputTokens}`,
      session.totalTokens && `total: ${session.totalTokens}`,
    ]
      .filter(Boolean)
      .join(", ");
    
    lines.push(
      `  - ${session.sourceSessionId.substring(0, 20)}... ${tokens || "(no tokens)"}`
    );
  }
  
  if (sessions.length > 10) {
    lines.push(`  ... and ${sessions.length - 10} more`);
  }
  
  return lines.join("\n");
}
