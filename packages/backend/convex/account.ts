import { mutation, query } from "./_generated/server";

export const getDataResetSummary = query({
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

    if (!user) {
      return {
        usageSessionsCount: 0,
        usageEventsCount: 0,
        ingestionRunsCount: 0,
        latestCapturedAt: null,
        latestIngestionRunAt: null,
      };
    }

    const [sessions, events, runs] = await Promise.all([
      ctx.db
        .query("usageSessions")
        .withIndex("by_userId", (q) => q.eq("userId", user._id))
        .collect(),
      ctx.db
        .query("usageEvents")
        .withIndex("by_userId", (q) => q.eq("userId", user._id))
        .collect(),
      ctx.db
        .query("ingestionRuns")
        .withIndex("by_userId", (q) => q.eq("userId", user._id))
        .collect(),
    ]);

    return {
      usageSessionsCount: sessions.length,
      usageEventsCount: events.length,
      ingestionRunsCount: runs.length,
      latestCapturedAt: sessions.reduce<number | null>(
        (latest, session) => (latest === null || session.capturedAt > latest ? session.capturedAt : latest),
        null
      ),
      latestIngestionRunAt: runs.reduce<number | null>(
        (latest, run) => (latest === null || run.startedAt > latest ? run.startedAt : latest),
        null
      ),
    };
  },
});

export const clearUsageData = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) {
      throw new Error("Not authenticated");
    }

    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .first();

    if (!user) {
      return {
        deletedSessions: 0,
        deletedEvents: 0,
        deletedRuns: 0,
      };
    }

    const [sessions, events, runs] = await Promise.all([
      ctx.db
        .query("usageSessions")
        .withIndex("by_userId", (q) => q.eq("userId", user._id))
        .collect(),
      ctx.db
        .query("usageEvents")
        .withIndex("by_userId", (q) => q.eq("userId", user._id))
        .collect(),
      ctx.db
        .query("ingestionRuns")
        .withIndex("by_userId", (q) => q.eq("userId", user._id))
        .collect(),
    ]);

    await Promise.all(events.map((event) => ctx.db.delete(event._id)));
    await Promise.all(sessions.map((session) => ctx.db.delete(session._id)));
    await Promise.all(runs.map((run) => ctx.db.delete(run._id)));

    return {
      deletedSessions: sessions.length,
      deletedEvents: events.length,
      deletedRuns: runs.length,
    };
  },
});
