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

interface FactorySettings {
  assistantActiveTimeMs?: number;
  model?: string;
  reasoningEffort?: string;
  interactionMode?: string;
  autonomyLevel?: string;
  autonomyMode?: string;
  providerLock?: string;
  providerLockTimestamp?: string;
  apiProviderLock?: string;
  tokenUsage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheCreationTokens?: number;
    cacheReadTokens?: number;
    thinkingTokens?: number;
  };
}

interface FactorySessionEntry {
  type?: string;
  id?: string;
  title?: string;
  sessionTitle?: string;
  owner?: string;
  version?: number;
  cwd?: string;
  timestamp?: string;
  decompSessionType?: string;
  decompMissionId?: string;
  message?: {
    role?: string;
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  };
}

const FACTORY_HOME_ENV = "FACTORY_HOME";
const DISPLAY_MODEL_PATTERN = /(?:^|\n)Model:\s*([^\n]+)/i;

export class FactoryDroidAdapter extends BaseSourceAdapter {
  readonly sourceApp = "factory-droid" as const;
  readonly displayName = "Factory Droid";

  async discover(scanPath?: string): Promise<DiscoveryResult> {
    const errors: DiscoveryError[] = [];
    const sessions: DiscoveredSession[] = [];
    const targets = scanPath ? [scanPath] : [this.getDefaultSessionsPath()];

    for (const targetPath of targets) {
      if (!fs.existsSync(targetPath)) {
        continue;
      }

      try {
        const stats = fs.statSync(targetPath);

        if (stats.isFile()) {
          const session = this.createDiscoveredSession(targetPath);
          if (session) {
            sessions.push(session);
          }
          continue;
        }

        this.collectSessionFiles(targetPath, sessions, errors);
      } catch (error) {
        errors.push({
          path: targetPath,
          message: `Could not read path: ${error}`,
          recoverable: false,
        });
      }
    }

    sessions.sort((a, b) => b.modifiedAt - a.modifiedAt);

    if (sessions.length === 0 && errors.length === 0) {
      return {
        sourceApp: this.sourceApp,
        sessions: [],
        errors: [
          {
            path: scanPath ?? this.getDefaultSessionsPath(),
            message: "Factory Droid sessions directory not found. Make sure Factory has been used.",
            recoverable: false,
          },
        ],
        scannedPath: scanPath ?? this.getDefaultSessionsPath(),
      };
    }

    return {
      sourceApp: this.sourceApp,
      sessions,
      errors,
      scannedPath: scanPath ?? this.getDefaultSessionsPath(),
    };
  }

  async parse(session: DiscoveredSession): Promise<ParseResult> {
    const { sourceSessionId, sourcePath } = session;

    try {
      const content = fs.readFileSync(sourcePath, "utf-8");
      if (!content.trim()) {
        return {
          success: false,
          error: "Empty Factory Droid session file",
          sourceSessionId,
          sourcePath,
        };
      }

      const settings = this.readSettings(sourcePath);
      if (!settings) {
        return {
          success: false,
          error: "Missing or invalid Factory Droid settings file",
          sourceSessionId,
          sourcePath,
        };
      }

      let project: string | undefined;
      let cwd: string | undefined;
      let title: string | undefined;
      let owner: string | undefined;
      let version: number | undefined;
      let decompSessionType: string | undefined;
      let decompMissionId: string | undefined;
      let sessionTitle: string | undefined;
      let sessionStartedAt: number | undefined;
      let sessionEndedAt: number | undefined;
      let fallbackModel: string | undefined;
      let messageCount = 0;

      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) {
          continue;
        }

        let entry: FactorySessionEntry;
        try {
          entry = JSON.parse(trimmed) as FactorySessionEntry;
        } catch {
          continue;
        }

        if (entry.type === "session_start") {
          cwd = this.asNonEmptyString(entry.cwd) ?? cwd;
          project = this.extractProjectName(cwd, sourcePath);
          title = this.asNonEmptyString(entry.title) ?? title;
          sessionTitle = this.asNonEmptyString(entry.sessionTitle) ?? sessionTitle;
          owner = this.asNonEmptyString(entry.owner) ?? owner;
          version = typeof entry.version === "number" ? entry.version : version;
          decompSessionType = this.asNonEmptyString(entry.decompSessionType) ?? decompSessionType;
          decompMissionId = this.asNonEmptyString(entry.decompMissionId) ?? decompMissionId;
        }

        const timestamp = this.parseTimestamp(entry.timestamp);
        if (timestamp !== undefined) {
          messageCount++;
          if (sessionStartedAt === undefined || timestamp < sessionStartedAt) {
            sessionStartedAt = timestamp;
          }
          if (sessionEndedAt === undefined || timestamp > sessionEndedAt) {
            sessionEndedAt = timestamp;
          }
        }

        if (!fallbackModel && entry.message?.role === "user") {
          const extracted = this.extractDisplayModel(entry.message.content);
          if (extracted) {
            fallbackModel = extracted;
          }
        }
      }

