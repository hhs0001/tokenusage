import * as fs from "fs";
import * as path from "path";
import { BaseSourceAdapter } from "../core/adapter";
import type {
  DiscoveryError,
  DiscoveryResult,
  DiscoveredSession,
  ParseResult,
  ParsedSession,
  Provider,
  TokenUsage,
} from "../core/types";

/**
 * Kilo CLI session data structure from ui_messages.json.
 * Each api_req_started message contains per-request token usage.
 */
interface KiloApiReqStarted {
  apiProtocol?: string;
  tokensIn?: number;
  tokensOut?: number;
  cacheWrites?: number;
  cacheReads?: number;
  cost?: number;
  usageMissing?: boolean;
  inferenceProvider?: string;
}

/**
 * A single message entry in ui_messages.json.
 */
interface KiloUiMessage {
  ts: number;
  type: string;
  say?: string;
  ask?: string;
  text?: string;
}

/**
 * Task history entry from global-state.json.
 */
interface KiloTaskHistoryEntry {
  id: string;
  number?: number;
  rootTaskId?: string;
  ts: number;
  task?: string;
  tokensIn?: number;
  tokensOut?: number;
  cacheWrites?: number;
  cacheReads?: number;
  totalCost?: number;
  size?: number;
  workspace?: string;
  mode?: string;
  toolProtocol?: string;
}

const KILO_HOME_ENV = "KILO_HOME";

export class KiloAdapter extends BaseSourceAdapter {
  readonly sourceApp = "kilo" as const;
  readonly displayName = "Kilo CLI";

