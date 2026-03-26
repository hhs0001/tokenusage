/**
 * Tests for Claude Code adapter.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { ClaudeCodeAdapter, ClaudeCodeArtifactAdapter } from "./claudeCode";

const testDir = path.join(os.tmpdir(), "claude-code-test-" + Date.now());
const projectsDir = path.join(testDir, "projects");
const projectSessionsDir = path.join(projectsDir, "E--projetos-sample");
const transcriptsDir = path.join(testDir, "transcripts");
const statsCacheFile = path.join(testDir, "stats-cache.json");

describe("ClaudeCodeAdapter", () => {
  let adapter: ClaudeCodeAdapter;
  let artifactAdapter: ClaudeCodeArtifactAdapter;

  beforeEach(() => {
    adapter = new ClaudeCodeAdapter();
    artifactAdapter = new ClaudeCodeArtifactAdapter();

    if (!fs.existsSync(projectSessionsDir)) {
      fs.mkdirSync(projectSessionsDir, { recursive: true });
    }
    if (!fs.existsSync(transcriptsDir)) {
      fs.mkdirSync(transcriptsDir, { recursive: true });
    }
  });

  afterEach(() => {
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  describe("discover", () => {
    it("returns empty result when directory does not exist", async () => {
      const result = await adapter.discover("/nonexistent/path");

      expect(result.sessions).toHaveLength(0);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]?.recoverable).toBe(false);
    });

    it("discovers Claude Code project session files", async () => {
      fs.writeFileSync(
        path.join(projectSessionsDir, "11111111-1111-1111-1111-111111111111.jsonl"),
        JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "11111111-1111-1111-1111-111111111111" })
      );
      fs.writeFileSync(
        path.join(projectSessionsDir, "22222222-2222-2222-2222-222222222222.jsonl"),
        JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "22222222-2222-2222-2222-222222222222" })
      );
      fs.writeFileSync(path.join(projectSessionsDir, "sessions-index.json"), JSON.stringify({ version: 1 }));

      const result = await adapter.discover(projectsDir);

      expect(result.sessions).toHaveLength(2);
      expect(result.sessions.map((s) => s.sourceSessionId)).toContain("11111111-1111-1111-1111-111111111111");
      expect(result.sessions.map((s) => s.sourceSessionId)).toContain("22222222-2222-2222-2222-222222222222");
    });

    it("aggregates nested session directories into discovered sessions", async () => {
      const subagentDir = path.join(projectSessionsDir, "abc-session", "subagents");
      fs.mkdirSync(subagentDir, { recursive: true });

      fs.writeFileSync(
        path.join(projectSessionsDir, "main-session.jsonl"),
        JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "main-session" })
      );
      fs.writeFileSync(
        path.join(subagentDir, "agent-session.jsonl"),
        JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "agent-session" })
      );

      const result = await adapter.discover(projectsDir);

      expect(result.sessions).toHaveLength(2);
      expect(result.sessions.map((s) => s.sourceSessionId)).toContain("main-session");
      expect(result.sessions.map((s) => s.sourceSessionId)).toContain("abc-session");
    });

    it("artifact mode excludes nested subagent files", async () => {
      const subagentDir = path.join(projectSessionsDir, "abc-session", "subagents");
      fs.mkdirSync(subagentDir, { recursive: true });

      fs.writeFileSync(
        path.join(projectSessionsDir, "main-session.jsonl"),
        JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "main-session" })
      );
      fs.writeFileSync(
        path.join(subagentDir, "agent-session.jsonl"),
        JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "agent-session" })
      );

      const result = await artifactAdapter.discover(projectsDir);

      expect(result.sessions).toHaveLength(1);
      expect(result.sessions[0]?.sourceSessionId).toBe("main-session");
    });

    it("sorts sessions by modification time", async () => {
      const olderFile = path.join(projectSessionsDir, "older-session.jsonl");
      const newerFile = path.join(projectSessionsDir, "newer-session.jsonl");

      fs.writeFileSync(olderFile, JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "older-session" }));
      await new Promise((r) => setTimeout(r, 10));
      fs.writeFileSync(newerFile, JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "newer-session" }));

      const result = await adapter.discover(projectsDir);

      expect(result.sessions).toHaveLength(2);
      expect(result.sessions[0]!.sourceSessionId).toBe("newer-session");
      expect(result.sessions[1]!.sourceSessionId).toBe("older-session");
    });

    it("includes legacy transcript sessions in default discovery", async () => {
      fs.writeFileSync(
        path.join(transcriptsDir, "ses_legacy123.jsonl"),
        JSON.stringify({ type: "user", timestamp: new Date().toISOString(), content: "hello" })
      );

      const result = await adapter.discover(testDir);

      expect(result.sessions.some((item) => item.sourceSessionId === "legacy123")).toBe(true);
    });

    it("includes legacy stats-cache daily model sessions in default discovery", async () => {
      fs.writeFileSync(
        statsCacheFile,
        JSON.stringify({
          dailyModelTokens: [
            {
              date: "2026-01-18",
              tokensByModel: {
                "claude-opus-4-5-thinking": 23040823,
              },
            },
          ],
          modelUsage: {
            "claude-opus-4-5-thinking": {
              inputTokens: 20000000,
              outputTokens: 1000000,
              cacheReadInputTokens: 1500000,
              cacheCreationInputTokens: 540823,
            },
          },
        })
      );

      const result = await adapter.discover(testDir);

      expect(
        result.sessions.some(
          (item) => item.sourceSessionId === "legacy-stats:2026-01-18:claude-opus-4-5-thinking"
        )
      ).toBe(true);
    });
  });

  describe("parse", () => {
    it("parses a valid Claude Code project session file", async () => {
      const sessionFile = path.join(projectSessionsDir, "test-session.jsonl");
      const timestamp = new Date().toISOString();

      fs.writeFileSync(sessionFile, [
        JSON.stringify({ type: "user", timestamp, sessionId: "test-session", cwd: "E:\\projetos\\sample" }),
        JSON.stringify({
          type: "assistant",
          timestamp,
          sessionId: "test-session",
          message: {
            id: "msg-1",
            role: "assistant",
            model: "claude-opus-4-6-thinking",
            usage: {
              input_tokens: 100,
              output_tokens: 50,
              cache_read_input_tokens: 25,
              cache_creation_input_tokens: 5,
            },
          },
        }),
      ].join("\n"));

      const result = await adapter.parse({
        sourceSessionId: "test-session",
        sourcePath: sessionFile,
        modifiedAt: Date.now(),
        size: 100,
      });

      expect(result.success).toBe(true);
      expect(result.session).toBeDefined();
      expect(result.session!.tokens?.inputTokens).toBe(100);
      expect(result.session!.tokens?.outputTokens).toBe(50);
      expect(result.session!.tokens?.cacheReadTokens).toBe(25);
      expect(result.session!.tokens?.cacheWriteTokens).toBe(5);
      expect(result.session!.tokens?.totalTokens).toBe(180);
      expect(result.session!.model).toBe("claude-opus-4-6-thinking");
    });

    it("aggregates root and subagent artifacts from the same session", async () => {
      const sessionDir = path.join(projectSessionsDir, "aggregate-session");
      const subagentDir = path.join(sessionDir, "subagents");
      const rootSessionFile = path.join(projectSessionsDir, "aggregate-session.jsonl");
      fs.mkdirSync(subagentDir, { recursive: true });

      fs.writeFileSync(rootSessionFile, [
        JSON.stringify({
          type: "assistant",
          timestamp: new Date("2024-01-01T10:00:00Z").toISOString(),
          sessionId: "aggregate-session",
          message: {
            id: "msg-root",
            role: "assistant",
            model: "claude-opus-4-6-thinking",
            usage: {
              input_tokens: 100,
              output_tokens: 50,
            },
          },
        }),
      ].join("\n"));

      fs.writeFileSync(path.join(subagentDir, "agent-a1.jsonl"), [
        JSON.stringify({
          type: "assistant",
          timestamp: new Date("2024-01-01T10:01:00Z").toISOString(),
          sessionId: "aggregate-session",
          agentId: "a1",
          message: {
            id: "msg-subagent",
            role: "assistant",
            model: "claude-opus-4-6-thinking",
            usage: {
              input_tokens: 25,
              output_tokens: 10,
            },
          },
        }),
      ].join("\n"));

      const discovered = await adapter.discover(projectsDir);
      const aggregateSession = discovered.sessions.find((item) => item.sourceSessionId === "aggregate-session");

      expect(aggregateSession).toBeDefined();

      const result = await adapter.parse(aggregateSession!);

      expect(result.success).toBe(true);
      expect(result.session!.tokens?.inputTokens).toBe(125);
      expect(result.session!.tokens?.outputTokens).toBe(60);
      expect(result.session!.tokens?.totalTokens).toBe(185);
      expect(result.session!.rawMetadata?.artifactCount).toBe(2);
    });

    it("parses assistant usage when the top-level entry type is assistant", async () => {
      const sessionFile = path.join(projectSessionsDir, "assistant-type-session.jsonl");
      const timestamp = new Date().toISOString();

      fs.writeFileSync(sessionFile, [
        JSON.stringify({
          type: "assistant",
          timestamp,
          sessionId: "assistant-type-session",
          message: {
            id: "msg-1",
            model: "claude-opus-4-6-thinking",
            usage: {
              input_tokens: 120,
              output_tokens: 30,
            },
          },
        }),
      ].join("\n"));

      const result = await adapter.parse({
        sourceSessionId: "assistant-type-session",
        sourcePath: sessionFile,
        modifiedAt: Date.now(),
        size: 100,
      });

      expect(result.success).toBe(true);
      expect(result.session!.tokens?.inputTokens).toBe(120);
      expect(result.session!.tokens?.outputTokens).toBe(30);
      expect(result.session!.tokens?.totalTokens).toBe(150);
    });

    it("keeps repeated assistant message usage when request id is missing", async () => {
      const sessionFile = path.join(projectSessionsDir, "dedupe-session.jsonl");
      const timestamp = new Date().toISOString();

      fs.writeFileSync(sessionFile, [
        JSON.stringify({
          type: "assistant",
          timestamp,
          sessionId: "dedupe-session",
          uuid: "uuid-1",
          message: {
            id: "msg-1",
            role: "assistant",
            model: "claude-opus-4-6-thinking",
            usage: {
              input_tokens: 100,
              output_tokens: 25,
            },
          },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp,
          sessionId: "dedupe-session",
          uuid: "uuid-2",
          message: {
            id: "msg-1",
            role: "assistant",
            model: "claude-opus-4-6-thinking",
            usage: {
              input_tokens: 100,
              output_tokens: 25,
            },
          },
        }),
      ].join("\n"));

      const result = await adapter.parse({
        sourceSessionId: "dedupe-session",
        sourcePath: sessionFile,
        modifiedAt: Date.now(),
        size: 100,
      });

      expect(result.success).toBe(true);
      expect(result.session!.tokens?.inputTokens).toBe(200);
      expect(result.session!.tokens?.outputTokens).toBe(50);
      expect(result.session!.tokens?.totalTokens).toBe(250);
    });

    it("ignores toolUseResult usage to avoid double counting", async () => {
      const sessionFile = path.join(projectSessionsDir, "tool-result-session.jsonl");
      const timestamp = new Date().toISOString();

      fs.writeFileSync(sessionFile, [
        JSON.stringify({
          type: "assistant",
          timestamp,
          sessionId: "tool-result-session",
          requestId: "req-1",
          message: {
            id: "msg-1",
            role: "assistant",
            model: "claude-opus-4-6-thinking",
            usage: {
              input_tokens: 400,
              output_tokens: 150,
              cache_read_input_tokens: 100,
            },
          },
        }),
        JSON.stringify({
          type: "user",
          timestamp,
          sessionId: "tool-result-session",
          uuid: "tool-result-1",
          toolUseResult: {
            usage: {
              input_tokens: 400,
              output_tokens: 150,
              cache_read_input_tokens: 100,
            },
          },
        }),
      ].join("\n"));

      const result = await adapter.parse({
        sourceSessionId: "tool-result-session",
        sourcePath: sessionFile,
        modifiedAt: Date.now(),
        size: 100,
      });

      expect(result.success).toBe(true);
      expect(result.session!.tokens?.inputTokens).toBe(400);
      expect(result.session!.tokens?.outputTokens).toBe(150);
      expect(result.session!.tokens?.cacheReadTokens).toBe(100);
      expect(result.session!.tokens?.totalTokens).toBe(650);
    });

    it("deduplicates repeated assistant usage by message id and request id", async () => {
      const sessionFile = path.join(projectSessionsDir, "request-dedupe-session.jsonl");
      const timestamp = new Date().toISOString();

      fs.writeFileSync(sessionFile, [
        JSON.stringify({
          type: "assistant",
          timestamp,
          sessionId: "request-dedupe-session",
          requestId: "req-1",
          uuid: "uuid-1",
          message: {
            id: "msg-1",
            role: "assistant",
            model: "claude-opus-4-6-thinking",
            usage: {
              input_tokens: 100,
              output_tokens: 25,
            },
          },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp,
          sessionId: "request-dedupe-session",
          requestId: "req-1",
          uuid: "uuid-2",
          message: {
            id: "msg-1",
            role: "assistant",
            model: "claude-opus-4-6-thinking",
            usage: {
              input_tokens: 100,
              output_tokens: 25,
            },
          },
        }),
      ].join("\n"));

      const result = await adapter.parse({
        sourceSessionId: "request-dedupe-session",
        sourcePath: sessionFile,
        modifiedAt: Date.now(),
        size: 100,
      });

      expect(result.success).toBe(true);
      expect(result.session!.tokens?.inputTokens).toBe(100);
      expect(result.session!.tokens?.outputTokens).toBe(25);
      expect(result.session!.tokens?.totalTokens).toBe(125);
    });

    it("returns error for empty file", async () => {
      const sessionFile = path.join(projectSessionsDir, "empty-session.jsonl");
      fs.writeFileSync(sessionFile, "");

      const result = await adapter.parse({
        sourceSessionId: "empty-session",
        sourcePath: sessionFile,
        modifiedAt: Date.now(),
        size: 0,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain("Empty Claude Code session file");
    });

    it("extracts session timestamps", async () => {
      const sessionFile = path.join(projectSessionsDir, "timestamps-session.jsonl");
      const startTime = new Date("2024-01-01T10:00:00Z");
      const endTime = new Date("2024-01-01T11:00:00Z");

      fs.writeFileSync(sessionFile, [
        JSON.stringify({ type: "user", timestamp: startTime.toISOString(), sessionId: "timestamps-session" }),
        JSON.stringify({ type: "assistant", timestamp: endTime.toISOString(), sessionId: "timestamps-session", message: { id: "msg-1", role: "assistant", model: "claude-3-5-sonnet", usage: { input_tokens: 10, output_tokens: 20 } } }),
      ].join("\n"));

      const result = await adapter.parse({
        sourceSessionId: "timestamps-session",
        sourcePath: sessionFile,
        modifiedAt: Date.now(),
        size: 100,
      });

      expect(result.success).toBe(true);
      expect(result.session!.sessionStartedAt).toBe(startTime.getTime());
      expect(result.session!.sessionEndedAt).toBe(endTime.getTime());
    });

    it("parses legacy transcript sessions without token usage", async () => {
      const transcriptFile = path.join(transcriptsDir, "ses_legacy456.jsonl");
      const startTime = new Date("2024-01-01T10:00:00Z");
      const endTime = new Date("2024-01-01T10:05:00Z");

      fs.writeFileSync(transcriptFile, [
        JSON.stringify({ type: "user", timestamp: startTime.toISOString(), content: "hello" }),
        JSON.stringify({ type: "tool_use", timestamp: endTime.toISOString(), tool_name: "glob" }),
      ].join("\n"));

      const result = await adapter.parse({
        sourceSessionId: "legacy456",
        sourcePath: transcriptFile,
        modifiedAt: Date.now(),
        size: 100,
      });

      expect(result.success).toBe(true);
      expect(result.session!.tokens).toBeUndefined();
      expect(result.session!.sessionStartedAt).toBe(startTime.getTime());
      expect(result.session!.sessionEndedAt).toBe(endTime.getTime());
      expect(result.session!.rawMetadata?.sourceFormat).toBe("claude-transcript-jsonl");
    });

    it("parses legacy stats-cache sessions with estimated token breakdown", async () => {
      fs.writeFileSync(
        statsCacheFile,
        JSON.stringify({
          dailyActivity: [
            {
              date: "2026-01-18",
              sessionCount: 6,
            },
          ],
          dailyModelTokens: [
            {
              date: "2026-01-18",
              tokensByModel: {
                "claude-opus-4-5-thinking": 1000,
              },
            },
            {
              date: "2026-01-19",
              tokensByModel: {
                "claude-opus-4-5-thinking": 1000,
              },
            },
          ],
          modelUsage: {
            "claude-opus-4-5-thinking": {
              inputTokens: 1200,
              outputTokens: 200,
              cacheReadInputTokens: 400,
              cacheCreationInputTokens: 200,
              costUSD: 10,
            },
          },
        })
      );

      const result = await adapter.parse({
        sourceSessionId: "legacy-stats:2026-01-18:claude-opus-4-5-thinking",
        sourcePath: `${statsCacheFile}#daily-model:2026-01-18:claude-opus-4-5-thinking`,
        modifiedAt: Date.now(),
        size: 100,
      });

      expect(result.success).toBe(true);
      expect(result.session!.adapter).toBe("claude-code-legacy-stats");
      expect(result.session!.model).toBe("claude-opus-4-5-thinking");
      expect(result.session!.tokens?.inputTokens).toBe(600);
      expect(result.session!.tokens?.outputTokens).toBe(100);
      expect(result.session!.tokens?.cacheReadTokens).toBe(200);
      expect(result.session!.tokens?.cacheWriteTokens).toBe(100);
      expect(result.session!.tokens?.totalTokens).toBe(1000);
      expect(result.session!.estimatedCostUsd).toBe(5);
      expect(result.session!.rawMetadata?.sourceFormat).toBe("claude-stats-cache");
    });
  });

  describe("normalize", () => {
    it("normalizes parsed session to contract format", () => {
      const parsed = {
        sourceSessionId: "test-session",
        sessionStartedAt: 1000000,
        sessionEndedAt: 2000000,
        model: "claude-3-5-sonnet",
        provider: "anthropic" as const,
        tokens: {
          inputTokens: 100,
          outputTokens: 50,
          totalTokens: 150,
        },
        rawMetadata: { test: "value" },
      };

      const result = adapter.normalize(parsed, "/path/to/session.jsonl");

      expect(result.success).toBe(true);
      expect(result.payload).toBeDefined();
      expect(result.payload!.sourceApp).toBe("claude-code");
      expect(result.payload!.sourceSessionId).toBe("test-session");
      expect(result.payload!.inputTokens).toBe(100);
      expect(result.payload!.outputTokens).toBe(50);
    });

    it("warns when no token data found", () => {
      const parsed = {
        sourceSessionId: "no-tokens",
        rawMetadata: {},
      };

      const result = adapter.normalize(parsed, "/path/to/session.jsonl");

      expect(result.success).toBe(true);
      expect(result.warnings).toBeDefined();
      expect(result.warnings!.some((w) => w.includes("No token usage data"))).toBe(true);
    });

    it("rejects invalid session ID", () => {
      const parsed = {
        sourceSessionId: "",
        rawMetadata: {},
      };

      const result = adapter.normalize(parsed, "/path/to/session.jsonl");

      expect(result.success).toBe(false);
      expect(result.errors).toBeDefined();
    });

    it("sanitizes raw metadata", () => {
      const parsed = {
        sourceSessionId: "test",
        rawMetadata: {
          safe_field: "value",
          api_key: "secret123",
          password: "hidden",
        },
      };

      const result = adapter.normalize(parsed, "/path/to/session.jsonl");

      expect(result.success).toBe(true);
      expect(result.payload!.rawMetadata).toBeDefined();
      expect(result.payload!.rawMetadata!.api_key).toBe("[REDACTED]");
      expect(result.payload!.rawMetadata!.password).toBe("[REDACTED]");
      expect(result.payload!.rawMetadata!.safe_field).toBe("value");
    });
  });
});