      const tokens = this.normalizeTokens(settings.tokenUsage);
      const model = this.asNonEmptyString(settings.model) ?? fallbackModel;
      const provider = this.normalizeProvider(settings.providerLock ?? settings.apiProviderLock, model);

      if (!tokens && !model && !provider) {
        return {
          success: false,
          error: "Factory Droid session is missing usable usage metadata",
          sourceSessionId,
          sourcePath,
        };
      }

      const parsedSession: ParsedSession = {
        sourceSessionId,
        adapter: this.sourceApp,
        project,
        sessionStartedAt,
        sessionEndedAt,
        model,
        provider,
        tokens,
        rawMetadata: {
          sourceFormat: "factory-session-jsonl",
          title,
          sessionTitle,
          cwd,
          owner,
          version,
          providerLock: this.asNonEmptyString(settings.providerLock),
          apiProviderLock: this.asNonEmptyString(settings.apiProviderLock),
          providerLockTimestamp: this.asNonEmptyString(settings.providerLockTimestamp),
          reasoningEffort: this.asNonEmptyString(settings.reasoningEffort),
          interactionMode: this.asNonEmptyString(settings.interactionMode),
          autonomyLevel: this.asNonEmptyString(settings.autonomyLevel),
          autonomyMode: this.asNonEmptyString(settings.autonomyMode),
          assistantActiveTimeMs: this.ensureNumber(settings.assistantActiveTimeMs),
          decompSessionType,
          decompMissionId,
          messageCount,
          modelSource: this.asNonEmptyString(settings.model) ? "settings" : fallbackModel ? "session-reminder" : undefined,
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
        error: `Failed to parse Factory Droid session: ${error}`,
        sourceSessionId,
        sourcePath,
      };
    }
  }

  private collectSessionFiles(
    currentPath: string,
    sessions: DiscoveredSession[],
    errors: DiscoveryError[]
  ): void {
    let entries: fs.Dirent[];

    try {
      entries = fs.readdirSync(currentPath, { withFileTypes: true });
    } catch (error) {
      errors.push({
        path: currentPath,
        message: `Could not read directory: ${error}`,
        recoverable: true,
      });
      return;
    }

    for (const entry of entries) {
      const entryPath = path.join(currentPath, entry.name);

      if (entry.isDirectory()) {
        this.collectSessionFiles(entryPath, sessions, errors);
        continue;
      }

      const session = this.createDiscoveredSession(entryPath);
      if (session) {
        sessions.push(session);
      }
    }
  }

  private createDiscoveredSession(filePath: string): DiscoveredSession | undefined {
    if (!filePath.endsWith(".jsonl") || filePath.endsWith(".settings.jsonl")) {
      return undefined;
    }

    try {
      const stats = fs.statSync(filePath);
      return {
        sourceSessionId: path.basename(filePath, ".jsonl"),
        sourcePath: filePath,
        modifiedAt: stats.mtimeMs,
        size: stats.size,
      };
    } catch {
      return undefined;
    }
  }

  private readSettings(sourcePath: string): FactorySettings | null {
    const settingsPath = sourcePath.replace(/\.jsonl$/i, ".settings.json");
    if (!fs.existsSync(settingsPath)) {
      return null;
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf-8")) as FactorySettings;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private normalizeTokens(settingsUsage?: FactorySettings["tokenUsage"]): TokenUsage | undefined {
    if (!settingsUsage) {
      return undefined;
    }

    const inputTokens = this.ensureNumber(settingsUsage.inputTokens);
    const outputTokens = this.ensureNumber(settingsUsage.outputTokens);
    const cacheWriteTokens = this.ensureNumber(settingsUsage.cacheCreationTokens);
    const cacheReadTokens = this.ensureNumber(settingsUsage.cacheReadTokens);
    const reasoningTokens = this.ensureNumber(settingsUsage.thinkingTokens);
    const totalTokens = inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens + reasoningTokens;

    if (totalTokens <= 0) {
      return undefined;
    }

    return {
      inputTokens: inputTokens || undefined,
      outputTokens: outputTokens || undefined,
      cacheWriteTokens: cacheWriteTokens || undefined,
      cacheReadTokens: cacheReadTokens || undefined,
      reasoningTokens: reasoningTokens || undefined,
      totalTokens,
    };
  }

  private normalizeProvider(value: unknown, model?: string): Provider | undefined {
    const provider = this.asNonEmptyString(value)?.toLowerCase();

    if (provider === "openai") {
      return "openai";
    }
    if (provider === "anthropic") {
      return "anthropic";
    }

    if (model) {
      const normalizedModel = model.toLowerCase();
      if (normalizedModel.includes("claude")) {
        return "anthropic";
      }
      if (normalizedModel.includes("gpt") || normalizedModel.includes("codex") || normalizedModel.includes("o1") || normalizedModel.includes("o3")) {
        return "openai";
      }
    }

    return provider ? "unknown" : undefined;
  }

  private extractProjectName(cwd: string | undefined, sourcePath: string): string | undefined {
    if (cwd) {
      const normalized = cwd.replace(/[\\/]+$/, "");
      const base = path.basename(normalized);
      if (base && base !== "." && base !== path.sep) {
        return base;
      }
    }

    const parentDir = path.basename(path.dirname(sourcePath));
    if (parentDir && parentDir !== "sessions" && !parentDir.endsWith(".factory")) {
      return parentDir.replace(/^-+/, "").replace(/-/g, " ").trim() || undefined;
    }

    return undefined;
  }

  private extractDisplayModel(content?: Array<{ type?: string; text?: string }>): string | undefined {
    for (const item of content ?? []) {
      if (item.type !== "text" || typeof item.text !== "string") {
        continue;
      }

      const match = item.text.match(DISPLAY_MODEL_PATTERN);
      if (match?.[1]) {
        return match[1].trim();
      }
    }

    return undefined;
  }

  private parseTimestamp(value?: string): number | undefined {
    if (!value) {
      return undefined;
    }

    const timestamp = new Date(value).getTime();
    return Number.isFinite(timestamp) ? timestamp : undefined;
  }

  private ensureNumber(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  }

  private asNonEmptyString(value: unknown): string | undefined {
    if (typeof value !== "string") {
      return undefined;
    }

    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }

  private getDefaultSessionsPath(): string {
    const factoryHome = process.env[FACTORY_HOME_ENV]?.trim()
      || path.join(process.env.USERPROFILE || process.env.HOME || "", ".factory");
    return path.join(factoryHome, "sessions");
  }
}

export function createFactoryDroidAdapter(): FactoryDroidAdapter {
  return new FactoryDroidAdapter();
}
