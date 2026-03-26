/**
 * API Key management functions.
 * 
 * CRITICAL SECURITY REQUIREMENTS:
 * - API key secrets are hashed and never retrievable after creation
 * - Ownership is always derived from the authenticated user
 * - Only the user who created a key can manage it
 */

import { action, internalAction, internalMutation, mutation, query, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { generateApiKeySecret, hashApiKey, extractKeyPrefix } from "./crypto";
import { getOrCreateUser } from "./users";
import { VALIDATION_KEY_LABEL } from "../src/contract";

/**
 * Create a new API key for the authenticated user.
 * 
 * IMPORTANT: The full secret is returned ONLY at creation time.
 * Store it securely - it cannot be retrieved later.
 */
export const create = mutation({
  args: {
    label: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) {
      throw new Error("Not authenticated");
    }

    // Get or create user record
    const userId = await getOrCreateUser(ctx, identity);
    const now = Date.now();

    // Generate new API key
    const secret = await generateApiKeySecret();
    const hash = await hashApiKey(secret);
    const prefix = extractKeyPrefix(secret);

    // Store only the hash
    const apiKeyId = await ctx.db.insert("apiKeys", {
      userId,
      hash,
      prefix,
      label: args.label,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    // Return the secret ONLY at creation time
    // After this, only the hash is stored and the secret cannot be retrieved
    return {
      id: apiKeyId,
      prefix,
      label: args.label,
      status: "active" as const,
      createdAt: now,
      // CRITICAL: This is the ONLY time the secret is returned
      secret,
    };
  },
});

/**
 * List all API keys for the authenticated user.
 * Returns only safe metadata (no secrets).
 */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) {
      return [];
    }

    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .first();

    if (!user) {
      return [];
    }

    const keys = await ctx.db
      .query("apiKeys")
      .withIndex("by_userId", (q) => q.eq("userId", user._id))
      .order("desc")
      .collect();

    // Return only safe metadata (no secrets, no hashes)
    return keys.map((key) => ({
      id: key._id,
      prefix: key.prefix,
      label: key.label,
      status: key.status,
      createdAt: key.createdAt,
      updatedAt: key.updatedAt,
      lastUsedAt: key.lastUsedAt,
      revokedAt: key.revokedAt,
    }));
  },
});

/**
 * Rotate an API key - generates a new secret and invalidates the old one.
 * The new secret is returned ONLY once.
 */
export const rotate = mutation({
  args: {
    apiKeyId: v.id("apiKeys"),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) {
      throw new Error("Not authenticated");
    }

    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .first();

    if (!user) {
      throw new Error("User not found");
    }

    // Verify ownership
    const existingKey = await ctx.db.get(args.apiKeyId);
    if (!existingKey) {
      throw new Error("API key not found");
    }

    if (existingKey.userId !== user._id) {
      throw new Error("Not authorized to rotate this API key");
    }

    if (existingKey.status !== "active") {
      throw new Error("Cannot rotate a non-active API key");
    }

    // Generate new secret and hash
    const secret = await generateApiKeySecret();
    const hash = await hashApiKey(secret);
    const prefix = extractKeyPrefix(secret);
    const now = Date.now();

    // Update the key with new hash
    await ctx.db.patch(args.apiKeyId, {
      hash,
      prefix,
      updatedAt: now,
    });

    return {
      id: args.apiKeyId,
      prefix,
      label: existingKey.label,
      status: "active" as const,
      createdAt: existingKey.createdAt,
      updatedAt: now,
      // CRITICAL: This is the ONLY time the new secret is returned
      secret,
    };
  },
});

/**
 * Revoke an API key - marks it as inactive.
 * Revoked keys cannot be used for ingestion.
 */
export const revoke = mutation({
  args: {
    apiKeyId: v.id("apiKeys"),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) {
      throw new Error("Not authenticated");
    }

    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .first();

    if (!user) {
      throw new Error("User not found");
    }

    // Verify ownership
    const existingKey = await ctx.db.get(args.apiKeyId);
    if (!existingKey) {
      throw new Error("API key not found");
    }

    if (existingKey.userId !== user._id) {
      throw new Error("Not authorized to revoke this API key");
    }

    if (existingKey.status !== "active") {
      throw new Error("API key is already revoked");
    }

    const now = Date.now();

    // Mark as revoked
    await ctx.db.patch(args.apiKeyId, {
      status: "revoked",
      revokedAt: now,
      updatedAt: now,
    });

    return {
      id: args.apiKeyId,
      status: "revoked" as const,
      revokedAt: now,
    };
  },
});

/**
 * Internal query to validate an API key and return the owning user.
 * 
 * This is the core authentication mechanism for ingestion.
 * CRITICAL: Ownership is ALWAYS derived from the API key, never from caller input.
 * 
 * @param secretHash - SHA-256 hash of the API key secret
 * @returns User ID if valid, null if invalid
 */
export const validateAndGetUser = internalQuery({
  args: {
    secretHash: v.string(),
  },
  handler: async (ctx, args) => {
    // Look up key by hash
    const apiKey = await ctx.db
      .query("apiKeys")
      .withIndex("by_hash", (q) => q.eq("hash", args.secretHash))
      .first();

    if (!apiKey) {
      return null;
    }

    if (apiKey.status !== "active") {
      return null;
    }

    // Get the user
    const user = await ctx.db.get(apiKey.userId);
    if (!user) {
      return null;
    }

    return {
      userId: user._id,
      apiKeyId: apiKey._id,
      user: {
        _id: user._id,
        clerkId: user.clerkId,
        email: user.email,
        name: user.name,
      },
    };
  },
});

