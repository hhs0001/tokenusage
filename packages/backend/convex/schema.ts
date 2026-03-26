import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Convex schema for tokenusage backend.
 * 
 * Tables:
 * - users: User metadata synced from Clerk auth
 * - apiKeys: Hashed API keys for CLI authentication
 * - usageSessions: Normalized usage sessions from various sources
 * - usageEvents: Individual events within a session (when available)
 * - ingestionRuns: Debug metadata for ingestion attempts
 */

// API key status enum
const apiKeyStatus = v.union(
  v.literal("active"),
  v.literal("revoked")
);

// Source apps supported for ingestion
const sourceApp = v.union(
  v.literal("claude-code"),
  v.literal("codex"),
  v.literal("factory-droid"),
  v.literal("opencode"),
  v.literal("kilo")
);

// Token provider enum
const provider = v.union(
  v.literal("openai"),
  v.literal("anthropic"),
  v.literal("unknown")
);

export default defineSchema({
  // Users table - stores metadata synced from Clerk
  users: defineTable({
    // Clerk user ID (from auth identity)
    clerkId: v.string(),
    // Display email from Clerk
    email: v.optional(v.string()),
    // Display name from Clerk
    name: v.optional(v.string()),
    // When this user record was created
    createdAt: v.number(),
    // When this user record was last updated
    updatedAt: v.number(),
  })
    .index("by_clerkId", ["clerkId"]),

  // API Keys table - hashed secrets for CLI authentication
  // CRITICAL: Never store raw secrets, only hashes
  apiKeys: defineTable({
    // Owner of this key (references users table)
    userId: v.id("users"),
    // Hash of the secret key (SHA-256, hex encoded)
    hash: v.string(),
    // Prefix for display purposes (e.g., "tu_live_abc")
    prefix: v.string(),
    // User-defined label for this key
    label: v.optional(v.string()),
    // Current status of the key
    status: apiKeyStatus,
    // When this key was created
    createdAt: v.number(),
    // When this key was last updated (e.g., rotated)
    updatedAt: v.number(),
    // When this key was last used for ingestion
    lastUsedAt: v.optional(v.number()),
    // When this key was revoked (if applicable)
    revokedAt: v.optional(v.number()),
  })
    .index("by_userId", ["userId"])
    .index("by_userId_status", ["userId", "status"])
    .index("by_hash", ["hash"]),

  // Usage Sessions table - normalized session data
  usageSessions: defineTable({
    // Owner of this session (derived from API key during ingestion)
    userId: v.id("users"),
    // Source application that generated this session
    sourceApp: sourceApp,
    // Adapter identifier used by the CLI to ingest this session
    adapter: v.optional(v.string()),
    // Original session ID from the source app
    sourceSessionId: v.string(),
    // Local path of the source file (for debugging)
    sourcePath: v.optional(v.string()),
    // Project/workspace name for filtering in the dashboard
    project: v.optional(v.string()),
    // When this session started (from source data)
    sessionStartedAt: v.optional(v.number()),
    // When this session ended (from source data)
    sessionEndedAt: v.optional(v.number()),
    // When this record was captured/ingested
    capturedAt: v.number(),
    // Model name when available
    model: v.optional(v.string()),
    // Token provider when available
    provider: v.optional(provider),
    // Token counts - preserve granularity
    inputTokens: v.optional(v.number()),
    outputTokens: v.optional(v.number()),
    cacheReadTokens: v.optional(v.number()),
    cacheWriteTokens: v.optional(v.number()),
    reasoningTokens: v.optional(v.number()),
    totalTokens: v.optional(v.number()),
    // Estimated cost in USD when available
    estimatedCostUsd: v.optional(v.number()),
    // Debug-safe metadata (no secrets or raw prompts)
    rawMetadata: v.optional(v.any()),
  })
    .index("by_userId", ["userId"])
    .index("by_userId_adapter", ["userId", "adapter"])
    .index("by_userId_project", ["userId", "project"])
    .index("by_userId_sourceApp", ["userId", "sourceApp"])
    .index("by_userId_sourceApp_sourceSessionId", ["userId", "sourceApp", "sourceSessionId"])
    .index("by_userId_capturedAt", ["userId", "capturedAt"]),

  // Usage Events table - individual events within a session
  usageEvents: defineTable({
    // Parent session this event belongs to
    sessionId: v.id("usageSessions"),
    // Owner (denormalized for queries)
    userId: v.id("users"),
    // Event index within session
    eventIndex: v.number(),
    // When this event occurred
    eventAt: v.optional(v.number()),
    // Model for this specific event
    model: v.optional(v.string()),
    // Provider for this specific event
    provider: v.optional(provider),
    // Token counts for this event
    inputTokens: v.optional(v.number()),
    outputTokens: v.optional(v.number()),
    cacheReadTokens: v.optional(v.number()),
    cacheWriteTokens: v.optional(v.number()),
    reasoningTokens: v.optional(v.number()),
    totalTokens: v.optional(v.number()),
    estimatedCostUsd: v.optional(v.number()),
    rawMetadata: v.optional(v.any()),
  })
    .index("by_sessionId", ["sessionId"])
    .index("by_userId", ["userId"]),

  // Ingestion Runs table - debug metadata for ingestion attempts
  // Note: userId and apiKeyId are optional for failed auth runs where the key is invalid/unknown
  ingestionRuns: defineTable({
    // User who initiated this run (derived from API key)
    // Optional for completely invalid API keys that can't be traced to a user
    userId: v.optional(v.id("users")),
    // API key used for this run
    // Optional for completely invalid API keys that can't be traced to a key
    apiKeyId: v.optional(v.id("apiKeys")),
    // Source app being ingested
    sourceApp: sourceApp,
    // When this run started
    startedAt: v.number(),
    // When this run completed (if applicable)
    completedAt: v.optional(v.number()),
    // Status of the run
    status: v.union(
      v.literal("in_progress"),
      v.literal("success"),
      v.literal("partial"),
      v.literal("failed")
    ),
    // Number of sessions processed
    sessionsProcessed: v.number(),
    // Number of sessions skipped (e.g., duplicates)
    sessionsSkipped: v.number(),
    // Number of events processed
    eventsProcessed: v.number(),
    // Error message if failed
    errorMessage: v.optional(v.string()),
    // Additional debug info (no secrets)
    // For invalid key failures, we store the key prefix (not the full secret) for debugging
    debugInfo: v.optional(v.any()),
  })
    .index("by_userId", ["userId"])
    .index("by_userId_startedAt", ["userId", "startedAt"])
    .index("by_apiKeyId", ["apiKeyId"]),
});
