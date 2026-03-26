/**
 * CLI command implementations.
 * 
 * Provides the core command logic for:
 * - config: Set deployment URL and API key
 * - status: Show current configuration and sync state
 * - scan: Discover and parse sessions
 * - send: Send sessions to backend
 * - smoke: Non-interactive validation/smoke test mode
 */

import {
  loadConfig,
  saveConfig,
  configExists,
  validateConfig,
  redactApiKey,
  updateLastSync,
  getRegisteredSourceApps,
  inspectLocalDb,
} from "../core";
import { scanClaudeCode, scanWithDedupe, scanAllSources, getAdapterDisplayNames, sendSessions, getSyncStats, getAdapter } from "../core";
import { getAvailableModels, fetchPricing, findModelPricing, type ModelCost } from "../core";
import { createClaudeCodeArtifactAdapter } from "../adapters/claudeCode";
import type { ScanResult, ScanWithDedupeResult, ConfigValidationResult, SendResult } from "../core";

type ClaudeCodeMode = "sessions" | "artifacts";

function resolveClaudeCodeMode(mode?: string): ClaudeCodeMode | null {
  if (!mode || mode === "sessions") {
    return "sessions";
  }
  if (mode === "artifacts") {
    return "artifacts";
  }
  return null;
}

function getClaudeAdapterForMode(mode: ClaudeCodeMode) {
  return mode === "artifacts"
    ? createClaudeCodeArtifactAdapter()
    : getAdapter("claude-code");
}

function getAdapterForSource(
  sourceApp: string | undefined,
  mode?: ClaudeCodeMode | null
) {
  if (sourceApp === "claude-code" || !sourceApp) {
    return mode ? getClaudeAdapterForMode(mode) : null;
  }

  return getAdapter(sourceApp as Parameters<typeof getAdapter>[0]);
}

function getAvailableSourceApps(): string[] {
  return getRegisteredSourceApps();
}

function formatSingleScanMessage(result: ScanWithDedupeResult, options: { debug?: boolean } = {}): string {
  const { discovery, stats, dedupe, sessionsToSend, costEnrichment } = result;

  if (discovery.errors.length > 0 && discovery.sessions.length === 0) {
    return (
      `Scan failed:\n` +
      discovery.errors.map((e) => `  ${e.path}: ${e.message}`).join("\n")
    );
  }

  let message =
    `Scan results:\n` +
    `  Discovered: ${stats.discovered} sessions\n` +
    `  Parsed: ${stats.parsed} sessions\n` +
    `  Normalized: ${stats.normalized} sessions\n` +
    `  Skipped (broken): ${stats.skipped ?? 0} sessions\n` +
    `  New (not synced): ${sessionsToSend.length} sessions\n` +
    `  Already synced: ${dedupe.duplicateSessions.length} sessions\n` +
    `  Errors: ${stats.errors}\n`;

  // Cost enrichment summary
  if (costEnrichment) {
    message +=
      `\nCost enrichment:\n` +
      `  Enriched: ${costEnrichment.enriched} sessions\n` +
      `  Already had cost: ${costEnrichment.skipped} sessions\n` +
      `  Model not found: ${costEnrichment.notFound} sessions\n`;
    if (costEnrichment.missingModels.length > 0 && costEnrichment.missingModels.length <= 10) {
      message += `  Missing models: ${costEnrichment.missingModels.join(", ")}\n`;
    }
  }

  if (sessionsToSend.length > 0 && sessionsToSend.length <= 10) {
    message += "\nNew sessions:\n";
    for (const session of sessionsToSend) {
      const tokens = [
        session.inputTokens && `in: ${session.inputTokens}`,
        session.outputTokens && `out: ${session.outputTokens}`,
        session.totalTokens && `total: ${session.totalTokens}`,
      ]
        .filter(Boolean)
        .join(", ");

      const cost = session.estimatedCostUsd != null
        ? ` ($${session.estimatedCostUsd.toFixed(4)})`
        : "";

      message += `  - ${session.sourceSessionId.substring(0, 16)}... ${tokens || "(no tokens)"}${cost}\n`;
    }
  }

  if (dedupe.duplicateSessions.length > 0) {
    message += `\nAlready synced (${dedupe.duplicateSessions.length}):\n`;
    message += `  Use --include-synced to show them\n`;
  }

  if (discovery.errors.length > 0) {
    message += "\nWarnings:\n";
    for (const error of discovery.errors) {
      if (error.recoverable) {
        message += `  - ${error.message}\n`;
      }
    }
  }

  if (options.debug) {
    const parseFailures = result.parsed.filter((item) => !item.success);
    const normalizedPaths = new Set(result.normalized.map((item) => item.sourcePath).filter(Boolean));
    const normalizeFailures = result.parsed.filter(
      (item) => item.success && item.sourcePath && !normalizedPaths.has(item.sourcePath)
    );

    if (parseFailures.length > 0) {
      message += "\nParse failures:\n";
      for (const failure of parseFailures.slice(0, 20)) {
        message += `  - ${failure.sourceSessionId}\n`;
        message += `    ${failure.error ?? "Unknown parse error"}\n`;
        message += `    ${failure.sourcePath}\n`;
      }
    }

    if (normalizeFailures.length > 0) {
      message += "\nNormalization failures:\n";
      for (const failure of normalizeFailures.slice(0, 20)) {
        message += `  - ${failure.sourceSessionId}\n`;
        message += `    Could not normalize parsed session\n`;
        message += `    ${failure.sourcePath}\n`;
      }
    }
  }

  return message.trimEnd();
}