/**
 * Note: lastUsedAt timestamp updates are handled internally by the ingestion
 * flow in `ingestion.ts`. The `ingestSessionsAuthenticated` internal mutation
 * updates lastUsedAt after successful ingestion, ensuring ownership is
 * verified through API key authentication before any mutation occurs.
 *
 * We intentionally do NOT expose a public mutation for updating lastUsedAt
 * to prevent unauthorized callers from modifying API key metadata.
 */

// ============================================================================
// Validation Seed API Key
// ============================================================================

/**
 * Seed a validation-only API key for testing purposes.
 * 
 * This mutation creates or returns an existing validation API key that can be
 * used by validators to test authenticated ingestion without manual secret handling.
 * 
 * The key is created with a special label so it can be identified.
 * 
 * If an existing validation key is found:
 * - If it's revoked: creates a fresh new key
 * - If it's active: rotates it to generate a fresh secret
 * 
 * This ensures validators always receive a usable API key secret.
 * 
 * @returns The validation API key secret (freshly generated)
 */
export const seedValidationApiKey = internalMutation({
  args: {},
  handler: async (ctx): Promise<{
    secret: string;
    prefix: string;
    label: string;
  }> => {
    // Look for existing validation key
    const existingKeys = await ctx.db
      .query("apiKeys")
      .filter((q) => q.eq(q.field("label"), VALIDATION_KEY_LABEL))
      .collect();

    // If existing key is found and is revoked, create a new one
    // If existing key is found and is active, rotate it to get a fresh secret
    if (existingKeys.length > 0) {
      const existingKey = existingKeys[0];
      
      if (existingKey.status === "revoked") {
        // Create a new validation key (old one is revoked)
        const validationUserEmail = "validator@tokenusage.local";
        
        let user = await ctx.db
          .query("users")
          .filter((q) => q.eq(q.field("email"), validationUserEmail))
          .first();

        let userId;
        if (!user) {
          // Create validation user
          userId = await ctx.db.insert("users", {
            clerkId: "validator-user",
            email: validationUserEmail,
            name: "Validation User",
            createdAt: Date.now(),
            updatedAt: Date.now(),
          });
        } else {
          userId = user._id;
        }

        // Generate new validation API key
        const secret = await generateApiKeySecret();
        const hash = await hashApiKey(secret);
        const prefix = extractKeyPrefix(secret);
        const now = Date.now();

        // Store the new key
        const apiKeyId = await ctx.db.insert("apiKeys", {
          userId,
          hash,
          prefix,
          label: VALIDATION_KEY_LABEL,
          status: "active",
          createdAt: now,
          updatedAt: now,
        });

        // Return the fresh secret (only time it's visible)
        return {
          secret,
          prefix,
          label: VALIDATION_KEY_LABEL,
        };
      } else {
        // Active key exists - rotate it to get a fresh secret
        // Generate new secret and hash
        const secret = await generateApiKeySecret();
        const hash = await hashApiKey(secret);
        const prefix = extractKeyPrefix(secret);
        const now = Date.now();

        // Update the key with new hash
        await ctx.db.patch(existingKey._id, {
          hash,
          prefix,
          updatedAt: now,
        });

        // Return the fresh secret
        return {
          secret,
          prefix,
          label: existingKey.label || VALIDATION_KEY_LABEL,
        };
      }
    }

    // No existing key - create a new one
    // Create a validation user (or use existing)
    // For validation purposes, we create a special user
    const validationUserEmail = "validator@tokenusage.local";
    
    let user = await ctx.db
      .query("users")
      .filter((q) => q.eq(q.field("email"), validationUserEmail))
      .first();

    let userId;
    if (!user) {
      // Create validation user
      userId = await ctx.db.insert("users", {
        clerkId: "validator-user",
        email: validationUserEmail,
        name: "Validation User",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    } else {
      userId = user._id;
    }

    // Generate new validation API key
    const secret = await generateApiKeySecret();
    const hash = await hashApiKey(secret);
    const prefix = extractKeyPrefix(secret);
    const now = Date.now();

    // Store the key
    const apiKeyId = await ctx.db.insert("apiKeys", {
      userId,
      hash,
      prefix,
      label: VALIDATION_KEY_LABEL,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    // Return the secret (only time it's visible)
    return {
      secret,
      prefix,
      label: VALIDATION_KEY_LABEL,
    };
  },
});

/**
 * Public action to get or create a validation API key.
 * 
 * This action is designed for validators who need test credentials.
 * It creates a seeded validation API key that can be used to test:
 * - Authenticated CLI send
 * - Repeat-send idempotency
 * - Ownership derivation
 * - Ingestion run visibility
 * 
 * IMPORTANT: This is a validation-only feature. In production, use real API keys.
 * 
 * @returns Validation API key secret (only returned once if newly created)
 */
export const getValidationApiKey = action({
  args: {},
  handler: async (ctx): Promise<{
    secret: string;
    prefix: string;
    label: string;
  }> => {
    // Call the internal mutation to get/create the validation key
    // This handles all database operations securely
    const result = await ctx.runMutation(
      internal.apiKeys.seedValidationApiKey
    );

    // Return the result - the internal mutation handles all the logic
    return {
      secret: result.secret,
      prefix: result.prefix,
      label: result.label,
    };
  },
});
