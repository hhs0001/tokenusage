/**
 * Ingestion functions for normalized usage data.
 * 
 * CRITICAL SECURITY REQUIREMENTS:
 * - All ingestion is authenticated via API key
 * - Ownership is ALWAYS derived from the API key, never from caller input
 * - Caller-supplied userId fields are ignored/rejected
 * - Payloads are validated against the normalized contract
 * - Malformed payloads are rejected with actionable validation errors
 * - Auth and validation failures persist debug-safe ingestion run records
 * - Repeated ingestion of same session identifiers is idempotent
 */

import { action, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { hashApiKey } from "./crypto";
import {
  type NormalizedSessionPayload,
  type IngestionResponse,
  type SessionProcessResult,
  validateIngestionRequest,
  formatValidationErrors,
  sanitizeRawMetadata,
  getRedactedKeyPrefix,
} from "../src/contract";

/**
 * Note on Convex argument validation:
 * 
 * We intentionally use `v.any()` for the sessions argument instead of a strict
 * validator. This allows malformed payloads to reach our Zod validation layer,
 * which produces actionable error messages. Convex argument validation would
 * reject malformed payloads with generic type errors before our code runs,
 * preventing us from providing helpful validation feedback.
 * 
 * The trade-off: we accept slightly higher runtime validation cost in exchange
 * for much better developer experience when payloads don't match the contract.
 */

// ============================================================================
// Public Ingestion Action
// ============================================================================

/**
 * Ingest normalized usage sessions with API key authentication.
 * 
 * Flow:
 * 1. Authenticate with API key (derive user context)
 * 2. Validate payload against normalized contract (actionable Zod errors)
 * 3. Process sessions with deduplication
 * 4. Record ingestion run (success, partial, or failed with debug info)
 * 
 * Authentication: API key secret provided as argument
 * Ownership: Derived from API key, NOT from payload
 * Validation: Full payload validation with actionable error messages
 * Auditability: Failed auth/validation attempts persist debug-safe run records
 * Deduplication: Repeated sessions are skipped idempotently
 * 
 * @param apiSecret - The full API key secret (tu_live_xxx)
 * @param sessions - Array of normalized session payloads (validated by Zod)
 * @returns Summary of processed/skipped sessions and run ID
 */
export const ingestSessions = action({
  args: {
    apiSecret: v.string(),
    // Use v.any() to let Zod validation produce actionable errors
    // instead of generic Convex argument rejection
    sessions: v.any(),
  },
  handler: async (ctx, args): Promise<IngestionResponse> => {
    // Step 1: Authenticate with API key FIRST to derive user context
    // This allows us to record failed attempts to the correct user
    const secretHash = await hashApiKey(args.apiSecret);
    
    // Try to find the API key (even if revoked, for failed run recording)
    const keyLookupResult = await ctx.runQuery(
      internal.ingestion.lookupApiKeyForAuth,
      { secretHash }
    );
    
    // If key not found at all, we cannot record a failed run with user context
    // But we CAN still persist a debug-safe run record with the key prefix
    if (!keyLookupResult.found) {
      // Use shared helper to get debug-safe key prefix
      // CRITICAL: This ensures short keys are properly redacted
      const keyPrefix = getRedactedKeyPrefix(args.apiSecret);
      
      // Create a failed run record without user/key context
      await ctx.runMutation(
        internal.ingestion.createFailedAuthRunWithoutContext,
        {
          // Debug info: store only the key prefix (NOT the full secret)
          // This helps debug why auth failed without leaking secrets
          keyPrefix,
          sourceApp: inferSourceApp(args.sessions),
          errorMessage: "Authentication failed: Invalid API key. " +
                       "Please verify your API key is correct.",
        }
      );
      
      return {
        success: false,
        processed: 0,
        skipped: 0,
        failed: 0,
        runId: "", // Run ID not returned for auth failures
        results: [],
        error: "Authentication failed: Invalid API key. " +
               "Please verify your API key is correct.",
      };
    }
    
    const { userId, apiKeyId, keyStatus } = keyLookupResult;
    
    // If key is revoked, record failed attempt and return error
    if (keyStatus !== "active") {
      await ctx.runMutation(
        internal.ingestion.createFailedIngestionRun,
        {
          userId,
          apiKeyId,
          sourceApp: "claude-code", // Default for failed auth
          sessionsProcessed: 0,
          sessionsSkipped: 0,
          eventsProcessed: 0,
          errorMessage: `Authentication failed: API key is ${keyStatus}. ` +
                       "Please use an active API key.",
        }
      );
      
      return {
        success: false,
        processed: 0,
        skipped: 0,
        failed: 0,
        runId: "", // Run ID not returned for auth failures (user can query runs)
        results: [],
        error: `Authentication failed: API key is ${keyStatus}. ` +
               "Please use an active API key.",
      };
    }
    
    // Step 2: Validate payload structure using Zod
    // This produces actionable error messages instead of generic Convex errors
    const validation = validateIngestionRequest({ sessions: args.sessions });
    
    if (!validation.success) {
      const errorMessage = formatValidationErrors(validation.errors);
      const sourceApp = inferSourceApp(args.sessions);
      
      // Record failed validation attempt
      const runId = await ctx.runMutation(
        internal.ingestion.createFailedIngestionRun,
        {
          userId,
          apiKeyId,
          sourceApp,
          sessionsProcessed: 0,
          sessionsSkipped: 0,
          eventsProcessed: 0,
          errorMessage,
          debugInfo: {
            validationErrors: validation.errors,
            sessionCount: Array.isArray(args.sessions) ? args.sessions.length : 0,
          },
        }
      );
      
      return {
        success: false,
        processed: 0,
        skipped: 0,
        failed: Array.isArray(args.sessions) ? args.sessions.length : 0,
        runId,
        results: [],
        error: errorMessage,
      };
    }
    
    // At this point, validation.success is true and validation.data is defined
    const validatedSessions = validation.data!.sessions;
    
    // Step 3: Process ingestion with ownership derived from API key
    const result = await ctx.runMutation(
      internal.ingestion.ingestSessionsAuthenticated,
      {
        userId,
        apiKeyId,
        sessions: validatedSessions,
        sourceApp: validatedSessions[0]?.sourceApp || "claude-code",
      }
    );
    
    // Build results array
    const results: SessionProcessResult[] = validatedSessions.map((session) => {
      const wasProcessed = result.processedSessionIds?.includes(session.sourceSessionId);
      return {
        sourceSessionId: session.sourceSessionId,
        status: wasProcessed ? "processed" : "skipped",
        reason: wasProcessed ? undefined : "Duplicate session already exists",
      };
    });
    
    return {
      success: true,
      processed: result.processed,
      skipped: result.skipped,
      failed: 0,
      runId: result.runId,
      results,
    };
  },
});

/**
 * Infer source app from session data for failed run recording.
 * Returns a default if sessions are malformed or empty.
 */
function inferSourceApp(sessions: unknown): "claude-code" | "codex" | "factory-droid" | "opencode" | "kilo" {
  if (Array.isArray(sessions) && sessions.length > 0) {
    const first = sessions[0];
    if (first && typeof first === "object" && "sourceApp" in first) {
      const app = first.sourceApp;
      if (app === "claude-code" || app === "codex" || app === "factory-droid" || app === "opencode" || app === "kilo") {
        return app;
      }
    }
  }
  return "claude-code";
}

// ============================================================================
// Internal Authentication
// ============================================================================

/**
 * Internal query to look up API key for authentication.
 * Returns key info even if revoked (for failed run recording).
 * 
 * This is intentionally separate from authenticateWithApiKey because we need
 * to distinguish between "key not found" (no user context) and "key found but
 * revoked" (can record failed run with user context).
 */
export const lookupApiKeyForAuth = internalQuery({
  args: {
    secretHash: v.string(),
  },
  handler: async (ctx, args): Promise<{
    found: true;
    userId: Id<"users">;
    apiKeyId: Id<"apiKeys">;
    keyStatus: "active" | "revoked";
  } | {
    found: false;
  }> => {
    const apiKey = await ctx.db
      .query("apiKeys")
      .withIndex("by_hash", (q) => q.eq("hash", args.secretHash))
      .first();

    if (!apiKey) {
      return { found: false };
    }

    const user = await ctx.db.get(apiKey.userId);
    if (!user) {
      // Edge case: key exists but user doesn't
      return { found: false };
    }

    return {
      found: true,
      userId: user._id,
      apiKeyId: apiKey._id,
      keyStatus: apiKey.status,
    };
  },
});

/**
 * Internal query to validate API key and get user context.
 * Used by ingestion actions to derive ownership.
 * 
 * Note: This only returns success for ACTIVE keys.
 * For failed run recording, use lookupApiKeyForAuth instead.
 */
export const authenticateWithApiKey = internalQuery({
  args: {
    secretHash: v.string(),
  },
  handler: async (ctx, args): Promise<{
    success: true;
    userId: Id<"users">;
    apiKeyId: Id<"apiKeys">;
  } | {
    success: false;
    error: string;
  }> => {
    const apiKey = await ctx.db
      .query("apiKeys")
      .withIndex("by_hash", (q) => q.eq("hash", args.secretHash))
      .first();

    if (!apiKey) {
      return { success: false, error: "Invalid API key" };
    }

    if (apiKey.status !== "active") {
      return { success: false, error: "API key is revoked" };
    }

    const user = await ctx.db.get(apiKey.userId);
    if (!user) {
      return { success: false, error: "User not found" };
    }

    return {
      success: true,
      userId: user._id,
      apiKeyId: apiKey._id,
    };
  },
});

// ============================================================================
// Internal Ingestion Mutation
// ============================================================================

/**
 * Ingest normalized usage sessions with API key authentication.
 * 
 * CRITICAL: This mutation is called from actions after validating the API key
 * and validating sessions via Zod. Ownership is ALWAYS derived from the 
 * validated API key.
 */
export const ingestSessionsAuthenticated = internalMutation({
  args: {
    // Auth context (derived from API key, not caller input)
    userId: v.id("users"),
    apiKeyId: v.id("apiKeys"),
    
    // Sessions to ingest (already validated by Zod in the action)
    sessions: v.any(),
    
    // Run metadata
    sourceApp: v.union(
      v.literal("claude-code"),
      v.literal("codex"),
      v.literal("factory-droid"),
      v.literal("opencode"),
      v.literal("kilo")
    ),
  },
  handler: async (ctx, args): Promise<{
    processed: number;
    skipped: number;
    runId: string;
    processedSessionIds?: string[];
  }> => {
    // Type assertion: sessions are already validated by Zod in the action
    const sessions = args.sessions as NormalizedSessionPayload[];
    
    const now = Date.now();
    
    // Create ingestion run record for debug visibility
    const runId = await ctx.db.insert("ingestionRuns", {
      userId: args.userId,
      apiKeyId: args.apiKeyId,
      sourceApp: args.sourceApp,
      startedAt: now,
      status: "in_progress",
      sessionsProcessed: 0,
      sessionsSkipped: 0,
      eventsProcessed: 0,
    });

    let processed = 0;
    let skipped = 0;
    const processedSessionIds: string[] = [];

    for (const session of sessions) {
      // Check for duplicate session (deduplication at persistence layer)
      const existingSession = await ctx.db
        .query("usageSessions")
        .withIndex("by_userId_sourceApp_sourceSessionId", (q) =>
          q.eq("userId", args.userId)
           .eq("sourceApp", session.sourceApp)
           .eq("sourceSessionId", session.sourceSessionId)
        )
        .first();

      if (existingSession) {
        // Idempotent: skip duplicate sessions
        skipped++;
        continue;
      }

      // Sanitize raw metadata before storage (no secrets)
      const sanitizedMetadata = sanitizeRawMetadata(session.rawMetadata);

      // Insert new session with ownership from API key
      await ctx.db.insert("usageSessions", {
        userId: args.userId, // CRITICAL: Derived from API key, not from payload
        sourceApp: session.sourceApp,
        adapter: session.adapter,
        sourceSessionId: session.sourceSessionId,
        sourcePath: session.sourcePath,
        project: session.project,
        sessionStartedAt: session.sessionStartedAt,
        sessionEndedAt: session.sessionEndedAt,
        capturedAt: session.capturedAt,
        model: session.model,
        provider: session.provider,
        inputTokens: session.inputTokens,
        outputTokens: session.outputTokens,
        cacheReadTokens: session.cacheReadTokens,
        cacheWriteTokens: session.cacheWriteTokens,
        reasoningTokens: session.reasoningTokens,
        totalTokens: session.totalTokens,
        estimatedCostUsd: session.estimatedCostUsd,
        rawMetadata: sanitizedMetadata,
      });

      processed++;
      processedSessionIds.push(session.sourceSessionId);
    }

    // Update run record with final status
    const completedAt = Date.now();
    const finalStatus = processed > 0 
      ? (skipped > 0 ? "partial" : "success")
      : (skipped > 0 ? "success" : "failed");
    
    await ctx.db.patch(runId, {
      completedAt,
      status: finalStatus,
      sessionsProcessed: processed,
      sessionsSkipped: skipped,
      eventsProcessed: 0,
    });

    // Update API key lastUsedAt timestamp
    await ctx.db.patch(args.apiKeyId, {
      lastUsedAt: now,
    });

    return {
      processed,
      skipped,
      runId,
      processedSessionIds,
    };
  },
});

// ============================================================================
// Ingestion Run Utilities
// ============================================================================

/**
 * Create an ingestion run record for debugging failed attempts.
 * Returns the run ID as a string for inclusion in API responses.
 * 
 * Note: userId and apiKeyId are optional to support both valid-key failures
 * (where we have user context) and invalid-key failures (where we don't).
 */
export const createFailedIngestionRun = internalMutation({
  args: {
    // Optional: may be undefined for completely invalid API keys
    userId: v.optional(v.id("users")),
    apiKeyId: v.optional(v.id("apiKeys")),
    sourceApp: v.union(
      v.literal("claude-code"),
      v.literal("codex"),
      v.literal("factory-droid"),
      v.literal("opencode"),
      v.literal("kilo")
    ),
    sessionsProcessed: v.number(),
    sessionsSkipped: v.number(),
    eventsProcessed: v.number(),
    errorMessage: v.string(),
    debugInfo: v.optional(v.any()),
  },
  handler: async (ctx, args): Promise<string> => {
    const now = Date.now();
    const runId = await ctx.db.insert("ingestionRuns", {
      userId: args.userId,
      apiKeyId: args.apiKeyId,
      sourceApp: args.sourceApp,
      startedAt: now,
      completedAt: now,
      status: "failed",
      sessionsProcessed: args.sessionsProcessed,
      sessionsSkipped: args.sessionsSkipped,
      eventsProcessed: args.eventsProcessed,
      errorMessage: args.errorMessage,
      debugInfo: args.debugInfo,
    });
    return runId;
  },
});

/**
 * Query to list recent ingestion runs for a user.
 * Provides debug visibility into ingestion attempts.
 */
export const listIngestionRuns = internalQuery({
  args: {
    userId: v.id("users"),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = args.limit ?? 10;
    
    const runs = await ctx.db
      .query("ingestionRuns")
      .withIndex("by_userId_startedAt")
      .order("desc")
      .take(limit);
    
    // Return debug-safe metadata (no secrets)
    return runs.map((run) => ({
      id: run._id,
      sourceApp: run.sourceApp,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      status: run.status,
      sessionsProcessed: run.sessionsProcessed,
      sessionsSkipped: run.sessionsSkipped,
      eventsProcessed: run.eventsProcessed,
      errorMessage: run.errorMessage,
    }));
  },
});

/**
 * Create a failed ingestion run record when the API key is completely invalid
 * (not found in the database). This allows debugging auth failures without
 * any user context.
 * 
 * CRITICAL: This ONLY stores debug-safe information:
 * - keyPrefix: Only first 8 chars of the provided key (NOT the full secret)
 * - No userId or apiKeyId since we can't derive them from an invalid key
 * 
 * This ensures we can debug why auth failed without leaking secrets.
 */
export const createFailedAuthRunWithoutContext = internalMutation({
  args: {
    // Debug prefix from the invalid key (NOT the full secret)
    keyPrefix: v.string(),
    sourceApp: v.union(
      v.literal("claude-code"),
      v.literal("codex"),
      v.literal("factory-droid"),
      v.literal("opencode"),
      v.literal("kilo")
    ),
    errorMessage: v.string(),
  },
  handler: async (ctx, args): Promise<string> => {
    const now = Date.now();
    
    // Create run record WITHOUT userId and apiKeyId (they're optional in schema)
    const runId = await ctx.db.insert("ingestionRuns", {
      // userId and apiKeyId are optional for invalid key failures
      userId: undefined,
      apiKeyId: undefined,
      sourceApp: args.sourceApp,
      startedAt: now,
      completedAt: now,
      status: "failed",
      sessionsProcessed: 0,
      sessionsSkipped: 0,
      eventsProcessed: 0,
      errorMessage: args.errorMessage,
      // Store only the key prefix for debugging - NOT the full secret
      debugInfo: {
        authFailureType: "invalid_key",
        keyPrefix: args.keyPrefix,
        note: "Key prefix shown for debugging. Full secret not stored.",
      },
    });
    
    return runId;
  },
});
