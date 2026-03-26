/**
 * Core types for the CLI/TUI source adapter architecture.
 * 
 * This module defines the shared types for:
 * - Source adapters (discover, parse, normalize)
 * - Local configuration
 * - Normalized usage payloads
 */

import type { NormalizedSessionPayload, SourceApp, Provider } from "@tokenusage/backend/contract";
import type { CostEnrichmentResult } from "./costEnrichment";

// Re-export from contract for convenience
export type { NormalizedSessionPayload, SourceApp, Provider };

// Re-export cost enrichment types
export type { CostEnrichmentResult };

/**
 * Result of a discovery operation.
 */
export interface DiscoveryResult {
  /** Source app identifier */
  sourceApp: SourceApp;
  /** Discovered session artifacts */
  sessions: DiscoveredSession[];
  /** Any errors during discovery */
  errors: DiscoveryError[];
  /** Path that was scanned */
  scannedPath: string;
}

/**
 * A discovered session artifact ready for parsing.
 */
export interface DiscoveredSession {
  /** Unique identifier from the source */
  sourceSessionId: string;
  /** Local file path */
  sourcePath: string;
  /** File modification time (for deduplication) */
  modifiedAt: number;
  /** File size in bytes */
  size: number;
}

/**
 * Error during discovery.
 */
export interface DiscoveryError {
  /** Path where error occurred */
  path: string;
  /** Error message */
  message: string;
  /** Whether this error is recoverable */
  recoverable: boolean;
}

/**
 * Result of parsing a session artifact.
 */
export interface ParseResult {
  /** Whether parsing succeeded */
  success: boolean;
  /** Parsed session data (if successful) */
  session?: ParsedSession;
  /** Error message (if failed) */
  error?: string;
  /** Source session ID */
  sourceSessionId: string;
  /** Source path */
  sourcePath: string;
}

/**
 * Raw parsed session before normalization.
 */
export interface ParsedSession {
  /** Session ID from source */
  sourceSessionId: string;
  /** Adapter identifier used to parse this session */
  adapter?: string;
  /** Project/workspace name when available */
  project?: string;
  /** Session start timestamp */
  sessionStartedAt?: number;
  /** Session end timestamp */
  sessionEndedAt?: number;
  /** Model name if available */
  model?: string;
  /** Provider if available */
  provider?: Provider;
  /** Token usage data */
  tokens?: TokenUsage;
  /** Cost in USD */
  estimatedCostUsd?: number;
  /** Raw metadata for debugging */
  rawMetadata?: Record<string, unknown>;
}

/**
 * Token usage data from a session.
 */
export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
}

/**
 * Result of normalization.
 */
export interface NormalizeResult {
  /** Whether normalization succeeded */
  success: boolean;
  /** Normalized payload (if successful) */
  payload?: NormalizedSessionPayload;
  /** Validation errors (if failed) */
  errors?: string[];
  /** Warnings (non-blocking issues) */
  warnings?: string[];
}

/**
 * Source adapter interface.
 * 
 * Each source (Claude Code, Codex, etc.) must implement this interface
 * with clear boundaries between discovery, parsing, and normalization.
 */
export interface SourceAdapter {
  /** Source app identifier */
  readonly sourceApp: SourceApp;
  
  /** Human-readable name */
  readonly displayName: string;
  
  /**
   * Discover session artifacts from a path.
   * This should NOT parse files - only enumerate them.
   */
  discover(path: string): Promise<DiscoveryResult>;
  
  /**
   * Parse a single session artifact.
   * This extracts raw data from the file.
   */
  parse(session: DiscoveredSession): Promise<ParseResult>;
  
  /**
   * Normalize a parsed session to the shared contract.
   * This validates and transforms the data.
   */
  normalize(parsed: ParsedSession, sourcePath: string): NormalizeResult;
}

/**
 * Local configuration for the CLI/TUI.
 */
export interface LocalConfig {
  /** Convex deployment URL */
  deploymentUrl: string;
  /** API key for authentication (stored securely) */
  apiKey: string;
  /** Last sync timestamp */
  lastSyncAt?: number;
  /** Config version for migrations */
  version: number;
}

/**
 * Config validation result.
 */
export interface ConfigValidationResult {
  valid: boolean;
  errors: string[];
  /** Redacted config for display */
  redacted?: {
    deploymentUrl: string;
    apiKeyPrefix: string;
    lastSyncAt?: number;
  };
}

/**
 * Scan options.
 */
export interface ScanOptions {
  /** Path to scan (defaults to Claude Code default location) */
  path?: string;
  /** Whether to include already-synced sessions */
  includeSynced?: boolean;
  /** Maximum sessions to discover */
  limit?: number;
}

/**
 * Scan result summary.
 */
export interface ScanResult {
  /** Discovery result from the adapter */
  discovery: DiscoveryResult;
  /** Parse results for discovered sessions */
  parsed: ParseResult[];
  /** Normalized payloads ready for sending */
  normalized: NormalizedSessionPayload[];
  /** Summary stats */
  stats: {
    discovered: number;
    parsed: number;
    normalized: number;
    errors: number;
    /** Number of broken/invalid sessions skipped during parse/normalize */
    skipped?: number;
    /** Number of parse results reused from local cache */
    cacheHits?: number;
    /** Number of parse results computed and persisted into local cache */
    cacheMisses?: number;
    /** Number of duplicate sessions (already synced) - added by dedupe stage */
    duplicates?: number;
    /** Number of new sessions (not yet synced) - added by dedupe stage */
    new?: number;
  };
  /** Cost enrichment result (present after cost enrichment step) */
  costEnrichment?: CostEnrichmentResult;
}

/**
 * Scan result with dedupe information.
 * Extends ScanResult with explicit dedupe stage results.
 */
export interface ScanWithDedupeResult extends ScanResult {
  /** Result of the dedupe stage */
  dedupe: {
    newSessions: NormalizedSessionPayload[];
    duplicateSessions: NormalizedSessionPayload[];
    totalInput: number;
    syncState: import("./dedupe").SyncState;
  };
  /** Sessions ready to send (new only, unless includeSynced was true) */
  sessionsToSend: NormalizedSessionPayload[];
}
