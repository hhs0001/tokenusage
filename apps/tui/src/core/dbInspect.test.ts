import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

const testConfigDir = path.join(os.tmpdir(), "tokenusage-dbinspect-test-" + Date.now());

function setTestConfigPath(): void {
  process.env.HOME = testConfigDir;
  process.env.USERPROFILE = testConfigDir;
}

describe("dbInspect", () => {
  beforeEach(() => {
    if (!fs.existsSync(testConfigDir)) {
      fs.mkdirSync(testConfigDir, { recursive: true });
    }

    setTestConfigPath();

    const { closeLocalDb } = require("./localDb");
    closeLocalDb();

    const { clearConfig, saveConfig } = require("./config");
    const { clearScanCache } = require("./scanCache");
    const { getLocalDb } = require("./localDb");
    clearConfig();
    clearScanCache();
    getLocalDb().run("DELETE FROM sent_sessions");
    saveConfig({
      deploymentUrl: "https://test.convex.site",
      apiKey: "tu_live_" + "a".repeat(64),
    });
  });

  afterEach(() => {
    const { closeLocalDb } = require("./localDb");
    closeLocalDb();
  });

  it("returns a summary for all local tables", () => {
    const { inspectLocalDb } = require("./dbInspect");

    const inspection = inspectLocalDb();

    expect(inspection.storagePath.endsWith("state.sqlite")).toBe(true);
    expect(inspection.tables.map((table: { name: string }) => table.name)).toEqual([
      "config",
      "sent_sessions",
      "session_parse_cache",
    ]);
  });

  it("redacts api keys and truncates large cached payloads", () => {
    const { getLocalDb } = require("./localDb");
    const { inspectLocalDb } = require("./dbInspect");

    const db = getLocalDb();
    db.query(
      `INSERT INTO session_parse_cache (
        source_app,
        source_session_id,
        source_path,
        file_modified_at,
        file_size,
        parse_result_json,
        updated_at
      ) VALUES (
        $sourceApp,
        $sourceSessionId,
        $sourcePath,
        $modifiedAt,
        $fileSize,
        $parseResultJson,
        $updatedAt
      )`
    ).run({
      sourceApp: "codex",
      sourceSessionId: "session-1",
      sourcePath: "/tmp/session-1.json",
      modifiedAt: 100,
      fileSize: 200,
      parseResultJson: JSON.stringify({
        success: true,
        sourceSessionId: "session-1",
        session: {
          model: "gpt-5-codex",
          provider: "openai",
          project: "demo",
          ignored: "x".repeat(300),
        },
      }),
      updatedAt: Date.now(),
    });

    const inspection = inspectLocalDb({ sampleLimit: 3, maxValueLength: 80 });
    const configTable = inspection.tables.find((table: { name: string }) => table.name === "config");
    const cacheTable = inspection.tables.find((table: { name: string }) => table.name === "session_parse_cache");

    expect(configTable).toBeDefined();
    expect(cacheTable).toBeDefined();
    expect(configTable.sampleRows.some((row: { key?: string; value?: string }) =>
      row.key === "apiKey" && row.value === "tu_live_aaaa..."
    )).toBe(true);

    const cacheValue = cacheTable.sampleRows[0]?.parse_result_json;
    expect(typeof cacheValue).toBe("string");
    expect((cacheValue as string).length).toBeLessThanOrEqual(80);
    expect((cacheValue as string).includes("gpt-5-codex")).toBe(true);
  });

  it("supports inspecting a single table", () => {
    const { inspectLocalDb } = require("./dbInspect");

    const inspection = inspectLocalDb({ table: "sent_sessions" });

    expect(inspection.tables).toHaveLength(1);
    expect(inspection.tables[0]?.name).toBe("sent_sessions");
  });
});
