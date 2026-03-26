/**
 * Tests for local configuration persistence.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { Database } from "bun:sqlite";

// We'll test the config module directly
const testConfigDir = path.join(os.tmpdir(), "tokenusage-test-" + Date.now());

// Helper to set/get config path for testing
function setTestConfigPath(): void {
  process.env.HOME = testConfigDir;
  process.env.USERPROFILE = testConfigDir;
}

describe("Config Module", () => {
  beforeEach(() => {
    // Create temp dir
    if (!fs.existsSync(testConfigDir)) {
      fs.mkdirSync(testConfigDir, { recursive: true });
    }
    setTestConfigPath();
    
    const { closeLocalDb } = require("./localDb");
    closeLocalDb();
    const { clearConfig, clearSyncState } = require("./index");
    clearConfig();
    clearSyncState();
  });
  
  afterEach(() => {
    const { closeLocalDb } = require("./localDb");
    closeLocalDb();
  });
  
  describe("configExists", () => {
    it("returns false when no config exists", () => {
      const { configExists, getConfigPath } = require("./config");
      expect(configExists()).toBe(false);
    });
    
    it("returns true when config exists", () => {
      const { saveConfig, configExists } = require("./config");
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      expect(configExists()).toBe(true);
    });
  });
  
  describe("saveConfig and loadConfig", () => {
    it("saves and loads config correctly", () => {
      const { saveConfig, loadConfig } = require("./config");
      
      const testConfig = {
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      };
      
      saveConfig(testConfig);
      const loaded = loadConfig();
      
      expect(loaded).not.toBeNull();
      expect(loaded!.deploymentUrl).toBe(testConfig.deploymentUrl);
      expect(loaded!.apiKey).toBe(testConfig.apiKey);
      expect(loaded!.version).toBe(1);
    });

    it("normalizes deployment URLs that include /ingest", () => {
      const { saveConfig, loadConfig } = require("./config");

      saveConfig({
        deploymentUrl: "https://test.convex.site/ingest",
        apiKey: "tu_live_" + "a".repeat(64),
      });

      const loaded = loadConfig();
      expect(loaded).not.toBeNull();
      expect(loaded!.deploymentUrl).toBe("https://test.convex.site");
    });
    
    it("returns null for an invalid sqlite file", () => {
      const { getConfigPath } = require("./config");
      const { closeLocalDb } = require("./localDb");
      const previousHome = process.env.HOME;
      const previousUserProfile = process.env.USERPROFILE;
      const brokenDir = path.join(testConfigDir, "broken-db");

      closeLocalDb();
      process.env.HOME = brokenDir;
      process.env.USERPROFILE = brokenDir;

      const brokenPath = getConfigPath();
      fs.mkdirSync(path.dirname(brokenPath), { recursive: true });
      fs.writeFileSync(brokenPath, "not a sqlite database");

      const { loadConfig } = require("./config");
      expect(loadConfig()).toBeNull();

      closeLocalDb();
      process.env.HOME = previousHome;
      process.env.USERPROFILE = previousUserProfile;
    });
    
    it("returns null for missing required fields", () => {
      const { getConfigPath } = require("./config");
      const { closeLocalDb } = require("./localDb");

      closeLocalDb();
      fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });

      const db = new Database(getConfigPath(), { create: true, strict: true });
      db.run("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);");
      db.run("DELETE FROM config");
      db.query("INSERT INTO config (key, value, updated_at) VALUES ($key, $value, $updatedAt)").run({
        key: "version",
        value: "1",
        updatedAt: Date.now(),
      });
      db.close(false);

      const { loadConfig } = require("./config");
      expect(loadConfig()).toBeNull();
    });
  });
  
  describe("validateConfig", () => {
    it("validates correct config", () => {
      const { validateConfig } = require("./config");
      
      const result = validateConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(result.redacted).toBeDefined();
    });
    
    it("rejects missing deployment URL", () => {
      const { validateConfig } = require("./config");
      
      const result = validateConfig({
        deploymentUrl: "",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });
    
    it("rejects invalid deployment URL format", () => {
      const { validateConfig } = require("./config");
      
      const result = validateConfig({
        deploymentUrl: "not-a-url",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes("Invalid deployment URL"))).toBe(true);
    });
    
    it("rejects invalid API key format", () => {
      const { validateConfig } = require("./config");
      
      const result = validateConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "invalid-key",
      });
      
      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes("Invalid API key"))).toBe(true);
    });
    
    it("accepts localhost deployment URL for development", () => {
      const { validateConfig } = require("./config");
      
      const result = validateConfig({
        deploymentUrl: "http://localhost:3000",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      expect(result.valid).toBe(true);
    });

    it("accepts deployment URLs pasted with /ingest", () => {
      const { validateConfig } = require("./config");

      const result = validateConfig({
        deploymentUrl: "https://test.convex.site/ingest",
        apiKey: "tu_live_" + "a".repeat(64),
      });

      expect(result.valid).toBe(true);
      expect(result.redacted?.deploymentUrl).toBe("https://test.convex.site");
    });
  });
  
  describe("redactApiKey", () => {
    it("redacts API key showing only prefix", () => {
      const { redactApiKey } = require("./config");
      
      // Create a key with known format - "tu_live_" is 8 chars, then 4 more for 12 total prefix
      const key = "tu_live_abcd" + "x".repeat(52); // Total 64 chars after prefix
      const redacted = redactApiKey(key);
      
      // First 12 characters + "..."
      expect(redacted).toBe("tu_live_abcd...");
      expect(redacted.length).toBeLessThan(key.length);
    });
    
    it("handles short keys", () => {
      const { redactApiKey } = require("./config");
      
      const redacted = redactApiKey("short");
      expect(redacted).toBe("short");
    });
  });
});
