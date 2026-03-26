import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { OpenCodeAdapter } from "./opencode";

const testDir = path.join(os.tmpdir(), `opencode-adapter-test-${Date.now()}`);
const dataDir = path.join(testDir, ".local", "share", "opencode");
const sessionsDir = path.join(dataDir, "storage", "session");
const messagesDir = path.join(dataDir, "storage", "message");

describe("OpenCodeAdapter", () => {
  let adapter: OpenCodeAdapter;

  beforeEach(() => {
    adapter = new OpenCodeAdapter();
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.mkdirSync(messagesDir, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("discovers OpenCode sessions under storage/session", async () => {
    const projectDir = path.join(sessionsDir, "project-hash");
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, "session-1.json"),
      JSON.stringify({ id: "session-1", title: "Session 1" })
    );

    const result = await adapter.discover(dataDir);

    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.sourceSessionId).toBe("session-1");
  });

  it("parses OpenCode session metadata and aggregates message usage", async () => {
    const projectDir = path.join(sessionsDir, "project-hash");
    const sessionFile = path.join(projectDir, "session-2.json");
    const sessionMessagesDir = path.join(messagesDir, "session-2");
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(sessionMessagesDir, { recursive: true });

    fs.writeFileSync(
      sessionFile,
      JSON.stringify({
        id: "session-2",
        parentID: "parent-1",
        title: "Fix parser",
        projectID: "project-123",
        directory: "E:\\projetos\\tokenusage",
      })
    );

    fs.writeFileSync(
      path.join(sessionMessagesDir, "msg_1.json"),
      JSON.stringify({
        id: "msg_1",
        sessionID: "session-2",
        providerID: "anthropic",
        modelID: "claude-sonnet-4-5",
        time: {
          created: 1710000000000,
          completed: 1710000005000,
        },
        tokens: {
          input: 100,
          output: 50,
          reasoning: 10,
          cache: {
            read: 20,
            write: 5,
          },
        },
        cost: 0.0025,
      })
    );

    fs.writeFileSync(
      path.join(sessionMessagesDir, "msg_2.json"),
      JSON.stringify({
        id: "msg_2",
        sessionID: "session-2",
        providerID: "openai",
        modelID: "gpt-5",
        time: {
          created: 1710000010000,
          completed: 1710000020000,
        },
        tokens: {
          input: 40,
          output: 15,
          cache: {
            read: 3,
          },
        },
        cost: 0,
      })
    );

    const result = await adapter.parse({
      sourceSessionId: "session-2",
      sourcePath: sessionFile,
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.project).toBe("tokenusage");
    expect(result.session?.model).toBe("gpt-5");
    expect(result.session?.provider).toBe("openai");
    expect(result.session?.tokens?.inputTokens).toBe(140);
    expect(result.session?.tokens?.outputTokens).toBe(65);
    expect(result.session?.tokens?.cacheReadTokens).toBe(23);
    expect(result.session?.tokens?.cacheWriteTokens).toBe(5);
    expect(result.session?.tokens?.reasoningTokens).toBe(10);
    expect(result.session?.tokens?.totalTokens).toBe(243);
    expect(result.session?.estimatedCostUsd).toBe(0.0025);
    expect(result.session?.rawMetadata?.parentSessionId).toBe("parent-1");
    expect(result.session?.rawMetadata?.usageMessageCount).toBe(2);
  });

  it("skips duplicate message ids and rejects sessions without usable usage records", async () => {
    const projectDir = path.join(sessionsDir, "project-hash");
    const sessionFile = path.join(projectDir, "session-3.json");
    const sessionMessagesDir = path.join(messagesDir, "session-3");
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(sessionMessagesDir, { recursive: true });

    fs.writeFileSync(sessionFile, JSON.stringify({ id: "session-3", title: "Duplicates" }));
    fs.writeFileSync(
      path.join(sessionMessagesDir, "msg_dup_a.json"),
      JSON.stringify({
        id: "dup-msg",
        providerID: "anthropic",
        modelID: "claude-opus-4-5",
        time: { created: 1710000100000 },
        tokens: { input: 10, output: 5 },
      })
    );
    fs.writeFileSync(
      path.join(sessionMessagesDir, "msg_dup_b.json"),
      JSON.stringify({
        id: "dup-msg",
        providerID: "anthropic",
        modelID: "claude-opus-4-5",
        time: { created: 1710000105000 },
        tokens: { input: 99, output: 99 },
      })
    );

    const parsed = await adapter.parse({
      sourceSessionId: "session-3",
      sourcePath: sessionFile,
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(parsed.success).toBe(true);
    expect(parsed.session?.tokens?.inputTokens).toBe(10);
    expect(parsed.session?.tokens?.outputTokens).toBe(5);
    expect(parsed.session?.rawMetadata?.usageMessageCount).toBe(1);

    const emptySessionFile = path.join(projectDir, "session-4.json");
    const emptyMessagesDir = path.join(messagesDir, "session-4");
    fs.writeFileSync(emptySessionFile, JSON.stringify({ id: "session-4" }));
    fs.mkdirSync(emptyMessagesDir, { recursive: true });
    fs.writeFileSync(
      path.join(emptyMessagesDir, "msg_ignored.json"),
      JSON.stringify({
        id: "msg_ignored",
        modelID: "claude-sonnet-4-5",
        tokens: { input: 0, output: 0 },
      })
    );

    const emptyResult = await adapter.parse({
      sourceSessionId: "session-4",
      sourcePath: emptySessionFile,
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(emptyResult.success).toBe(false);
    expect(emptyResult.error).toContain("No OpenCode usage messages found");
  });
});
