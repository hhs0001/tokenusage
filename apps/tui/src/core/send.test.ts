/**
 * Tests for the send operation.
 */

import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

// Test config directory
const testConfigDir = path.join(os.tmpdir(), "tokenusage-send-test-" + Date.now());

// Helper to set test config path
function setTestConfigPath(): void {
  process.env.HOME = testConfigDir;
  process.env.USERPROFILE = testConfigDir;
}

// Sample normalized session for testing
function createTestSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
  };
}

// Create a mock scan result with dedupe
function createMockScanResult(sessions: Record<string, unknown>[], duplicates: Record<string, unknown>[] = []) {
  return {
    discovery: {
      sourceApp: "claude-code",
      sessions: [],
      errors: [],
      scannedPath: "/test/path",
    },
    parsed: [],
    normalized: sessions,
    dedupe: {
      newSessions: sessions,
      duplicateSessions: duplicates,
      totalInput: sessions.length + duplicates.length,
      syncState: { sentSessions: {}, lastSyncBySource: {}, version: 1 },
    },
    sessionsToSend: sessions,
    stats: {
      discovered: sessions.length + duplicates.length,
      parsed: sessions.length + duplicates.length,
      normalized: sessions.length + duplicates.length,
      errors: 0,
      new: sessions.length,
      duplicates: duplicates.length,
    },
  };
}

