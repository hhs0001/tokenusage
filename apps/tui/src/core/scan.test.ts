import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { DiscoveredSession, ParseResult, ParsedSession, SourceAdapter } from "./types";

const testConfigDir = path.join(os.tmpdir(), "tokenusage-scan-test-" + Date.now());

function setTestConfigPath(): void {
  process.env.HOME = testConfigDir;
  process.env.USERPROFILE = testConfigDir;
}

function createDiscoveredSession(overrides: Partial<DiscoveredSession> = {}): DiscoveredSession {
  return {
    sourceSessionId: "session-1",
    sourcePath: "/tmp/session-1.jsonl",
    modifiedAt: 1000,
    size: 200,
    ...overrides,
  };
}

function createParsedSession(sourceSessionId: string): ParsedSession {
  return {
    sourceSessionId,
    model: "gpt-5",
    provider: "openai",
    tokens: {
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
    },
  };
}

describe("Scan Cache", () => {
  beforeEach(() => {
    if (!fs.existsSync(testConfigDir)) {
      fs.mkdirSync(testConfigDir, { recursive: true });
    }
    setTestConfigPath();
    const { closeLocalDb } = require("./localDb");
    closeLocalDb();
    const { clearConfig, clearSyncState, clearScanCache } = require("./index");
    clearConfig();
    clearSyncState();
    clearScanCache();
  });

  afterEach(() => {
    const { closeLocalDb } = require("./localDb");
    closeLocalDb();
  });

  it("reuses cached parse results when the discovered file fingerprint is unchanged", async () => {
    const { scanWithAdapter } = require("./scan");

    let parseCalls = 0;
    const discovered = createDiscoveredSession();

    const adapter: SourceAdapter = {
      sourceApp: "codex",
      displayName: "Codex",
      discover: async () => ({
        sourceApp: "codex",
        sessions: [discovered],
        errors: [],
        scannedPath: "/tmp",
      }),
      parse: async (session): Promise<ParseResult> => {
        parseCalls++;
        return {
          success: true,
          sourceSessionId: session.sourceSessionId,
          sourcePath: session.sourcePath,
          session: createParsedSession(session.sourceSessionId),
        };
      },
      normalize: (parsed, sourcePath) => ({
        success: true,
        payload: {
          sourceApp: "codex",
          sourceSessionId: parsed.sourceSessionId,
          sourcePath,
          capturedAt: Date.now(),
          model: parsed.model,
          provider: parsed.provider,
          inputTokens: parsed.tokens?.inputTokens,
          outputTokens: parsed.tokens?.outputTokens,
          totalTokens: parsed.tokens?.totalTokens,
        },
      }),
    };

    const first = await scanWithAdapter(adapter);
    const second = await scanWithAdapter(adapter);

    expect(parseCalls).toBe(1);
    expect(first.stats.cacheHits).toBe(0);
    expect(first.stats.cacheMisses).toBe(1);
    expect(second.stats.cacheHits).toBe(1);
    expect(second.stats.cacheMisses).toBe(0);
    expect(second.normalized).toHaveLength(1);
  });

  it("invalidates the parse cache when file metadata changes", async () => {
    const { scanWithAdapter } = require("./scan");

    let parseCalls = 0;
    let currentSession = createDiscoveredSession();

    const adapter: SourceAdapter = {
      sourceApp: "codex",
      displayName: "Codex",
      discover: async () => ({
        sourceApp: "codex",
        sessions: [currentSession],
        errors: [],
        scannedPath: "/tmp",
      }),
      parse: async (session): Promise<ParseResult> => {
        parseCalls++;
        return {
          success: true,
          sourceSessionId: session.sourceSessionId,
          sourcePath: session.sourcePath,
          session: createParsedSession(session.sourceSessionId),
        };
      },
      normalize: (parsed, sourcePath) => ({
        success: true,
        payload: {
          sourceApp: "codex",
          sourceSessionId: parsed.sourceSessionId,
          sourcePath,
          capturedAt: Date.now(),
          model: parsed.model,
          provider: parsed.provider,
          inputTokens: parsed.tokens?.inputTokens,
          outputTokens: parsed.tokens?.outputTokens,
          totalTokens: parsed.tokens?.totalTokens,
        },
      }),
    };

    await scanWithAdapter(adapter);
    currentSession = createDiscoveredSession({ modifiedAt: 2000, size: 400 });
    const second = await scanWithAdapter(adapter);

    expect(parseCalls).toBe(2);
    expect(second.stats.cacheHits).toBe(0);
    expect(second.stats.cacheMisses).toBe(1);
  });
});
