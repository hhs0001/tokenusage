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

interface OpenCodeSessionRecord {
  id?: string;
  parentID?: string | null;
  title?: string;
  projectID?: string;
  directory?: string;
}

interface OpenCodeMessageRecord {
  id?: string;
  sessionID?: string;
  providerID?: string;
  modelID?: string;
  time?: {
    created?: number;
    completed?: number;
  };
  tokens?: {
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: {
      read?: number;
      write?: number;
    };
  };
  cost?: number;
}

const OPENCODE_DATA_DIR_ENV = "OPENCODE_DATA_DIR";

export class OpenCodeAdapter extends BaseSourceAdapter {
  readonly sourceApp = "opencode" as const;
  readonly displayName = "OpenCode";

  async discover(scanPath?: string): Promise<DiscoveryResult> {
    const errors: DiscoveryError[] = [];
    const sessions: DiscoveredSession[] = [];
    const targets = this.resolveSessionTargets(scanPath, errors);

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
            path: scanPath ?? this.getDefaultDataPath(),
            message: "OpenCode sessions directory not found. Make sure OpenCode has been used or set OPENCODE_DATA_DIR.",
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
      const sessionRecord = this.readJsonFile<OpenCodeSessionRecord>(sourcePath);
      if (!sessionRecord) {
        return {
          success: false,
          error: "Invalid OpenCode session file",
          sourceSessionId,
          sourcePath,
        };
      }

      const sessionId = this.asNonEmptyString(sessionRecord.id) ?? sourceSessionId;
      const dataRoot = this.resolveDataRootFromSessionFile(sourcePath);
      const messagesDir = dataRoot
        ? path.join(dataRoot, "storage", "message", sessionId)
        : undefined;

      const messageFiles = messagesDir && fs.existsSync(messagesDir)
        ? this.collectJsonFiles(messagesDir)
        : [];

      let firstTimestamp: number | undefined;
      let lastTimestamp: number | undefined;
      let latestModel: string | undefined;
      let latestProvider: Provider | undefined;
      let totalCost = 0;
      let costEntries = 0;
      let usageMessageCount = 0;
      const seenMessageIds = new Set<string>();
      const modelsUsed = new Set<string>();

      const tokens: TokenUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      };

      for (const messageFile of messageFiles) {
        const message = this.readJsonFile<OpenCodeMessageRecord>(messageFile);
        if (!message) {
          continue;
        }

        const messageId = this.asNonEmptyString(message.id);
        if (messageId && seenMessageIds.has(messageId)) {
          continue;
        }
        if (messageId) {
          seenMessageIds.add(messageId);
        }

        const model = this.asNonEmptyString(message.modelID);
        const provider = this.normalizeProvider(message.providerID, model);
        const usage = message.tokens;

        const inputTokens = this.ensureNumber(usage?.input);
        const outputTokens = this.ensureNumber(usage?.output);
        const cacheReadTokens = this.ensureNumber(usage?.cache?.read);
        const cacheWriteTokens = this.ensureNumber(usage?.cache?.write);
        const reasoningTokens = this.ensureNumber(usage?.reasoning);
        const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + reasoningTokens;

        if (totalTokens <= 0 || !model || !provider) {
          continue;
        }

        const createdAt = this.ensureTimestamp(message.time?.created);
        const completedAt = this.ensureTimestamp(message.time?.completed) ?? createdAt;

        if (createdAt !== undefined && (firstTimestamp === undefined || createdAt < firstTimestamp)) {
          firstTimestamp = createdAt;
        }
        if (completedAt !== undefined && (lastTimestamp === undefined || completedAt > lastTimestamp)) {
          lastTimestamp = completedAt;
        }

        latestModel = model;
        latestProvider = provider;
        modelsUsed.add(model);
        usageMessageCount++;

        tokens.inputTokens = (tokens.inputTokens ?? 0) + inputTokens;
        tokens.outputTokens = (tokens.outputTokens ?? 0) + outputTokens;
        tokens.cacheReadTokens = (tokens.cacheReadTokens ?? 0) + cacheReadTokens;
        tokens.cacheWriteTokens = (tokens.cacheWriteTokens ?? 0) + cacheWriteTokens;
        tokens.reasoningTokens = (tokens.reasoningTokens ?? 0) + reasoningTokens;
        tokens.totalTokens = (tokens.totalTokens ?? 0) + totalTokens;

        if (typeof message.cost === "number" && Number.isFinite(message.cost) && message.cost > 0) {
          totalCost += message.cost;
          costEntries++;
        }
      }

      if (usageMessageCount === 0) {
        return {
          success: false,
          error: "No OpenCode usage messages found for session",
          sourceSessionId,
          sourcePath,
        };
      }

