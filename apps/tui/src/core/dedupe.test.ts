/**
 * Tests for the dedupe stage.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

// Test config directory
const testConfigDir = path.join(os.tmpdir(), "tokenusage-dedupe-test-" + Date.now());

// Helper to set test config path
function setTestConfigPath(): void {
  process.env.HOME = testConfigDir;
  process.env.USERPROFILE = testConfigDir;
}

// Sample normalized session for testing
function createTestSession(overrides: Record<string, unknown> = {}): import("./types").NormalizedSessionPayload {
  return {
    sourceApp: "claude-code",
    sourceSessionId: "test-session-123",
    capturedAt: Date.now(),
    sessionStartedAt: Date.now() - 3600000,
    sessionEndedAt: Date.now(),
    model: "claude-3-5-sonnet",
    provider: "anthropic",
    inputTokens: 1000,
    outputTokens: 500,
    totalTokens: 1500,
    ...overrides,
  } as import("./types").NormalizedSessionPayload;
}

describe("Dedupe Module", () => {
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
  
  describe("loadSyncState", () => {
    it("returns empty state when no sync state file exists", () => {
      const { loadSyncState } = require("./dedupe");
      
      const state = loadSyncState();
      
      expect(state.sentSessions).toEqual({});
      expect(state.lastSyncBySource).toEqual({});
      expect(state.version).toBe(1);
    });
    
    it("loads existing sync state from file", () => {
      const { saveSyncState, loadSyncState } = require("./dedupe");
      
      // Save a state
      saveSyncState({
        sentSessions: {
          "claude-code": ["session-1", "session-2"],
        },
        lastSyncBySource: {
          "claude-code": 1234567890,
        },
        version: 1,
      });
      
      // Load it back
      const state = loadSyncState();
      
      expect(state.sentSessions["claude-code"]).toEqual(["session-1", "session-2"]);
      expect(state.lastSyncBySource["claude-code"]).toBe(1234567890);
    });
  });
  
  describe("saveSyncState", () => {
    it("persists sync state to disk", () => {
      const { saveSyncState, loadSyncState } = require("./dedupe");
      
      saveSyncState({
        sentSessions: {
          "claude-code": ["session-abc"],
        },
        lastSyncBySource: {},
        version: 1,
      });
      
      const state = loadSyncState();
      expect(state.sentSessions["claude-code"]).toContain("session-abc");
    });
  });
  
  describe("dedupeSessions", () => {
    it("identifies new sessions when none have been sent", () => {
      const { dedupeSessions } = require("./dedupe");
      
      const sessions = [
        createTestSession({ sourceSessionId: "session-1" }),
        createTestSession({ sourceSessionId: "session-2" }),
      ];
      
      const result = dedupeSessions(sessions);
      
      expect(result.newSessions.length).toBe(2);
      expect(result.duplicateSessions.length).toBe(0);
      expect(result.totalInput).toBe(2);
    });
    
    it("identifies duplicate sessions that have already been sent", () => {
      const { dedupeSessions, markSessionsSent } = require("./dedupe");
      
      // First, mark some sessions as sent
      const sentSessions = [
        createTestSession({ sourceSessionId: "session-1" }),
      ];
      markSessionsSent(sentSessions);
      
      // Now dedupe a mix of new and sent sessions
      const sessions = [
        createTestSession({ sourceSessionId: "session-1" }), // Already sent
        createTestSession({ sourceSessionId: "session-2" }), // New
      ];
      
      const result = dedupeSessions(sessions);
      
      expect(result.newSessions.length).toBe(1);
      expect(result.newSessions[0].sourceSessionId).toBe("session-2");
      expect(result.duplicateSessions.length).toBe(1);
      expect(result.duplicateSessions[0].sourceSessionId).toBe("session-1");
    });
    
    it("handles sessions from multiple sources independently", () => {
      const { dedupeSessions, markSessionsSent } = require("./dedupe");
      
      // Mark Claude Code sessions as sent
      const claudeSent = [
        createTestSession({ sourceApp: "claude-code", sourceSessionId: "claude-1" }),
      ];
      markSessionsSent(claudeSent);
      
      // Dedupe sessions from different sources
      const sessions = [
        createTestSession({ sourceApp: "claude-code", sourceSessionId: "claude-1" }), // Duplicate
        createTestSession({ sourceApp: "claude-code", sourceSessionId: "claude-2" }), // New
        createTestSession({ sourceApp: "codex", sourceSessionId: "codex-1" }), // New (different source)
      ];
      
      const result = dedupeSessions(sessions);
      
      expect(result.newSessions.length).toBe(2);
      expect(result.duplicateSessions.length).toBe(1);
    });
    
    it("returns all sessions as new when sync state is empty", () => {
      const { dedupeSessions, clearSyncState } = require("./dedupe");
      
      clearSyncState();
      
      const sessions = [
        createTestSession({ sourceSessionId: "session-1" }),
        createTestSession({ sourceSessionId: "session-2" }),
        createTestSession({ sourceSessionId: "session-3" }),
      ];
      
      const result = dedupeSessions(sessions);
      
      expect(result.newSessions.length).toBe(3);
      expect(result.duplicateSessions.length).toBe(0);
    });
  });
  
  describe("markSessionsSent", () => {
    it("marks sessions as sent in sync state", () => {
      const { markSessionsSent, loadSyncState } = require("./dedupe");
      
      const sessions = [
        createTestSession({ sourceSessionId: "session-1" }),
        createTestSession({ sourceSessionId: "session-2" }),
      ];
      
      markSessionsSent(sessions);
      
      const state = loadSyncState();
      expect(state.sentSessions["claude-code"]).toContain("session-1");
      expect(state.sentSessions["claude-code"]).toContain("session-2");
    });
    
    it("updates lastSyncBySource timestamp", () => {
      const { markSessionsSent, loadSyncState } = require("./dedupe");
      
      const before = Date.now();
      
      const sessions = [
        createTestSession({ sourceSessionId: "session-1" }),
      ];
      
      markSessionsSent(sessions);
      
      const state = loadSyncState();
      const after = Date.now();
      
      expect(state.lastSyncBySource["claude-code"]).toBeGreaterThanOrEqual(before);
      expect(state.lastSyncBySource["claude-code"]).toBeLessThanOrEqual(after);
    });
    
    it("does not duplicate session IDs", () => {
      const { markSessionsSent, loadSyncState } = require("./dedupe");
      
      // Mark same session twice
      const sessions = [
        createTestSession({ sourceSessionId: "session-1" }),
      ];
      
      markSessionsSent(sessions);
      markSessionsSent(sessions);
      
      const state = loadSyncState();
      const count = state.sentSessions["claude-code"].filter(
        (id: string) => id === "session-1"
      ).length;
      
      expect(count).toBe(1);
    });
  });
  
  describe("getSyncStats", () => {
    it("returns empty stats when no sessions synced", () => {
      const { getSyncStats, clearSyncState } = require("./dedupe");
      
      clearSyncState();
      
      const stats = getSyncStats();
      
      expect(stats.totalSessions).toBe(0);
      expect(stats.bySource).toEqual({});
    });
    
    it("returns correct stats after sessions are marked sent", () => {
      const { markSessionsSent, getSyncStats } = require("./dedupe");
      
      // Mark some sessions
      markSessionsSent([
        createTestSession({ sourceSessionId: "s1" }),
        createTestSession({ sourceSessionId: "s2" }),
      ]);
      
      markSessionsSent([
        createTestSession({ sourceApp: "codex", sourceSessionId: "c1" }),
      ]);
      
      const stats = getSyncStats();
      
      expect(stats.totalSessions).toBe(3);
      expect(stats.bySource["claude-code"]).toBe(2);
      expect(stats.bySource["codex"]).toBe(1);
    });
  });
  
  describe("isSessionSent", () => {
    it("returns false for unsent session", () => {
      const { isSessionSent, clearSyncState } = require("./dedupe");
      
      clearSyncState();
      
      expect(isSessionSent("claude-code", "session-1")).toBe(false);
    });
    
    it("returns true for sent session", () => {
      const { isSessionSent, markSessionsSent } = require("./dedupe");
      
      markSessionsSent([
        createTestSession({ sourceSessionId: "session-1" }),
      ]);
      
      expect(isSessionSent("claude-code", "session-1")).toBe(true);
    });
  });
  
  describe("clearSyncState", () => {
    it("removes sync state file", () => {
      const { saveSyncState, clearSyncState, loadSyncState } = require("./dedupe");
      
      // Create a state
      saveSyncState({
        sentSessions: { "claude-code": ["s1"] },
        lastSyncBySource: {},
        version: 1,
      });
      
      // Clear it
      clearSyncState();
      
      // Verify it's empty
      const state = loadSyncState();
      expect(state.sentSessions).toEqual({});
    });
  });
  
  describe("Architecture: discover -> parse -> normalize -> dedupe", () => {
    it("scanWithDedupe integrates dedupe stage into scan flow", async () => {
      const { scanWithDedupe } = require("./scan");
      const { markSessionsSent, clearSyncState } = require("./dedupe");
      const { getAdapter } = require("./registry");
      
      clearSyncState();
      
      // Mock adapter
      const adapter = getAdapter("claude-code");
      if (!adapter) {
        // Skip if adapter not available
        return;
      }
      
      // First scan should have all sessions as new
      const result1 = await scanWithDedupe(adapter, { limit: 1 });
      
      // Verify dedupe stage is present
      expect(result1.dedupe).toBeDefined();
      expect(result1.sessionsToSend).toBeDefined();
      
      // Mark as sent
      if (result1.sessionsToSend.length > 0) {
        markSessionsSent(result1.sessionsToSend);
        
        // Second scan should have sessions as duplicates
        const result2 = await scanWithDedupe(adapter, { limit: 1 });
        
        // The session should now be a duplicate
        expect(result2.dedupe.duplicateSessions.length).toBeGreaterThan(0);
      }
    });
  });
});
