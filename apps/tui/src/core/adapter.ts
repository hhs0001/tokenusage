/**
 * Base source adapter implementation with common utilities.
 */

import type {
  SourceAdapter,
  DiscoveryResult,
  ParseResult,
  NormalizeResult,
  DiscoveredSession,
  ParsedSession,
  NormalizedSessionPayload,
} from "./types";
import { validateSessionPayload, sanitizeRawMetadata, type Provider } from "@tokenusage/backend/contract";

/**
 * Detect provider from model name.
 */
function detectProvider(model?: string): Provider | undefined {
  if (!model) return undefined;
  
  const normalized = model.toLowerCase();
  
  if (normalized.includes("claude")) {
    return "anthropic";
  }
  if (normalized.includes("gpt") || normalized.includes("o1") || normalized.includes("o3")) {
    return "openai";
  }
  
  return "unknown";
}

/**
 * Base class for source adapters providing common normalization logic.
 */
export abstract class BaseSourceAdapter implements SourceAdapter {
  abstract readonly sourceApp: SourceAdapter["sourceApp"];
  abstract readonly displayName: string;
  
  abstract discover(path: string): Promise<DiscoveryResult>;
  abstract parse(session: DiscoveredSession): Promise<ParseResult>;
  
  /**
   * Default normalization implementation.
   * Subclasses can override for source-specific logic.
   */
  normalize(parsed: ParsedSession, sourcePath: string): NormalizeResult {
    const warnings: string[] = [];
    
    // Build the normalized payload
    const payload: NormalizedSessionPayload = {
      sourceApp: this.sourceApp,
      adapter: parsed.adapter ?? this.sourceApp,
      sourceSessionId: parsed.sourceSessionId,
      sourcePath,
      capturedAt: Date.now(),
    };

    if (parsed.project) {
      payload.project = parsed.project;
    }
    
    // Add optional timestamps
    if (parsed.sessionStartedAt) {
      payload.sessionStartedAt = parsed.sessionStartedAt;
    }
    if (parsed.sessionEndedAt) {
      payload.sessionEndedAt = parsed.sessionEndedAt;
    }
    
    // Add model/provider
    if (parsed.model) {
      payload.model = parsed.model;
    }
    // Detect provider from model if not explicitly set
    if (parsed.provider) {
      payload.provider = parsed.provider;
    } else if (parsed.model) {
      const detected = detectProvider(parsed.model);
      if (detected) {
        payload.provider = detected;
      }
    }
    
    // Add token counts (preserve granularity)
    if (parsed.tokens) {
      if (parsed.tokens.inputTokens !== undefined) {
        payload.inputTokens = parsed.tokens.inputTokens;
      }
      if (parsed.tokens.outputTokens !== undefined) {
        payload.outputTokens = parsed.tokens.outputTokens;
      }
      if (parsed.tokens.cacheReadTokens !== undefined) {
        payload.cacheReadTokens = parsed.tokens.cacheReadTokens;
      }
      if (parsed.tokens.cacheWriteTokens !== undefined) {
        payload.cacheWriteTokens = parsed.tokens.cacheWriteTokens;
      }
      if (parsed.tokens.reasoningTokens !== undefined) {
        payload.reasoningTokens = parsed.tokens.reasoningTokens;
      }
      if (parsed.tokens.totalTokens !== undefined) {
        payload.totalTokens = parsed.tokens.totalTokens;
      }
    }
    
    // Add cost
    if (parsed.estimatedCostUsd !== undefined) {
      payload.estimatedCostUsd = parsed.estimatedCostUsd;
    }
    
    // Sanitize and add raw metadata
    if (parsed.rawMetadata) {
      const sanitized = sanitizeRawMetadata(parsed.rawMetadata);
      if (sanitized && Object.keys(sanitized).length > 0) {
        payload.rawMetadata = sanitized;
      }
    }
    
    // Validate against the contract
    const validation = validateSessionPayload(payload);
    
    if (!validation.success) {
      return {
        success: false,
        errors: validation.errors.map((e) => `${e.field}: ${e.message}`),
        warnings,
      };
    }
    
    // Check for token data quality
    const hasTokens = parsed.tokens && (
      parsed.tokens.inputTokens ||
      parsed.tokens.outputTokens ||
      parsed.tokens.totalTokens
    );
    
    if (!hasTokens) {
      warnings.push("No token usage data found in session");
    }
    
    return {
      success: true,
      payload: validation.data,
      warnings,
    };
  }
}

/**
 * Check if a file matches a pattern (glob-like).
 */
export function matchesPattern(filename: string, pattern: string): boolean {
  // Simple glob matching for *.ext patterns
  if (pattern.startsWith("*.")) {
    const ext = pattern.substring(2);
    return filename.endsWith(ext);
  }
  return filename === pattern;
}

/**
 * Get the default Claude Code directory path based on OS.
 */
export function getDefaultClaudeCodePath(): string {
  const home = process.env.HOME || process.env.USERPROFILE;
  if (!home) {
    throw new Error("Could not determine home directory");
  }
  return joinPath(home, ".claude");
}

/**
 * Simple path join that works cross-platform.
 */
export function joinPath(...parts: string[]): string {
  return parts.join("/").replace(/\\/g, "/");
}

/**
 * Extract session ID from a Claude Code transcript filename.
 * Format: ses_<id>.jsonl
 */
export function extractSessionIdFromFilename(filename: string): string | undefined {
  const match = filename.match(/^ses_(.+)\.jsonl$/);
  return match?.[1];
}
