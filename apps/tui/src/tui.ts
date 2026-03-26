/**
 * TokenUsage TUI - Terminal User Interface.
 * 
 * This is an optional interactive interface over the same core CLI logic.
 * It does NOT implement separate business logic.
 * 
 * The TUI can trigger real scan/send operations and reflect the actual
 * workflow state, making it an operational shell over the CLI core.
 */

import {
  Box,
  createCliRenderer,
  Text,
  TextAttributes,
} from "@opentui/core";
import {
  loadConfig,
  configExists,
  validateConfig,
  getAdapterDisplayNames,
  getSyncStats,
  getAdapter,
  scanWithDedupe,
  sendSessions,
  inspectLocalDb,
} from "./core";
import type { LocalDbInspection, ScanWithDedupeResult, SendResult } from "./core";

/**
 * TUI workflow states - reflects real operational state
 */
type WorkflowState = 
  | "idle"
  | "scanning"
  | "sending"
  | "success"
  | "error";

interface TuiState {
  config: {
    deploymentUrl: string;
    apiKeyPrefix: string;
    lastSyncAt?: number;
  } | null;
  syncStats: {
    totalSessions: number;
    bySource: Record<string, number>;
    lastSyncBySource: Record<string, Date | null>;
  };
  workflowState: WorkflowState;
  workflowMessage: string;
  lastScanResult: ScanWithDedupeResult | null;
  lastSendResult: SendResult | null;
  dbInspection: LocalDbInspection | null;
}

