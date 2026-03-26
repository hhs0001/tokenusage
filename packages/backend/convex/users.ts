/**
 * User management functions.
 * 
 * Syncs user metadata from Clerk authentication.
 */

import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";

/**
 * Get the current authenticated user's record.
 * Returns null if not authenticated or no user record exists.
 */
export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) {
      return null;
    }

    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .first();

    return user;
  },
});

/**
 * Ensure a user record exists for the authenticated user.
 * Creates or updates the user record based on Clerk identity.
 * Returns the user ID.
 */
export const ensureCurrentUser = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) {
      throw new Error("Not authenticated");
    }

    const now = Date.now();
    const existingUser = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .first();

    if (existingUser) {
      // Update existing user with latest Clerk data
      await ctx.db.patch(existingUser._id, {
        email: identity.email ?? existingUser.email,
        name: identity.name ?? existingUser.name,
        updatedAt: now,
      });
      return existingUser._id;
    }

    // Create new user
    const userId = await ctx.db.insert("users", {
      clerkId: identity.subject,
      email: identity.email ?? undefined,
      name: identity.name ?? undefined,
      createdAt: now,
      updatedAt: now,
    });

    return userId;
  },
});

/**
 * Internal helper to get or create a user from Clerk identity.
 * Used during authenticated operations.
 */
export async function getOrCreateUser(
  ctx: any,
  identity: { subject: string; email?: string | null; name?: string | null }
): Promise<Id<"users">> {
  const existingUser = await ctx.db
    .query("users")
    .withIndex("by_clerkId", (q: any) => q.eq("clerkId", identity.subject))
    .first();

  if (existingUser) {
    return existingUser._id;
  }

  const now = Date.now();
  const userId = await ctx.db.insert("users", {
    clerkId: identity.subject,
    email: identity.email ?? undefined,
    name: identity.name ?? undefined,
    createdAt: now,
    updatedAt: now,
  });

  return userId;
}