/**
 * Configure the CLI with deployment URL and API key.
 */
export async function configCommand(
  deploymentUrl?: string,
  apiKey?: string,
  options: { interactive?: boolean } = {}
): Promise<{ success: boolean; message: string }> {
  // If both values provided, save directly
  if (deploymentUrl && apiKey) {
    const validation = validateConfig({ deploymentUrl, apiKey });
    
    if (!validation.valid) {
      return {
        success: false,
        message: `Invalid configuration:\n${validation.errors.join("\n")}`,
      };
    }
    
    saveConfig({ deploymentUrl, apiKey });
    
    return {
      success: true,
      message: `Configuration saved.\n  Deployment: ${deploymentUrl}\n  API Key: ${redactApiKey(apiKey)}`,
    };
  }
  
  // Check current config
  const existing = loadConfig();
  
  if (!existing) {
    return {
      success: false,
      message:
        "No configuration found. Please provide deployment URL and API key:\n" +
        "  tokenusage config <deployment-url> <api-key>\n\n" +
        "Get these values from the dashboard.",
    };
  }
  
  // Show current config (redacted)
  const validation = validateConfig(existing);
  
  if (validation.redacted) {
    return {
      success: true,
      message:
        `Current configuration:\n` +
        `  Deployment: ${validation.redacted.deploymentUrl}\n` +
        `  API Key: ${validation.redacted.apiKeyPrefix}` +
        (validation.redacted.lastSyncAt
          ? `\n  Last sync: ${new Date(validation.redacted.lastSyncAt).toISOString()}`
          : ""),
    };
  }
  
  return {
    success: false,
    message: "Configuration exists but is invalid. Please reconfigure.",
  };
}

/**
 * Show current configuration status and sync state.
 */
export async function statusCommand(): Promise<{
  success: boolean;
  message: string;
  config?: ConfigValidationResult["redacted"];
}> {
  if (!configExists()) {
    return {
      success: false,
      message: "Not configured. Run: tokenusage config <deployment-url> <api-key>",
    };
  }
  
  const config = loadConfig();
  
  if (!config) {
    return {
      success: false,
      message: "Configuration exists but could not be loaded. It may be corrupted.",
    };
  }
  
  const validation = validateConfig(config);
  
  if (!validation.valid) {
    return {
      success: false,
      message: `Configuration is invalid:\n${validation.errors.join("\n")}`,
    };
  }
  
  const adapters = getAdapterDisplayNames();
  const adapterList = Object.entries(adapters)
    .map(([app, name]) => `  - ${name} (${app})`)
    .join("\n");
  
  // Get sync stats
  const syncStats = getSyncStats();
  const syncInfo = syncStats.totalSessions > 0
    ? `\n\nSync state:\n` +
      `  Total synced: ${syncStats.totalSessions}\n` +
      Object.entries(syncStats.bySource)
        .map(([source, count]) => `  - ${source}: ${count}`)
        .join("\n")
    : "";
  
  return {
    success: true,
    message:
      `Configuration:\n` +
      `  Deployment: ${validation.redacted!.deploymentUrl}\n` +
      `  API Key: ${validation.redacted!.apiKeyPrefix}` +
      (validation.redacted!.lastSyncAt
        ? `\n  Last sync: ${new Date(validation.redacted!.lastSyncAt).toISOString()}`
        : "") +
      `\n\nAvailable adapters:\n${adapterList}` +
      syncInfo,
    config: validation.redacted,
  };
}