describe("Send Module", () => {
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
  
  describe("sendSessions", () => {
    it("fails when not configured", async () => {
      const { sendSessions } = require("./send");
      
      const result = await sendSessions();
      
      expect(result.success).toBe(false);
      expect(result.message).toContain("Not configured");
    });
    
    it("fails when configuration is invalid", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      // Save invalid config
      saveConfig({
        deploymentUrl: "not-a-url",
        apiKey: "invalid-key",
      });
      
      const result = await sendSessions();
      
      expect(result.success).toBe(false);
      expect(result.message).toContain("invalid");
    });
    
    it("sends sessions successfully", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      // Save valid config
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      // Mock the transport layer
      const transport = require("./transport");
      const mockResponse = {
        success: true,
        processed: 1,
        skipped: 0,
        failed: 0,
        runId: "test-run-123",
        results: [
          { sourceSessionId: "test-session-123", status: "processed" },
        ],
      };
      
      spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: true,
        data: mockResponse,
      });
      
      // Mock the adapter registry
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      // Mock the scan to return a session with dedupe
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(createMockScanResult([createTestSession()]));
      
      const result = await sendSessions();
      
      expect(result.success).toBe(true);
      expect(result.message).toContain("Processed: 1");
    });
    
    it("reports skipped (duplicate) sessions", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      const transport = require("./transport");
      const mockResponse = {
        success: true,
        processed: 0,
        skipped: 1,
        failed: 0,
        runId: "test-run-123",
        results: [
          { sourceSessionId: "test-session-123", status: "skipped", reason: "Duplicate" },
        ],
      };
      
      spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: true,
        data: mockResponse,
      });
      
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(createMockScanResult([createTestSession()]));
      
      const result = await sendSessions();
      
      expect(result.success).toBe(true);
      expect(result.message).toContain("Skipped (duplicates): 1");
    });
    
    it("handles auth failure with actionable message", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      const transport = require("./transport");
      spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: false,
        error: "Authentication failed: Invalid API key",
      });
      
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(createMockScanResult([createTestSession()]));
      
      const result = await sendSessions();
      
      expect(result.success).toBe(false);
      expect(result.message).toContain("API key");
      expect(result.message).toContain("invalid or revoked");
    });
    
    it("handles revoked key with actionable message", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      const transport = require("./transport");
      spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: false,
        error: "Authentication failed: API key is revoked",
      });
      
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(createMockScanResult([createTestSession()]));
      
      const result = await sendSessions();
      
      expect(result.success).toBe(false);
      expect(result.message).toContain("revoked");
      expect(result.message).toContain("new key");
    });
    
    it("handles validation failure from backend", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      const transport = require("./transport");
      spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: false,
        error: "Validation error at 'sourceSessionId': sourceSessionId cannot be empty",
      });
      
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(createMockScanResult([createTestSession()]));
      
      const result = await sendSessions();
      
      expect(result.success).toBe(false);
      expect(result.message).toContain("Validation error");
    });
    
    it("skips incomplete token data without aborting send", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      const transport = require("./transport");
      const sendSpy = spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: true,
        data: {
          success: true,
          processed: 1,
          skipped: 0,
          failed: 0,
          runId: "test-run-123",
          results: [{ sourceSessionId: "test-session-123", status: "processed" }],
        },
      });
      
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      // Session without token data
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(
        createMockScanResult([createTestSession({ inputTokens: undefined, outputTokens: undefined, totalTokens: undefined })])
      );
      
      const initialCallCount = sendSpy.mock.calls.length;
      const result = await sendSessions();
      
      expect(result.success).toBe(true);
      expect(result.softFailure).toBe(true);
      expect(result.message).toContain("No complete claude-code sessions are ready to send");
      expect(result.message).toContain("Skipped incomplete sessions: 1");
      expect(result.warnings.length).toBeGreaterThan(0);
      expect(result.warnings[0]).toContain("incomplete token data");
      expect(sendSpy.mock.calls.length).toBe(initialCallCount);
    });
    
    it("respects --force flag for incomplete token data", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      const transport = require("./transport");
      spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: true,
        data: {
          success: true,
          processed: 1,
          skipped: 0,
          failed: 0,
          runId: "test-run-123",
          results: [{ sourceSessionId: "test-session-123", status: "processed" }],
        },
      });
      
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      // Session without token data
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(
        createMockScanResult([createTestSession({ inputTokens: undefined, outputTokens: undefined, totalTokens: undefined })])
      );
      
      const result = await sendSessions({ force: true });
      
      // No warning when force is set
      expect(result.warnings.length).toBe(0);
    });

    it("sends only complete Codex sessions and warns about skipped incomplete ones", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");

      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });

      const transport = require("./transport");
      const sendSpy = spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: true,
        data: {
          success: true,
          processed: 1,
          skipped: 0,
          failed: 0,
          runId: "test-run-123",
          results: [{ sourceSessionId: "complete-codex-session", status: "processed" }],
        },
      });

      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "codex",
        displayName: "Codex",
        discover: async () => ({ sourceApp: "codex", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession({ sourceApp: "codex" }) }),
      });

      const completeSession = createTestSession({
        sourceApp: "codex",
        sourceSessionId: "complete-codex-session",
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
      });
      const incompleteSession = createTestSession({
        sourceApp: "codex",
        sourceSessionId: "incomplete-codex-session",
        inputTokens: undefined,
        outputTokens: undefined,
        totalTokens: undefined,
      });

      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(
        createMockScanResult([completeSession, incompleteSession])
      );

      const result = await sendSessions({ sourceApp: "codex" });

      expect(result.success).toBe(true);
      expect(result.warnings[0]).toContain("will be skipped");
      expect(result.message).toContain("Processed: 1");
      expect(result.message).toContain("Skipped incomplete sessions: 1");
      const lastCall = sendSpy.mock.calls.at(-1) as [unknown, Array<Record<string, unknown>>] | undefined;
      expect(lastCall?.[1]).toHaveLength(1);
      expect(lastCall?.[1]?.[0]?.sourceSessionId).toBe("complete-codex-session");
    });

    it("skips incomplete Factory Droid sessions without aborting the full batch", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");

      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });

      const transport = require("./transport");
      const sendSpy = spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: true,
        data: {
          success: true,
          processed: 1,
          skipped: 0,
          failed: 0,
          runId: "test-run-123",
          results: [{ sourceSessionId: "complete-session", status: "processed" }],
        },
      });

      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "factory-droid",
        displayName: "Factory Droid",
        discover: async () => ({ sourceApp: "factory-droid", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession({ sourceApp: "factory-droid" }) }),
      });

      const completeSession = createTestSession({
        sourceApp: "factory-droid",
        sourceSessionId: "complete-session",
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
      });
      const incompleteSession = createTestSession({
        sourceApp: "factory-droid",
        sourceSessionId: "incomplete-session",
        inputTokens: undefined,
        outputTokens: undefined,
        totalTokens: undefined,
      });

      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(
        createMockScanResult([completeSession, incompleteSession])
      );

      const result = await sendSessions({ sourceApp: "factory-droid" });

      expect(result.success).toBe(true);
      expect(result.warnings.length).toBeGreaterThan(0);
      expect(result.warnings[0]).toContain("will be skipped");
      expect(result.message).toContain("Processed: 1");
      expect(sendSpy).toHaveBeenCalled();
      const lastCall = sendSpy.mock.calls.at(-1) as [unknown, Array<Record<string, unknown>>] | undefined;
      expect(lastCall?.[1]).toHaveLength(1);
      expect(lastCall?.[1]?.[0]?.sourceSessionId).toBe("complete-session");
    });

    it("surfaces actionable guidance when Convex HTTP route returns 404", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");

      saveConfig({
        deploymentUrl: "https://test-deployment.convex.site",
        apiKey: "tu_live_" + "a".repeat(64),
      });

      const transport = require("./transport");
      spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: false,
        error:
          "HTTP 404: Not Found\n\n" +
          "The Convex HTTP action was not found at https://test-deployment.convex.site/ingest.\n" +
          "Please verify:\n" +
          "1. The CLI is configured with the .convex.site URL\n" +
          "2. packages/backend/convex/http.ts was deployed successfully\n" +
          "3. convex dev is running without errors, or the deployment was pushed\n" +
          "4. The /ingest route exists in the Convex dashboard Functions view",
      });

      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });

      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(createMockScanResult([createTestSession()]));

      const result = await sendSessions({ force: true });

      expect(result.success).toBe(false);
      expect(result.message).toContain("HTTP 404");
      expect(result.message).toContain("convex/http.ts");
      expect(result.message).toContain("/ingest");
    });
    
    it("dry-run shows what would be sent", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(createMockScanResult([createTestSession()]));
      
      const result = await sendSessions({ dryRun: true });
      
      expect(result.success).toBe(true);
      expect(result.message).toContain("Dry run");
      expect(result.message).toContain("would send");
    });
    
    it("respects limit option", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      const transport = require("./transport");
      spyOn(transport, "sendIngestionRequest").mockResolvedValue({
        success: true,
        data: {
          success: true,
          processed: 2,
          skipped: 0,
          failed: 0,
          runId: "test-run-123",
          results: [],
        },
      });
      
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockImplementation(async (_adapter: unknown, options: { limit?: number }) => {
        const limit = options.limit ?? 100;
        const sessions = [
          createTestSession({ sourceSessionId: "session-1" }),
          createTestSession({ sourceSessionId: "session-2" }),
          createTestSession({ sourceSessionId: "session-3" }),
        ].slice(0, limit);
        return createMockScanResult(sessions);
      });
      
      const result = await sendSessions({ limit: 2 });
      
      expect(result.success).toBe(true);
    });
    
    it("reports when all sessions are already synced locally", async () => {
      const { saveConfig } = require("./config");
      const { sendSessions } = require("./send");
      
      saveConfig({
        deploymentUrl: "https://test.convex.cloud",
        apiKey: "tu_live_" + "a".repeat(64),
      });
      
      const registry = require("./registry");
      spyOn(registry, "getAdapter").mockReturnValue({
        sourceApp: "claude-code",
        displayName: "Claude Code",
        discover: async () => ({ sourceApp: "claude-code", sessions: [], errors: [], scannedPath: "/test" }),
        parse: async () => ({ success: true, session: {}, sourceSessionId: "test", sourcePath: "/test" }),
        normalize: () => ({ success: true, payload: createTestSession() }),
      });
      
      // All sessions are duplicates
      const scan = require("./scan");
      spyOn(scan, "scanWithDedupe").mockResolvedValue(
        createMockScanResult([], [createTestSession()])
      );
      
      const result = await sendSessions();
      
      expect(result.success).toBe(true);
      expect(result.message).toContain("No new sessions");
      expect(result.message).toContain("Already synced locally");
    });
  });
  
  describe("checkSendReadiness", () => {
    it("reports not configured", async () => {
      const { checkSendReadiness } = require("./send");
      
      const result = await checkSendReadiness();
      
      expect(result.ready).toBe(false);
      expect(result.issues[0]).toContain("Not configured");
    });
    
    it("reports invalid config", async () => {
      const { saveConfig } = require("./config");
      const { checkSendReadiness } = require("./send");
      
      saveConfig({
        deploymentUrl: "not-a-url",
        apiKey: "invalid",
      });
      
      const result = await checkSendReadiness();
      
      expect(result.ready).toBe(false);
    });
  });
});

describe("Transport Module", () => {
  describe("formatIngestionResponse", () => {
    it("formats successful response", () => {
      const { formatIngestionResponse } = require("./transport");
      
      const formatted = formatIngestionResponse({
        success: true,
        processed: 5,
        skipped: 2,
        failed: 0,
        runId: "run-123",
        results: [
          { sourceSessionId: "session-1", status: "processed" },
          { sourceSessionId: "session-2", status: "skipped", reason: "Duplicate" },
        ],
      });
      
      expect(formatted).toContain("Ingestion successful");
      expect(formatted).toContain("Processed: 5");
      expect(formatted).toContain("Skipped (duplicates): 2");
    });
    
    it("formats failed response", () => {
      const { formatIngestionResponse } = require("./transport");
      
      const formatted = formatIngestionResponse({
        success: false,
        processed: 0,
        skipped: 0,
        failed: 3,
        runId: "",
        results: [],
        error: "Authentication failed",
      });
      
      expect(formatted).toContain("Ingestion failed");
      expect(formatted).toContain("Authentication failed");
    });
  });
});