  async discover(scanPath?: string): Promise<DiscoveryResult> {
    const errors: DiscoveryError[] = [];
    const sessions: DiscoveredSession[] = [];
    const tasksDir = scanPath && scanPath.trim() ? scanPath : this.getDefaultTasksPath();

    if (!fs.existsSync(tasksDir)) {
      return {
        sourceApp: this.sourceApp,
        sessions: [],
        errors: [
          {
            path: tasksDir,
            message:
              "Kilo CLI tasks directory not found. Make sure Kilo CLI has been used.",
            recoverable: false,
          },
        ],
        scannedPath: tasksDir,
      };
    }

    try {
      const entries = fs.readdirSync(tasksDir, { withFileTypes: true });

      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }

        const taskDir = path.join(tasksDir, entry.name);
        const uiMessagesPath = path.join(taskDir, "ui_messages.json");

        if (!fs.existsSync(uiMessagesPath)) {
          continue;
        }

        try {
          const stats = fs.statSync(uiMessagesPath);
          sessions.push({
            sourceSessionId: entry.name,
            sourcePath: uiMessagesPath,
            modifiedAt: stats.mtimeMs,
            size: stats.size,
          });
        } catch {
          errors.push({
            path: uiMessagesPath,
            message: `Could not stat task file: ${entry.name}`,
            recoverable: true,
          });
        }
      }
    } catch (error) {
      errors.push({
        path: tasksDir,
        message: `Could not read tasks directory: ${error}`,
        recoverable: false,
      });
    }

    sessions.sort((a, b) => b.modifiedAt - a.modifiedAt);

    return {
      sourceApp: this.sourceApp,
      sessions,
      errors,
      scannedPath: tasksDir,
    };
  }

  async parse(session: DiscoveredSession): Promise<ParseResult> {
    const { sourceSessionId, sourcePath } = session;

    try {
      const content = fs.readFileSync(sourcePath, "utf-8");
      if (!content.trim()) {
        return {
          success: false,
          error: "Empty Kilo CLI ui_messages file",
          sourceSessionId,
          sourcePath,
        };
      }

      const messages: KiloUiMessage[] = JSON.parse(content);
      if (!Array.isArray(messages)) {
        return {
          success: false,
          error: "Kilo CLI ui_messages is not an array",
          sourceSessionId,
          sourcePath,
        };
      }

      // Extract all api_req_started entries
      const apiReqs: Array<{ ts: number; data: KiloApiReqStarted }> = [];

      for (const msg of messages) {
        if (msg.say !== "api_req_started" || !msg.text) {
          continue;
        }

        try {
          const data: KiloApiReqStarted = JSON.parse(msg.text);
          apiReqs.push({ ts: msg.ts, data });
        } catch {
          // Skip malformed api_req_started entries
        }
      }

      if (apiReqs.length === 0) {
        return {
          success: false,
          error: "No Kilo CLI api_req_started entries found",
          sourceSessionId,
          sourcePath,
        };
      }

      // Aggregate token usage across all API requests in this task
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheWriteTokens = 0;
      let cacheReadTokens = 0;
      let totalCost = 0;
      let hasUsageData = false;
      let model: string | undefined;
      let provider: Provider | undefined;

      for (const req of apiReqs) {
        const d = req.data;

        if (d.tokensIn !== undefined && d.tokensIn > 0) {
          inputTokens += d.tokensIn;
          hasUsageData = true;
        }
        if (d.tokensOut !== undefined && d.tokensOut > 0) {
          outputTokens += d.tokensOut;
          hasUsageData = true;
        }
        if (d.cacheWrites !== undefined && d.cacheWrites > 0) {
          cacheWriteTokens += d.cacheWrites;
          hasUsageData = true;
        }
        if (d.cacheReads !== undefined && d.cacheReads > 0) {
          cacheReadTokens += d.cacheReads;
          hasUsageData = true;
        }
        if (d.cost !== undefined) {
          totalCost += d.cost;
        }

        // Detect provider from inferenceProvider field
        if (!provider && d.inferenceProvider) {
          provider = this.normalizeProvider(d.inferenceProvider);
        }
      }

      // Try to extract model from config if available
      const globalState = this.readGlobalState(sourcePath);
      if (globalState) {
        model = this.extractModelFromGlobalState(globalState, sourceSessionId);
        if (!provider && model) {
          provider = this.detectProviderFromModel(model);
        }
      }

      // Extract project from workspace path
      let project: string | undefined;
      if (globalState) {
        project = this.extractProjectFromGlobalState(
          globalState,
          sourceSessionId
        );
      }

      // Calculate session time range from message timestamps
      let sessionStartedAt: number | undefined;
      let sessionEndedAt: number | undefined;
      if (messages.length > 0) {
        const validTimestamps = messages
          .map((m) => m.ts)
          .filter((ts) => typeof ts === "number" && ts > 0);

        if (validTimestamps.length > 0) {
          sessionStartedAt = Math.min(...validTimestamps);
          sessionEndedAt = Math.max(...validTimestamps);
        }
      }

      if (!hasUsageData && !model) {
        return {
          success: false,
          error: "Kilo CLI task has no usable usage or model data",
          sourceSessionId,
          sourcePath,
        };
      }

      const tokens: TokenUsage | undefined = hasUsageData
        ? {
            inputTokens: inputTokens || undefined,
            outputTokens: outputTokens || undefined,
            cacheWriteTokens: cacheWriteTokens ?? undefined,
            cacheReadTokens: cacheReadTokens ?? undefined,
            totalTokens:
              inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens ||
              undefined,
          }
        : undefined;

      const parsedSession: ParsedSession = {
        sourceSessionId,
        adapter: this.sourceApp,
        project,
        sessionStartedAt,
        sessionEndedAt,
        model,
        provider,
        tokens,
        estimatedCostUsd: totalCost > 0 ? totalCost : undefined,
        rawMetadata: {
          sourceFormat: "kilo-ui-messages-json",
          apiRequestCount: apiReqs.length,
          totalMessageCount: messages.length,
        },
      };

      return {
        success: true,
        session: parsedSession,
        sourceSessionId,
        sourcePath,
      };
    } catch (error) {
      return {
        success: false,
        error: `Failed to parse Kilo CLI session: ${error}`,
        sourceSessionId,
        sourcePath,
      };
    }
  }

  /**
   * Read global-state.json from the Kilo CLI data directory.
   */
  private readGlobalState(
    uiMessagesPath: string
  ): Record<string, unknown> | undefined {
    // ui_messages.json is at: <kiloHome>/cli/global/tasks/<taskId>/ui_messages.json
    // global-state.json is at: <kiloHome>/cli/global/global-state.json
    const taskIdDir = path.dirname(uiMessagesPath);
    const tasksDir = path.dirname(taskIdDir);
    const globalDir = path.dirname(tasksDir);
    const globalStatePath = path.join(globalDir, "global-state.json");

    if (!fs.existsSync(globalStatePath)) {
      return undefined;
    }

    try {
      return JSON.parse(fs.readFileSync(globalStatePath, "utf-8"));
    } catch {
      return undefined;
    }
  }

  /**
   * Extract model from global-state.json taskHistory for a specific task.
   */
  private extractModelFromGlobalState(
    globalState: Record<string, unknown>,
    taskId: string
  ): string | undefined {
    // Try to get model from kilocodeModel
    const kiloModel = globalState.kilocodeModel;
    if (typeof kiloModel === "string" && kiloModel.trim()) {
      return kiloModel.trim();
    }

    // Try listApiConfigMeta for the current config
    const configs = globalState.listApiConfigMeta;
    if (Array.isArray(configs)) {
      const currentConfigName = globalState.currentApiConfigName;
      const currentConfig = configs.find(
        (c: Record<string, unknown>) =>
          typeof c.name === "string" && c.name === currentConfigName
      );
      if (
        currentConfig &&
        typeof currentConfig.modelId === "string" &&
        currentConfig.modelId.trim()
      ) {
        return currentConfig.modelId.trim();
      }

      // Fall back to first config
      const first = configs[0] as Record<string, unknown> | undefined;
      if (
        first &&
        typeof first.modelId === "string" &&
        first.modelId.trim()
      ) {
        return first.modelId.trim();
      }
    }

    return undefined;
  }

  /**
   * Extract project name from global-state.json taskHistory for a specific task.
   */
  private extractProjectFromGlobalState(
    globalState: Record<string, unknown>,
    taskId: string
  ): string | undefined {
    const taskHistory = globalState.taskHistory;
    if (!Array.isArray(taskHistory)) {
      return undefined;
    }

    const entry = taskHistory.find(
      (e: Record<string, unknown>) => e.id === taskId
    ) as KiloTaskHistoryEntry | undefined;

    if (entry?.workspace) {
      const normalized = entry.workspace.replace(/[\\/]+$/, "");
      const base = path.basename(normalized);
      if (base && base !== "." && base !== path.sep) {
        return base;
      }
    }

    return undefined;
  }

  /**
   * Normalize provider string from Kilo's inferenceProvider field.
   */
  private normalizeProvider(value: string): Provider | undefined {
    const normalized = value.toLowerCase().trim();

    if (!normalized) {
      return undefined;
    }

    if (normalized === "anthropic") {
      return "anthropic";
    }
    if (
      normalized === "openai" ||
      normalized === "xai" ||
      normalized === "groq" ||
      normalized === "mistral" ||
      normalized === "deepseek" ||
      normalized === "google" ||
      normalized === "gemini"
    ) {
      return "openai";
    }

    return "unknown";
  }

  /**
   * Detect provider from model name.
   */
  private detectProviderFromModel(model: string): Provider | undefined {
    const normalized = model.toLowerCase();

    if (normalized.includes("claude")) {
      return "anthropic";
    }
    if (
      normalized.includes("gpt") ||
      normalized.includes("o1") ||
      normalized.includes("o3") ||
      normalized.includes("grok")
    ) {
      return "openai";
    }

    return undefined;
  }

  private getDefaultTasksPath(): string {
    const kiloHome =
      process.env[KILO_HOME_ENV]?.trim() ||
      path.join(process.env.USERPROFILE || process.env.HOME || "", ".kilocode");
    return path.join(kiloHome, "cli", "global", "tasks");
  }
}

export function createKiloAdapter(): KiloAdapter {
  return new KiloAdapter();
}