export async function dbCommand(
  options: {
    table?: string;
    limit?: number;
    json?: boolean;
  } = {}
): Promise<{
  success: boolean;
  message: string;
}> {
  try {
    const inspection = inspectLocalDb({
      table: options.table,
      sampleLimit: options.limit,
    });

    if (options.json) {
      return {
        success: true,
        message: JSON.stringify(inspection, null, 2),
      };
    }

    const sections = inspection.tables.map((table) => {
      const header = `${table.name}: ${table.rowCount} rows`;
      const columns = table.columns.length > 0
        ? `  Columns: ${table.columns.join(", ")}`
        : "  Columns: (none)";
      const sampleRows = table.sampleRows.length > 0
        ? table.sampleRows
            .map((row, index) => `  [${index + 1}] ${JSON.stringify(row)}`)
            .join("\n")
        : "  Sample rows: (empty)";

      return `${header}\n${columns}\n${sampleRows}`;
    });

    return {
      success: true,
      message: `Local DB: ${inspection.storagePath}\n\n${sections.join("\n\n")}`,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to inspect local DB",
    };
  }
}

/**
 * Scan for sessions from a source.
 */
export async function scanCommand(
  sourceApp?: string,
  options: {
    path?: string;
    limit?: number;
    json?: boolean;
    includeSynced?: boolean;
    mode?: ClaudeCodeMode;
    debug?: boolean;
  } = {}
): Promise<{
  success: boolean;
  message: string;
  result?: ScanResult | ScanWithDedupeResult;
}> {
  // Check configuration
  const config = loadConfig();
  
  if (!config) {
    return {
      success: false,
      message: "Not configured. Run: tokenusage config <deployment-url> <api-key>",
    };
  }
  
  const validation = validateConfig(config);
  
  if (!validation.valid) {
    return {
      success: false,
      message: `Configuration is invalid:\n${validation.errors.join("\n")}`,
    };
  }

  if (!sourceApp) {
    const aggregatedResults: Record<string, ScanWithDedupeResult | undefined> = {};
    const sections: string[] = [];
    let anySuccess = false;

    for (const registeredSource of getAvailableSourceApps()) {
      const subResult = await scanCommand(registeredSource, options);
      aggregatedResults[registeredSource] = subResult.result as ScanWithDedupeResult | undefined;
      sections.push(`[${registeredSource}]\n${subResult.message}`);
      anySuccess = anySuccess || subResult.success;
    }

    if (options.json) {
      return {
        success: anySuccess,
        message: JSON.stringify(aggregatedResults, null, 2),
      };
    }

    return {
      success: anySuccess,
      message: sections.join("\n\n"),
    };
  }
  
  // Run scan with dedupe for better feedback
  let result: ScanWithDedupeResult;
  const mode = resolveClaudeCodeMode(options.mode);
  
  if (sourceApp === "claude-code" || !sourceApp) {
    if (!mode) {
      return {
        success: false,
        message: `Unknown Claude Code mode: ${options.mode}. Available: sessions, artifacts`,
      };
    }

    const adapter = getClaudeAdapterForMode(mode);
    if (!adapter) {
      return {
        success: false,
        message: "Claude Code adapter not available",
      };
    }
    
    result = await scanWithDedupe(adapter, {
      path: options.path,
      limit: options.limit,
      includeSynced: options.includeSynced,
    });
  } else {
    const adapter = getAdapterForSource(sourceApp, mode);
    if (!adapter) {
      return {
        success: false,
        message: `Unknown source: ${sourceApp}. Available: ${getAvailableSourceApps().join(", ")}`,
      };
    }

    result = await scanWithDedupe(adapter, {
      path: options.path,
      limit: options.limit,
      includeSynced: options.includeSynced,
    });
  }
  
  // Format output
  if (options.json) {
    return {
      success: true,
      message: JSON.stringify(result, null, 2),
      result,
    };
  }
  
  return {
    success: result.sessionsToSend.length > 0,
    message: formatSingleScanMessage(result, { debug: options.debug }),
    result,
  };
}

/**
 * Clear the configuration.
 */
export async function clearConfigCommand(): Promise<{
  success: boolean;
  message: string;
}> {
  const { clearConfig, clearSyncState, clearScanCache } = await import("../core");

  if (!configExists()) {
    return {
      success: true,
      message: "No configuration to clear.",
    };
  }

  clearConfig();
  clearSyncState();
  clearScanCache();

  return {
    success: true,
    message: "Configuration, sync state, and scan cache cleared.",
  };
}

/**
 * Clear session cache (sync state and scan cache) while keeping configuration.
 */
export async function clearCacheCommand(): Promise<{
  success: boolean;
  message: string;
}> {
  const { clearSyncState, clearScanCache } = await import("../core");

  clearSyncState();
  clearScanCache();

  return {
    success: true,
    message: "Session cache cleared (sync state and scan cache). Configuration preserved.",
  };
}