      const projectDirectory = this.asNonEmptyString(sessionRecord.directory);
      const parsedSession: ParsedSession = {
        sourceSessionId: sessionId,
        adapter: this.sourceApp,
        project: this.extractProjectName(projectDirectory, sessionRecord.projectID),
        sessionStartedAt: firstTimestamp,
        sessionEndedAt: lastTimestamp,
        model: latestModel,
        provider: latestProvider,
        tokens: this.normalizeTokens(tokens),
        estimatedCostUsd: costEntries > 0 ? totalCost : undefined,
        rawMetadata: {
          sourceFormat: "opencode-session-json",
          title: this.asNonEmptyString(sessionRecord.title),
          parentSessionId: this.asNonEmptyString(sessionRecord.parentID ?? undefined),
          projectId: this.asNonEmptyString(sessionRecord.projectID),
          directory: projectDirectory,
          messageCount: messageFiles.length,
          usageMessageCount,
          modelCount: modelsUsed.size,
          modelsUsed: Array.from(modelsUsed),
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
        error: `Failed to parse OpenCode session: ${error}`,
        sourceSessionId,
        sourcePath,
      };
    }
  }

  private resolveSessionTargets(scanPath: string | undefined, errors: DiscoveryError[]): string[] {
    const targetPath = scanPath?.trim() ? path.resolve(scanPath) : this.getDefaultSessionsPath();

    if (!fs.existsSync(targetPath)) {
      return [targetPath];
    }

    try {
      const stats = fs.statSync(targetPath);
      if (stats.isFile()) {
        return [targetPath];
      }
    } catch (error) {
      errors.push({
        path: targetPath,
        message: `Could not read path: ${error}`,
        recoverable: false,
      });
      return [targetPath];
    }

    const storageSessionPath = path.join(targetPath, "storage", "session");
    if (fs.existsSync(storageSessionPath)) {
      return [storageSessionPath];
    }

    const directSessionPath = path.join(targetPath, "session");
    if (path.basename(targetPath) === "storage" && fs.existsSync(directSessionPath)) {
      return [directSessionPath];
    }

    return [targetPath];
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
    if (!filePath.endsWith(".json")) {
      return undefined;
    }

    try {
      const stats = fs.statSync(filePath);
      return {
        sourceSessionId: path.basename(filePath, ".json"),
        sourcePath: filePath,
        modifiedAt: stats.mtimeMs,
        size: stats.size,
      };
    } catch {
      return undefined;
    }
  }

  private collectJsonFiles(dirPath: string): string[] {
    if (!fs.existsSync(dirPath)) {
      return [];
    }

    const files: string[] = [];
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const entryPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        files.push(...this.collectJsonFiles(entryPath));
        continue;
      }

      if (entry.name.endsWith(".json")) {
        files.push(entryPath);
      }
    }

    return files.sort();
  }

  private readJsonFile<T>(filePath: string): T | null {
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      if (!content.trim()) {
        return null;
      }
      return JSON.parse(content) as T;
    } catch {
      return null;
    }
  }

  private resolveDataRootFromSessionFile(filePath: string): string | undefined {
    let current = path.dirname(filePath);

    while (true) {
      if (path.basename(current) === "session" && path.basename(path.dirname(current)) === "storage") {
        return path.dirname(path.dirname(current));
      }

      const parent = path.dirname(current);
      if (parent === current) {
        return undefined;
      }
      current = parent;
    }
  }

  private getDefaultDataPath(): string {
    const configured = process.env[OPENCODE_DATA_DIR_ENV]?.trim();
    if (configured) {
      return path.resolve(configured);
    }

    const home = process.env.USERPROFILE || process.env.HOME || "";
    return path.join(home, ".local", "share", "opencode");
  }

  private getDefaultSessionsPath(): string {
    return path.join(this.getDefaultDataPath(), "storage", "session");
  }

  private ensureNumber(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  }

  private ensureTimestamp(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
  }

  private asNonEmptyString(value: unknown): string | undefined {
    if (typeof value !== "string") {
      return undefined;
    }

    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }

  private extractProjectName(directory?: string, projectId?: string): string | undefined {
    if (directory) {
      const normalized = directory.replace(/[\\/]+$/, "");
      const base = path.basename(normalized);
      if (base && base !== "." && base !== path.sep) {
        return base;
      }
    }

    return this.asNonEmptyString(projectId);
  }

  private normalizeProvider(value: unknown, model?: string): Provider | undefined {
    const provider = this.asNonEmptyString(value)?.toLowerCase();
    if (provider === "anthropic" || provider === "openai" || provider === "unknown") {
      return provider;
    }

    if (provider?.includes("anthropic")) {
      return "anthropic";
    }
    if (provider?.includes("openai")) {
      return "openai";
    }

    if (!model) {
      return undefined;
    }

    const normalizedModel = model.toLowerCase();
    if (normalizedModel.includes("claude")) {
      return "anthropic";
    }
    if (
      normalizedModel.includes("gpt") ||
      normalizedModel.includes("o1") ||
      normalizedModel.includes("o3") ||
      normalizedModel.includes("codex")
    ) {
      return "openai";
    }

    return "unknown";
  }

  private normalizeTokens(tokens: TokenUsage): TokenUsage | undefined {
    const totalTokens = tokens.totalTokens ?? 0;
    if (totalTokens <= 0) {
      return undefined;
    }

    return {
      inputTokens: tokens.inputTokens || undefined,
      outputTokens: tokens.outputTokens || undefined,
      cacheReadTokens: tokens.cacheReadTokens || undefined,
      cacheWriteTokens: tokens.cacheWriteTokens || undefined,
      reasoningTokens: tokens.reasoningTokens || undefined,
      totalTokens,
    };
  }
}

export function createOpenCodeAdapter(): OpenCodeAdapter {
  return new OpenCodeAdapter();
}
