import { query } from "./_generated/server";
import { v } from "convex/values";

export const get = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) {
      return {
        message: "Not authenticated",
      };
    }
    return {
      message: "This is private",
    };
  },
});

type UsageSessionRecord = {
  _id: unknown;
  sourceApp: string;
  adapter?: string;
  sourceSessionId: string;
  project?: string;
  model?: string;
  provider?: string;
  capturedAt: number;
  sessionStartedAt?: number;
  sessionEndedAt?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
};

function getAdapter(session: UsageSessionRecord): string {
  return session.adapter ?? session.sourceApp;
}

function sum(values: Array<number | undefined>): number {
  return values.reduce<number>((acc, value) => acc + (value ?? 0), 0);
}

function topBreakdown(
  sessions: UsageSessionRecord[],
  keyFn: (session: UsageSessionRecord) => string | undefined,
  limit = 8
) {
  const map = new Map<
    string,
    { label: string; sessionCount: number; totalTokens: number; totalCostUsd: number }
  >();

  for (const session of sessions) {
    const label = keyFn(session);
    if (!label) {
      continue;
    }

    const existing = map.get(label) ?? {
      label,
      sessionCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
    };

    existing.sessionCount += 1;
    existing.totalTokens += session.totalTokens ?? 0;
    existing.totalCostUsd += session.estimatedCostUsd ?? 0;
    map.set(label, existing);
  }

  return Array.from(map.values())
    .sort((a, b) => b.totalCostUsd - a.totalCostUsd || b.totalTokens - a.totalTokens || b.sessionCount - a.sessionCount)
    .slice(0, limit);
}

export const getDashboard = query({
  args: {
    adapter: v.optional(v.string()),
    project: v.optional(v.string()),
    model: v.optional(v.string()),
    from: v.optional(v.number()),
    to: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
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
        summary: {
          totalSessions: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 0,
          totalCostUsd: 0,
          activeAdapters: 0,
          activeProjects: 0,
          activeModels: 0,
          latestCapturedAt: null,
        },
        filters: {
          adapters: [],
          projects: [],
          models: [],
          dateBounds: null,
        },
        breakdowns: {
          adapters: [],
          projects: [],
          models: [],
          providers: [],
        },
        sessions: [],
      };
    }

    const allSessions = (await ctx.db
      .query("usageSessions")
      .withIndex("by_userId", (q) => q.eq("userId", user._id))
      .collect()) as UsageSessionRecord[];

    const filteredSessions = allSessions
      .filter((session) => {
        if (args.adapter && getAdapter(session) !== args.adapter) {
          return false;
        }
        if (args.project && session.project !== args.project) {
          return false;
        }
        if (args.model && session.model !== args.model) {
          return false;
        }
        if (args.from && session.capturedAt < args.from) {
          return false;
        }
        if (args.to && session.capturedAt > args.to) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.capturedAt - a.capturedAt);

    const sessions = filteredSessions.slice(0, args.limit ?? 50);
    const capturedAtValues = allSessions.map((session) => session.capturedAt);

    return {
      summary: {
        totalSessions: filteredSessions.length,
        inputTokens: sum(filteredSessions.map((session) => session.inputTokens)),
        outputTokens: sum(filteredSessions.map((session) => session.outputTokens)),
        cacheReadTokens: sum(filteredSessions.map((session) => session.cacheReadTokens)),
        cacheWriteTokens: sum(filteredSessions.map((session) => session.cacheWriteTokens)),
        totalTokens: sum(filteredSessions.map((session) => session.totalTokens)),
        totalCostUsd: sum(filteredSessions.map((session) => session.estimatedCostUsd)),
        activeAdapters: new Set(filteredSessions.map((session) => getAdapter(session))).size,
        activeProjects: new Set(filteredSessions.map((session) => session.project).filter(Boolean)).size,
        activeModels: new Set(filteredSessions.map((session) => session.model).filter(Boolean)).size,
        latestCapturedAt: filteredSessions[0]?.capturedAt ?? null,
      },
      filters: {
        adapters: Array.from(new Set(allSessions.map((session) => getAdapter(session)))).sort(),
        projects: Array.from(
          new Set(allSessions.map((session) => session.project).filter((value): value is string => Boolean(value)))
        ).sort(),
        models: Array.from(
          new Set(allSessions.map((session) => session.model).filter((value): value is string => Boolean(value)))
        ).sort(),
        dateBounds:
          capturedAtValues.length > 0
            ? {
                min: Math.min(...capturedAtValues),
                max: Math.max(...capturedAtValues),
              }
            : null,
      },
      breakdowns: {
        adapters: topBreakdown(filteredSessions, (session) => getAdapter(session)),
        projects: topBreakdown(filteredSessions, (session) => session.project),
        models: topBreakdown(filteredSessions, (session) => session.model),
        providers: topBreakdown(filteredSessions, (session) => session.provider),
      },
      sessions: sessions.map((session) => ({
        id: String(session._id),
        sourceSessionId: session.sourceSessionId,
        sourceApp: session.sourceApp,
        adapter: getAdapter(session),
        project: session.project ?? null,
        model: session.model ?? null,
        provider: session.provider ?? null,
        capturedAt: session.capturedAt,
        sessionStartedAt: session.sessionStartedAt ?? null,
        sessionEndedAt: session.sessionEndedAt ?? null,
        inputTokens: session.inputTokens ?? 0,
        outputTokens: session.outputTokens ?? 0,
        cacheReadTokens: session.cacheReadTokens ?? 0,
        cacheWriteTokens: session.cacheWriteTokens ?? 0,
        totalTokens: session.totalTokens ?? 0,
        estimatedCostUsd: session.estimatedCostUsd ?? null,
      })),
    };
  },
});