/**
 * Send sessions to the backend.
 */
export async function sendCommand(
  sourceApp?: string,
  options: {
    path?: string;
    limit?: number;
    force?: boolean;
    dryRun?: boolean;
    includeSynced?: boolean;
    mode?: ClaudeCodeMode;
    debug?: boolean;
  } = {}
): Promise<{
  success: boolean;
  message: string;
  result?: SendResult;
}> {
  if (!sourceApp) {
    const sections: string[] = [];
    let overallSuccess = false;
    let hasFatalFailure = false;

    for (const registeredSource of getAvailableSourceApps()) {
      const subResult = await sendCommand(registeredSource, options);
      let section = `[${registeredSource}]\n${subResult.message}`;
      if (subResult.result?.warnings?.length) {
        section += `\nWarnings:\n${subResult.result.warnings.map((warning) => `  ${warning}`).join("\n")}`;
      }
      sections.push(section);
      overallSuccess = overallSuccess || subResult.success;
      hasFatalFailure = hasFatalFailure || (!subResult.success && !subResult.result?.softFailure);
    }

    return {
      success: overallSuccess && !hasFatalFailure,
      message: sections.join("\n\n"),
    };
  }

  const result = await sendSessions({
    sourceApp,
    path: options.path,
    limit: options.limit,
    force: options.force,
    dryRun: options.dryRun,
    includeSynced: options.includeSynced,
    mode: options.mode,
    debug: options.debug,
  });
  
  return {
    success: result.success,
    message: result.message,
    result,
  };
}

/**
 * Smoke test / validation mode for TUI workflow.
 * 
 * This runs the TUI workflow non-interactively to verify:
 * - Config loading and validation
 * - Scan workflow (discover -> parse -> normalize -> dedupe)
 * - Send workflow (or dry-run to avoid actual sends)
 * - Proper state transitions
 * 
 * Output is JSON for programmatic verification.
 */
export interface SmokeTestResult {
  success: boolean;
  workflow: {
    states: string[];
    finalState: string;
  };
  config: {
    exists: boolean;
    valid: boolean;
    deploymentUrl?: string;
    apiKeyPrefix?: string;
  };
  scan: {
    attempted: boolean;
    success: boolean;
    discovered: number;
    normalized: number;
    newSessions: number;
    duplicates: number;
    errors: string[];
  };
  send: {
    attempted: boolean;
    success: boolean;
    dryRun: boolean;
    message: string;
  };
  timestamp: string;
}

