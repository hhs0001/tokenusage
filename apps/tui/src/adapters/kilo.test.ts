import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { KiloAdapter } from "./kilo";

const testDir = path.join(os.tmpdir(), `kilo-adapter-test-${Date.now()}`);
const tasksDir = path.join(testDir, "cli", "global", "tasks");
const globalDir = path.join(testDir, "cli", "global");

function makeUiMessages(
  entries: Array<{ ts: number; text: string }>
): string {
  return JSON.stringify(
    entries.map((e) => ({
      ts: e.ts,
      type: "say",
      say: "api_req_started",
      text: e.text,
    }))
  );
}

describe("KiloAdapter", () => {
  let adapter: KiloAdapter;

  beforeEach(() => {
    adapter = new KiloAdapter();
    fs.mkdirSync(tasksDir, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("discovers task directories with ui_messages.json", async () => {
    const taskDir = path.join(tasksDir, "task-1");
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(
      path.join(taskDir, "ui_messages.json"),
      makeUiMessages([
        {
          ts: 1700000000000,
          text: JSON.stringify({
            tokensIn: 100,
            tokensOut: 50,
            cacheWrites: 0,
            cacheReads: 10,
            cost: 0,
            inferenceProvider: "xAI",
          }),
        },
      ])
    );

    const result = await adapter.discover(tasksDir);

    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.sourceSessionId).toBe("task-1");
  });

  it("parses Kilo task with aggregated token usage", async () => {
    const taskDir = path.join(tasksDir, "task-2");
    fs.mkdirSync(taskDir, { recursive: true });

    const uiMessages = makeUiMessages([
      {
        ts: 1700000000000,
        text: JSON.stringify({
          apiProtocol: "openai",
          tokensIn: 9460,
          tokensOut: 155,
          cacheWrites: 0,
          cacheReads: 576,
          cost: 0,
          usageMissing: false,
          inferenceProvider: "xAI",
        }),
      },
      {
        ts: 1700000010000,
        text: JSON.stringify({
          apiProtocol: "openai",
          tokensIn: 23189,
          tokensOut: 355,
          cacheWrites: 0,
          cacheReads: 768,
          cost: 0.01,
          usageMissing: false,
          inferenceProvider: "xAI",
        }),
      },
    ]);

    fs.writeFileSync(path.join(taskDir, "ui_messages.json"), uiMessages);

    const result = await adapter.parse({
      sourceSessionId: "task-2",
      sourcePath: path.join(taskDir, "ui_messages.json"),
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.tokens?.inputTokens).toBe(32649);
    expect(result.session?.tokens?.outputTokens).toBe(510);
    expect(result.session?.tokens?.cacheReadTokens).toBe(1344);
    expect(result.session?.tokens?.cacheWriteTokens).toBe(0);
    expect(result.session?.tokens?.totalTokens).toBe(34503);
    expect(result.session?.estimatedCostUsd).toBe(0.01);
    expect(result.session?.provider).toBe("openai");
    expect(result.session?.sessionStartedAt).toBe(1700000000000);
    expect(result.session?.sessionEndedAt).toBe(1700000010000);
    expect(result.session?.rawMetadata?.apiRequestCount).toBe(2);
  });

  it("extracts model and project from global-state.json", async () => {
    const taskDir = path.join(tasksDir, "task-3");
    fs.mkdirSync(taskDir, { recursive: true });

    fs.writeFileSync(
      path.join(taskDir, "ui_messages.json"),
      makeUiMessages([
        {
          ts: 1700000000000,
          text: JSON.stringify({
            tokensIn: 100,
            tokensOut: 50,
            cacheWrites: 0,
            cacheReads: 10,
            cost: 0,
            inferenceProvider: "xAI",
          }),
        },
      ])
    );

    fs.writeFileSync(
      path.join(globalDir, "global-state.json"),
      JSON.stringify({
        kilocodeModel: "x-ai/grok-code-fast-1",
        taskHistory: [
          {
            id: "task-3",
            ts: 1700000000000,
            task: "some task",
            workspace: "E:\\projetos\\myproject",
            mode: "code",
          },
        ],
      })
    );

    const result = await adapter.parse({
      sourceSessionId: "task-3",
      sourcePath: path.join(taskDir, "ui_messages.json"),
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.model).toBe("x-ai/grok-code-fast-1");
    expect(result.session?.provider).toBe("openai");
    expect(result.session?.project).toBe("myproject");
  });

  it("detects anthropic provider from claude model", async () => {
    const taskDir = path.join(tasksDir, "task-4");
    fs.mkdirSync(taskDir, { recursive: true });

    fs.writeFileSync(
      path.join(taskDir, "ui_messages.json"),
      makeUiMessages([
        {
          ts: 1700000000000,
          text: JSON.stringify({
            tokensIn: 100,
            tokensOut: 50,
            cacheWrites: 0,
            cacheReads: 10,
            cost: 0,
          }),
        },
      ])
    );

    fs.writeFileSync(
      path.join(globalDir, "global-state.json"),
      JSON.stringify({
        kilocodeModel: "anthropic/claude-sonnet-4-5",
        taskHistory: [],
      })
    );

    const result = await adapter.parse({
      sourceSessionId: "task-4",
      sourcePath: path.join(taskDir, "ui_messages.json"),
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.model).toBe("anthropic/claude-sonnet-4-5");
    expect(result.session?.provider).toBe("anthropic");
  });

  it("handles tasks without token usage gracefully", async () => {
    const taskDir = path.join(tasksDir, "task-5");
    fs.mkdirSync(taskDir, { recursive: true });

    fs.writeFileSync(
      path.join(taskDir, "ui_messages.json"),
      makeUiMessages([
        {
          ts: 1700000000000,
          text: JSON.stringify({ apiProtocol: "openai" }),
        },
      ])
    );

    fs.writeFileSync(
      path.join(globalDir, "global-state.json"),
      JSON.stringify({
        kilocodeModel: "grok-code-fast-1",
        taskHistory: [],
      })
    );

    const result = await adapter.parse({
      sourceSessionId: "task-5",
      sourcePath: path.join(taskDir, "ui_messages.json"),
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.tokens).toBeUndefined();
    expect(result.session?.model).toBe("grok-code-fast-1");
  });

  it("rejects empty or malformed ui_messages files", async () => {
    const taskDir = path.join(tasksDir, "task-6");
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(path.join(taskDir, "ui_messages.json"), "");

    const result = await adapter.parse({
      sourceSessionId: "task-6",
      sourcePath: path.join(taskDir, "ui_messages.json"),
      modifiedAt: Date.now(),
      size: 0,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("Empty");
  });

  it("returns error when no api_req_started entries exist", async () => {
    const taskDir = path.join(tasksDir, "task-7");
    fs.mkdirSync(taskDir, { recursive: true });

    fs.writeFileSync(
      path.join(taskDir, "ui_messages.json"),
      JSON.stringify([
        { ts: 1700000000000, type: "say", say: "text", text: "hello" },
      ])
    );

    const result = await adapter.parse({
      sourceSessionId: "task-7",
      sourcePath: path.join(taskDir, "ui_messages.json"),
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("No Kilo CLI api_req_started entries");
  });

  it("returns discovery error when tasks directory does not exist", async () => {
    const result = await adapter.discover("/nonexistent/path");

    expect(result.sessions).toHaveLength(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.message).toContain(
      "Kilo CLI tasks directory not found"
    );
  });

  it("normalizes various inferenceProvider values", async () => {
    const taskDir = path.join(tasksDir, "task-8");
    fs.mkdirSync(taskDir, { recursive: true });

    fs.writeFileSync(
      path.join(taskDir, "ui_messages.json"),
      makeUiMessages([
        {
          ts: 1700000000000,
          text: JSON.stringify({
            tokensIn: 100,
            tokensOut: 50,
            cacheWrites: 0,
            cacheReads: 10,
            cost: 0,
            inferenceProvider: "Anthropic",
          }),
        },
      ])
    );

    const result = await adapter.parse({
      sourceSessionId: "task-8",
      sourcePath: path.join(taskDir, "ui_messages.json"),
      modifiedAt: Date.now(),
      size: 100,
    });

    expect(result.success).toBe(true);
    expect(result.session?.provider).toBe("anthropic");
  });
});
