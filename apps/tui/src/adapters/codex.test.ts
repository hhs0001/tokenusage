import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { CodexAdapter } from "./codex";

const testDir = path.join(os.tmpdir(), `codex-adapter-test-${Date.now()}`);
const sessionsDir = path.join(testDir, "sessions");

describe("CodexAdapter", () => {
  let adapter: CodexAdapter;

  beforeEach(() => {
    adapter = new CodexAdapter();
    fs.mkdirSync(sessionsDir, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("discovers nested codex session files", async () => {
    const sessionFile = path.join(sessionsDir, "2026", "03", "10", "rollout-1.jsonl");
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, '{"type":"session_meta","payload":{"cwd":"E:\\\\projetos\\\\tokenusage"}}');

    const result = await adapter.discover(sessionsDir);

    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.sourceSessionId).toBe("2026/03/10/rollout-1");
  });

  it("parses codex token_count events with cumulative totals", async () => {
    const sessionFile = path.join(sessionsDir, "2026", "03", "10", "rollout-2.jsonl");
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, [
      JSON.stringify({
        timestamp: "2026-03-10T20:00:00.000Z",
        type: "session_meta",
        payload: {
          cwd: "E:\\projetos\\tokenusage",
          cli_version: "0.0.1",
          originator: "codex_cli",
          source: "cli",
          git: { branch: "main" },
        },
      }),
      JSON.stringify({
        timestamp: "2026-03-10T20:00:01.000Z",
        type: "turn_context",
        payload: {
          cwd: "E:\\projetos\\tokenusage",
          model: "gpt-5-codex",
        },
      }),
      JSON.stringify({
        timestamp: "2026-03-10T20:00:02.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 200,
              output_tokens: 300,
              reasoning_output_tokens: 50,
              total_tokens: 1300,
            },
            last_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 200,
              output_tokens: 300,
              reasoning_output_tokens: 50,
              total_tokens: 1300,
            },
            model: "gpt-5-codex",
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-03-10T20:10:02.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 1600,
              cached_input_tokens: 250,
              output_tokens: 500,
              reasoning_output_tokens: 80,
              total_tokens: 2100,
            },
          },
        },
      }),
    ].join("\n"));

    const result = await adapter.parse({
      sourceSessionId: "2026/03/10/rollout-2",
      sourcePath: sessionFile,
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.project).toBe("tokenusage");
    expect(result.session?.model).toBe("gpt-5-codex");
    expect(result.session?.provider).toBe("openai");
    expect(result.session?.tokens?.inputTokens).toBe(1600);
    expect(result.session?.tokens?.cacheReadTokens).toBe(250);
    expect(result.session?.tokens?.outputTokens).toBe(500);
    expect(result.session?.tokens?.reasoningTokens).toBe(80);
    expect(result.session?.tokens?.totalTokens).toBe(2100);
    expect(result.session?.rawMetadata?.tokenEventCount).toBe(2);
  });

  it("falls back to legacy model when codex metadata is missing", async () => {
    const sessionFile = path.join(sessionsDir, "legacy.jsonl");
    fs.writeFileSync(sessionFile, JSON.stringify({
      timestamp: "2026-03-10T20:00:02.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 500,
            cached_input_tokens: 0,
            output_tokens: 100,
            reasoning_output_tokens: 20,
            total_tokens: 600,
          },
        },
      },
    }));

    const result = await adapter.parse({
      sourceSessionId: "legacy",
      sourcePath: sessionFile,
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.model).toBe("gpt-5");
    expect(result.session?.provider).toBe("openai");
    expect(result.session?.rawMetadata?.legacyFallbackModel).toBe(true);
  });
});
