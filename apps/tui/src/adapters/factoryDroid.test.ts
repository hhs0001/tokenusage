import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { FactoryDroidAdapter } from "./factoryDroid";

const testDir = path.join(os.tmpdir(), `factory-droid-adapter-test-${Date.now()}`);
const sessionsDir = path.join(testDir, ".factory", "sessions");

describe("FactoryDroidAdapter", () => {
  let adapter: FactoryDroidAdapter;

  beforeEach(() => {
    adapter = new FactoryDroidAdapter();
    fs.mkdirSync(sessionsDir, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("discovers root and nested factory sessions", async () => {
    const rootSession = path.join(sessionsDir, "root-session.jsonl");
    const nestedDir = path.join(sessionsDir, "-E-projetos-tokenusage");
    const nestedSession = path.join(nestedDir, "nested-session.jsonl");

    fs.writeFileSync(rootSession, JSON.stringify({ type: "session_start", id: "root-session" }));
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(nestedSession, JSON.stringify({ type: "session_start", id: "nested-session" }));

    const result = await adapter.discover(sessionsDir);

    expect(result.sessions).toHaveLength(2);
    expect(result.sessions.map((item) => item.sourceSessionId)).toContain("root-session");
    expect(result.sessions.map((item) => item.sourceSessionId)).toContain("nested-session");
  });

  it("parses token usage from settings and metadata from jsonl", async () => {
    const projectDir = path.join(sessionsDir, "-E-projetos-tokenusage");
    const sessionFile = path.join(projectDir, "session-1.jsonl");
    const settingsFile = path.join(projectDir, "session-1.settings.json");
    fs.mkdirSync(projectDir, { recursive: true });

    fs.writeFileSync(
      sessionFile,
      [
        JSON.stringify({
          type: "session_start",
          id: "session-1",
          title: "Implement adapter",
          sessionTitle: "New Session",
          owner: "heito",
          version: 2,
          cwd: "E:\\projetos\\tokenusage",
          decompSessionType: "worker",
          decompMissionId: "mission-1",
        }),
        JSON.stringify({
          type: "message",
          id: "msg-1",
          timestamp: "2026-03-10T20:00:00.000Z",
          message: {
            role: "user",
            content: [
              {
                type: "text",
                text: "<system-reminder>\nModel: OpenAI GPT-5-Codex (Auto)\nToday's date: 2026-03-10\n</system-reminder>",
              },
            ],
          },
        }),
        JSON.stringify({
          type: "message",
          id: "msg-2",
          timestamp: "2026-03-10T20:15:00.000Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "done" }],
          },
        }),
      ].join("\n")
    );

    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        assistantActiveTimeMs: 45000,
        model: "gpt-5.4",
        providerLock: "openai",
        apiProviderLock: "openai",
        interactionMode: "auto",
        tokenUsage: {
          inputTokens: 1000,
          outputTokens: 250,
          cacheCreationTokens: 0,
          cacheReadTokens: 500,
          thinkingTokens: 75,
        },
      })
    );

    const result = await adapter.parse({
      sourceSessionId: "session-1",
      sourcePath: sessionFile,
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.project).toBe("tokenusage");
    expect(result.session?.model).toBe("gpt-5.4");
    expect(result.session?.provider).toBe("openai");
    expect(result.session?.sessionStartedAt).toBe(new Date("2026-03-10T20:00:00.000Z").getTime());
    expect(result.session?.sessionEndedAt).toBe(new Date("2026-03-10T20:15:00.000Z").getTime());
    expect(result.session?.tokens?.inputTokens).toBe(1000);
    expect(result.session?.tokens?.outputTokens).toBe(250);
    expect(result.session?.tokens?.cacheReadTokens).toBe(500);
    expect(result.session?.tokens?.reasoningTokens).toBe(75);
    expect(result.session?.tokens?.totalTokens).toBe(1825);
    expect(result.session?.rawMetadata?.decompMissionId).toBe("mission-1");
    expect(result.session?.rawMetadata?.assistantActiveTimeMs).toBe(45000);
    expect(result.session?.rawMetadata?.modelSource).toBe("settings");
  });

  it("falls back to model from system reminder when settings model is missing", async () => {
    const sessionFile = path.join(sessionsDir, "session-2.jsonl");
    const settingsFile = path.join(sessionsDir, "session-2.settings.json");

    fs.writeFileSync(
      sessionFile,
      [
        JSON.stringify({ type: "session_start", id: "session-2", title: "Fallback model" }),
        JSON.stringify({
          type: "message",
          id: "msg-1",
          timestamp: "2026-03-10T20:00:00.000Z",
          message: {
            role: "user",
            content: [
              {
                type: "text",
                text: "<system-reminder>\nModel: Gemini 3 Pro\nToday's date: 2026-03-10\n</system-reminder>",
              },
            ],
          },
        }),
      ].join("\n")
    );

    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        providerLock: "google",
        tokenUsage: {
          inputTokens: 10,
          outputTokens: 5,
          cacheCreationTokens: 2,
          cacheReadTokens: 3,
          thinkingTokens: 0,
        },
      })
    );

    const result = await adapter.parse({
      sourceSessionId: "session-2",
      sourcePath: sessionFile,
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.model).toBe("Gemini 3 Pro");
    expect(result.session?.provider).toBe("unknown");
    expect(result.session?.rawMetadata?.modelSource).toBe("session-reminder");
    expect(result.session?.tokens?.cacheWriteTokens).toBe(2);
    expect(result.session?.tokens?.totalTokens).toBe(20);
  });

  it("treats sessions without valid settings metadata as broken", async () => {
    const sessionFile = path.join(sessionsDir, "session-3.jsonl");

    fs.writeFileSync(
      sessionFile,
      JSON.stringify({
        type: "session_start",
        id: "session-3",
        title: "Broken session",
      })
    );

    const result = await adapter.parse({
      sourceSessionId: "session-3",
      sourcePath: sessionFile,
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("settings file");
  });
});