export async function smokeCommand(
  options: {
    dryRun?: boolean;
    sourceApp?: string;
    path?: string;
  } = {}
): Promise<{
  success: boolean;
  message: string;
  result?: SmokeTestResult;
}> {
  const result: SmokeTestResult = {
    success: false,
    workflow: {
      states: ["idle"],
      finalState: "idle",
    },
    config: {
      exists: false,
      valid: false,
    },
    scan: {
      attempted: false,
      success: false,
      discovered: 0,
      normalized: 0,
      newSessions: 0,
      duplicates: 0,
      errors: [],
    },
    send: {
      attempted: false,
      success: false,
      dryRun: options.dryRun ?? true,
      message: "",
    },
    timestamp: new Date().toISOString(),
  };

  // Workflow state: idle -> scanning
  result.workflow.states.push("scanning");
  
  // Step 1: Load and validate config
  const config = loadConfig();
  result.config.exists = !!config;
  
  if (config) {
    const validation = validateConfig(config);
    result.config.valid = validation.valid;
    
    if (validation.redacted) {
      result.config.deploymentUrl = validation.redacted.deploymentUrl;
      result.config.apiKeyPrefix = validation.redacted.apiKeyPrefix;
    }
  }
  
  if (!config || !validateConfig(config).valid) {
    result.workflow.states.push("error");
    result.workflow.finalState = "error";
    result.scan.errors.push("Configuration missing or invalid");
    
    return {
      success: false,
      message: JSON.stringify(result, null, 2),
      result,
    };
  }
  
  // Step 2: Run scan workflow
  result.scan.attempted = true;
  
  try {
    const adapter = getAdapterForSource(options.sourceApp ?? "claude-code", "sessions");
    
    if (!adapter) {
      result.scan.errors.push(`${options.sourceApp ?? "claude-code"} adapter not available`);
      result.workflow.states.push("error");
      result.workflow.finalState = "error";
      
      return {
        success: false,
        message: JSON.stringify(result, null, 2),
        result,
      };
    }
    
    const scanResult = await scanWithDedupe(adapter, {
      path: options.path,
    });
    
    result.scan.success = true;
    result.scan.discovered = scanResult.stats.discovered;
    result.scan.normalized = scanResult.stats.normalized;
    result.scan.newSessions = scanResult.sessionsToSend.length;
    result.scan.duplicates = scanResult.dedupe.duplicateSessions.length;
    
    if (scanResult.discovery.errors.length > 0) {
      result.scan.errors = scanResult.discovery.errors.map((e) => e.message);
    }
  } catch (error) {
    result.scan.errors.push(error instanceof Error ? error.message : "Scan failed");
    result.workflow.states.push("error");
    result.workflow.finalState = "error";
    
    return {
      success: false,
      message: JSON.stringify(result, null, 2),
      result,
    };
  }
  
  // Workflow state: scanning -> sending (or idle if no sessions)
  if (result.scan.newSessions > 0) {
    result.workflow.states.push("sending");
  } else {
    result.workflow.states.push("idle");
  }
  
  // Step 3: Run send workflow (or skip if dry-run)
  result.send.attempted = !options.dryRun;
  
  if (!options.dryRun && result.scan.newSessions > 0) {
    try {
      const sendResult = await sendSessions({
        sourceApp: options.sourceApp,
        path: options.path,
      });
      
      result.send.success = sendResult.success;
      result.send.message = sendResult.message;
    } catch (error) {
      result.send.success = false;
      result.send.message = error instanceof Error ? error.message : "Send failed";
    }
  } else if (options.dryRun) {
    result.send.message = "Dry run - send skipped";
    result.send.success = true;
  } else {
    result.send.message = "No new sessions to send";
    result.send.success = true;
  }
  
  // Workflow state: sending -> success/error
  result.workflow.states.push(result.send.success ? "success" : "error");
  result.workflow.finalState = result.send.success ? "success" : "error";
  
  // Final success is true if config valid AND scan succeeded
  result.success = result.config.valid && result.scan.success;
  
  return {
    success: result.success,
    message: JSON.stringify(result, null, 2),
    result,
  };
}

/**
 * Show model pricing information from models.dev.
 */
export async function pricingCommand(
  options: {
    provider?: string;
    model?: string;
    json?: boolean;
  } = {}
): Promise<{
  success: boolean;
  message: string;
}> {
  try {
    const pricingData = await fetchPricing();

    if (options.model) {
      // Look up specific model
      const entry = findModelPricing(options.model, pricingData);
      if (!entry) {
        return {
          success: false,
          message: `Model not found: ${options.model}\nTry: tokenusage pricing --json to see all models`,
        };
      }

      const cost = entry.cost;
      const lines = [
        `Model: ${entry.modelId}`,
        `Provider: ${entry.providerId}`,
        `  Input:  $${cost.input}/M tokens`,
        `  Output: $${cost.output}/M tokens`,
      ];
      if (cost.cache_read != null) {
        lines.push(`  Cache Read:  $${cost.cache_read}/M tokens`);
      }
      if (cost.cache_write != null) {
        lines.push(`  Cache Write: $${cost.cache_write}/M tokens`);
      }

      return { success: true, message: lines.join("\n") };
    }

    const models = await getAvailableModels(options.provider);

    if (options.json) {
      return {
        success: true,
        message: JSON.stringify(models, null, 2),
      };
    }

    if (models.length === 0) {
      return {
        success: false,
        message: options.provider
          ? `No models found for provider: ${options.provider}`
          : "No models found in pricing data",
      };
    }

    // Group by provider
    const byProvider = new Map<string, typeof models>();
    for (const m of models) {
      const list = byProvider.get(m.providerId) ?? [];
      list.push(m);
      byProvider.set(m.providerId, list);
    }

    const sections: string[] = [];
    for (const [providerId, providerModels] of byProvider) {
      const header = `${providerId} (${providerModels.length} models)`;
      const rows = providerModels
        .map((m) => {
          const cache = m.cost.cache_read != null
            ? ` | cache: $${m.cost.cache_read}/$${m.cost.cache_write ?? 0}`
            : "";
          return `  ${m.name.padEnd(40)} $${String(m.cost.input).padStart(6)}/$${String(m.cost.output).padStart(6)}${cache}`;
        })
        .join("\n");
      sections.push(`${header}\n${rows}`);
    }

    const output =
      `Model pricing from models.dev (${models.length} models total)\n` +
      `  Prices are per million tokens (USD)\n\n` +
      sections.join("\n\n");

    return { success: true, message: output };
  } catch (error) {
    return {
      success: false,
      message: `Failed to fetch pricing: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