async function main(): Promise<void> {
  // Initialize state
  const state: TuiState = {
    config: null,
    syncStats: { totalSessions: 0, bySource: {}, lastSyncBySource: {} },
    workflowState: "idle",
    workflowMessage: "",
    lastScanResult: null,
    lastSendResult: null,
    dbInspection: null,
  };
  
  // Load config and sync stats
  if (configExists()) {
    const config = loadConfig();
    if (config) {
      const validation = validateConfig(config);
      if (validation.redacted) {
        state.config = validation.redacted;
      }
    }
  }
  state.syncStats = getSyncStats();
  state.dbInspection = inspectLocalDb();
  
  // Create renderer with initial content
  const renderer = await createCliRenderer({ exitOnCtrlC: true });
  
  // Create state display helpers that update the TUI surface
  const getStatusText = (): string => {
    if (!state.config) {
      return "Not configured";
    }
    let text = state.config.deploymentUrl + "\nAPI Key: " + state.config.apiKeyPrefix;
    if (state.config.lastSyncAt) {
      text += "\nLast sync: " + new Date(state.config.lastSyncAt).toISOString();
    }
    return text;
  };
  
  const getSyncText = (): string => {
    if (state.syncStats.totalSessions > 0) {
      let text = state.syncStats.totalSessions + " sessions synced";
      if (Object.keys(state.syncStats.bySource).length > 0) {
        text += "\n" + Object.entries(state.syncStats.bySource)
          .map(([source, count]) => `  ${source}: ${count}`)
          .join("\n");
      }
      return text;
    }
    return "No sessions synced yet";
  };
  
  const getScanSummary = (): string => {
    if (!state.lastScanResult) {
      return "No scan yet";
    }
    const { stats, sessionsToSend, dedupe } = state.lastScanResult;
    return `${stats.discovered} discovered, ${sessionsToSend.length} new, ${dedupe.duplicateSessions.length} already synced`;
  };
  
  const getSendSummary = (): string => {
    if (!state.lastSendResult) {
      return "No send yet";
    }
    const { success, dedupeStats, ingestionResponse } = state.lastSendResult;
    if (ingestionResponse) {
      return success
        ? `${ingestionResponse.processed} processed, ${ingestionResponse.skipped} skipped`
        : `${ingestionResponse.error || "Failed"}`;
    } else if (dedupeStats) {
      return `New: ${dedupeStats.newSessions}, Duplicates: ${dedupeStats.localDuplicates}`;
    }
    return "No send yet";
  };
  
  const getWorkflowText = (): string => {
    if (state.workflowState === "idle") {
      return "Ready";
    } else if (state.workflowState === "scanning") {
      return "Scanning...";
    } else if (state.workflowState === "sending") {
      return "Sending...";
    } else if (state.workflowState === "success") {
      return `Done: ${state.workflowMessage}`;
    } else {
      return `Error: ${state.workflowMessage}`;
    }
  };

  const getDbText = (): string => {
    if (!state.dbInspection) {
      return "Inspection unavailable";
    }

    const sections = state.dbInspection.tables.map((table) => {
      const header = `${table.name}: ${table.rowCount} rows`;
      const samples = table.sampleRows.length > 0
        ? table.sampleRows
            .slice(0, 2)
            .map((row) => `    ${JSON.stringify(row)}`)
            .join("\n")
        : "    (empty)";

      return `${header}\n${samples}`;
    });

    return [state.dbInspection.storagePath, ...sections].join("\n");
  };
  
  // Create the main UI container with refs to updatable elements
  // Using a type that works with both VNode proxies and underlying renderables
  // The content setter accepts string | StyledText, but getter returns StyledText
  type UpdatableText = { content: string | unknown; requestRender: () => void };
  const statusTextRef = { current: null as UpdatableText | null };
  const syncTextRef = { current: null as UpdatableText | null };
  const scanTextRef = { current: null as UpdatableText | null };
  const sendTextRef = { current: null as UpdatableText | null };
  const workflowTextRef = { current: null as UpdatableText | null };
  const dbTextRef = { current: null as UpdatableText | null };
  
  // Helper to update all dynamic text elements
  const updateDisplay = () => {
    if (statusTextRef.current) {
      statusTextRef.current.content = getStatusText();
      statusTextRef.current.requestRender();
    }
    if (syncTextRef.current) {
      syncTextRef.current.content = getSyncText();
      syncTextRef.current.requestRender();
    }
    if (scanTextRef.current) {
      scanTextRef.current.content = getScanSummary();
      scanTextRef.current.requestRender();
    }
    if (sendTextRef.current) {
      sendTextRef.current.content = getSendSummary();
      sendTextRef.current.requestRender();
    }
    if (workflowTextRef.current) {
      workflowTextRef.current.content = "Workflow: " + getWorkflowText();
      workflowTextRef.current.requestRender();
    }
    if (dbTextRef.current) {
      dbTextRef.current.content = getDbText();
      dbTextRef.current.requestRender();
    }
    renderer.requestRender();
  };
  
  const adapterNames = getAdapterDisplayNames();
  const adapterList = Object.entries(adapterNames)
    .map(([app, name]) => `${name} (${app})`)
    .join(", ");
  
  // Build the UI with refs to dynamic elements
  const statusTextEl = Text({ content: getStatusText(), attributes: TextAttributes.DIM });
  statusTextRef.current = statusTextEl;
  
  const syncTextEl = Text({ content: getSyncText(), attributes: TextAttributes.DIM });
  syncTextRef.current = syncTextEl;
  
  const scanTextEl = Text({ content: getScanSummary(), attributes: TextAttributes.DIM });
  scanTextRef.current = scanTextEl;
  
  const sendTextEl = Text({ content: getSendSummary(), attributes: TextAttributes.DIM });
  sendTextRef.current = sendTextEl;
  
  const workflowTextEl = Text({ content: "Workflow: " + getWorkflowText(), attributes: TextAttributes.BOLD });
  workflowTextRef.current = workflowTextEl;

  const dbTextEl = Text({ content: getDbText(), attributes: TextAttributes.DIM });
  dbTextRef.current = dbTextEl;
  
  renderer.root.add(
    Box(
      { flexDirection: "column", flexGrow: 1, padding: 1 },
      // Header
      Box(
        { alignItems: "center", justifyContent: "center", height: 3 },
        Text({ content: "TokenUsage CLI", attributes: TextAttributes.BOLD }),
      ),
      // Status section
      Box(
        { flexDirection: "column", padding: 1 },
        Text({ content: "Configuration:", attributes: TextAttributes.UNDERLINE }),
        statusTextEl,
      ),
      // Sync state section
      Box(
        { flexDirection: "column", padding: 1 },
        Text({ content: "Sync State:", attributes: TextAttributes.UNDERLINE }),
        syncTextEl,
      ),
      // Last scan result
      Box(
        { flexDirection: "column", padding: 1 },
        Text({ content: "Last Scan:", attributes: TextAttributes.UNDERLINE }),
        scanTextEl,
      ),
      // Last send result
      Box(
        { flexDirection: "column", padding: 1 },
        Text({ content: "Last Send:", attributes: TextAttributes.UNDERLINE }),
        sendTextEl,
      ),
      // Adapters
      Box(
        { flexDirection: "column", padding: 1 },
        Text({ content: "Available Sources:", attributes: TextAttributes.UNDERLINE }),
        Text({ content: adapterList, attributes: TextAttributes.DIM }),
      ),
      Box(
        { flexDirection: "column", padding: 1 },
        Text({ content: "Local DB:", attributes: TextAttributes.UNDERLINE }),
        dbTextEl,
      ),
      // Instructions
      Box(
        { flexDirection: "column", padding: 1, flexGrow: 1 },
        Text({ content: "", attributes: TextAttributes.DIM }),
        Text({ content: "Commands:", attributes: TextAttributes.BOLD }),
        Text({ content: "  S - Scan for Claude Code sessions", attributes: TextAttributes.DIM }),
        Text({ content: "  Enter - Send new sessions to backend", attributes: TextAttributes.DIM }),
        Text({ content: "  I - Inspect local DB again", attributes: TextAttributes.DIM }),
        Text({ content: "  R - Refresh status", attributes: TextAttributes.DIM }),
        Text({ content: "  Q - Quit", attributes: TextAttributes.DIM }),
        Text({ content: "", attributes: TextAttributes.DIM }),
        Text({ content: "Use CLI for full options: tokenusage --help", attributes: TextAttributes.DIM }),
      ),
      // Workflow status
      Box(
        { padding: 1 },
        workflowTextEl,
      ),
    )
  );
  
  // Helper to show workflow status - updates TUI instead of just stdout
  const updateWorkflowStatus = (message: string, isError: boolean = false) => {
    // Update the TUI surface
    if (workflowTextRef.current) {
      const prefix = isError ? "Error: " : "";
      workflowTextRef.current.content = "Workflow: " + prefix + message;
      workflowTextRef.current.requestRender();
    }
    // Also print to console for debugging/visibility
    process.stdout.write(`\r\x1b[K${message}\n`);
    renderer.requestRender();
  };
  
  // Scan operation
  const doScan = async () => {
    if (state.workflowState === "scanning" || state.workflowState === "sending") {
      return; // Don't interrupt in-progress operations
    }
    
    state.workflowState = "scanning";
    updateWorkflowStatus("Scanning for Claude Code sessions...");
    
    try {
      const adapter = getAdapter("claude-code");
      if (!adapter) {
        state.workflowState = "error";
        state.workflowMessage = "Claude Code adapter not available";
        updateWorkflowStatus(state.workflowMessage, true);
        return;
      }
      
      const result = await scanWithDedupe(adapter, {});
      state.lastScanResult = result;
      state.syncStats = getSyncStats();
      state.dbInspection = inspectLocalDb();
      
      const { sessionsToSend, dedupe } = result;
      if (sessionsToSend.length > 0) {
        state.workflowState = "success";
        state.workflowMessage = `Found ${sessionsToSend.length} new sessions`;
      } else if (dedupe.duplicateSessions.length > 0) {
        state.workflowState = "success";
        state.workflowMessage = `All ${dedupe.duplicateSessions.length} sessions already synced`;
      } else {
        state.workflowState = "success";
        state.workflowMessage = "No sessions found";
      }
      // Update the full display including scan results
      updateDisplay();
    } catch (error) {
      state.workflowState = "error";
      state.workflowMessage = error instanceof Error ? error.message : "Scan failed";
      updateWorkflowStatus(state.workflowMessage, true);
    }
  };
  
  // Send operation
  const doSend = async () => {
    if (state.workflowState === "scanning" || state.workflowState === "sending") {
      return; // Don't interrupt in-progress operations
    }
    
    if (!state.config) {
      state.workflowState = "error";
      state.workflowMessage = "Not configured. Run: tokenusage config <url> <key>";
      updateWorkflowStatus(state.workflowMessage, true);
      return;
    }
    
    state.workflowState = "sending";
    updateWorkflowStatus("Sending sessions to backend...");
    
    try {
      const result = await sendSessions({ sourceApp: "claude-code" });
      state.lastSendResult = result;
      state.syncStats = getSyncStats();
      state.dbInspection = inspectLocalDb();
      
      // Reload config to get updated lastSyncAt
      if (result.success) {
        const config = loadConfig();
        if (config) {
          const validation = validateConfig(config);
          if (validation.redacted) {
            state.config = validation.redacted;
          }
        }
      }
      
      if (result.success) {
        const { processed, skipped } = result.ingestionResponse || { processed: 0, skipped: 0 };
        state.workflowState = "success";
        state.workflowMessage = `Sent: ${processed} new, ${skipped} duplicates`;
      } else {
        state.workflowState = "error";
        state.workflowMessage = result.message.split("\n")[0] || "Send failed";
      }
      // Update the full display including send results
      updateDisplay();
    } catch (error) {
      state.workflowState = "error";
      state.workflowMessage = error instanceof Error ? error.message : "Send failed";
      updateWorkflowStatus(state.workflowMessage, true);
    }
  };
  
  // Refresh status
  const doRefresh = () => {
    if (configExists()) {
      const config = loadConfig();
      if (config) {
        const validation = validateConfig(config);
        if (validation.redacted) {
          state.config = validation.redacted;
        }
      }
    }
    state.syncStats = getSyncStats();
    state.dbInspection = inspectLocalDb();
    state.workflowState = "idle";
    // Update the full display
    updateDisplay();
  };

  const doInspect = () => {
    state.dbInspection = inspectLocalDb();
    state.workflowState = "success";
    state.workflowMessage = "Local DB inspection refreshed";
    updateDisplay();
  };
  
  // Key event handler
  const handleKey = async (key: string) => {
    switch (key.toLowerCase()) {
      case "s":
        await doScan();
        break;
      case "enter":
      case "\n":
      case "\r":
        await doSend();
        break;
      case "r":
        doRefresh();
        break;
      case "i":
        doInspect();
        break;
      case "q":
      case "escape":
      case "\u001b":
        process.exit(0);
    }
  };
  
  // Register key event listener
  // Handle raw stdin for key events
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    
    process.stdin.on("data", async (key: string) => {
      // Handle Ctrl+C
      if (key === "\u0003") {
        process.exit(0);
      }
      await handleKey(key);
    });
  }
}

main().catch((error) => {
  console.error("TUI error:", error);
  process.exit(1);
});
