/**
 * Claude Code source adapters.
 *
 * Default mode aggregates all artifacts that belong to the same Claude Code
 * session. This includes:
 * - legacy flat session files: ~/.claude/projects/<project>/<session>.jsonl
 * - session directories with nested subagent logs:
 *   ~/.claude/projects/<project>/<session>/.../*.jsonl
 *
 * Artifact mode preserves the older behavior of treating each root .jsonl file
 * as an individual session artifact.
 */

import * as fs from "fs";
import * as path from "path";
import { BaseSourceAdapter, getDefaultClaudeCodePath } from "../core/adapter";
import type {
  DiscoveryError,
  DiscoveryResult,
  DiscoveredSession,
  ParseResult,
  ParsedSession,
  TokenUsage,
} from "../core/types";
import type { Provider } from "@tokenusage/backend/contract";

interface ClaudeUsageEntry {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  server_tool_use?: {
    web_search_requests?: number;
    web_fetch_requests?: number;
  };
}

interface ClaudeMessageEntry {
  id?: string;
  role?: string;
  model?: string;
  usage?: ClaudeUsageEntry;
}

interface ClaudeProjectEntry {
  type?: string;
  timestamp?: string;
  sessionId?: string;
  requestId?: string;
  cwd?: string;
  gitBranch?: string;
  version?: string;
  userType?: string;
  isSidechain?: boolean;
  uuid?: string;
  agentId?: string;
  slug?: string;
  message?: ClaudeMessageEntry;
}

interface ClaudeTranscriptEntry {
  type?: string;
  timestamp?: string;
  content?: string;
  tool_name?: string;
}

interface ClaudeStatsCache {
  dailyActivity?: ClaudeStatsDailyActivity[];
  dailyModelTokens?: ClaudeStatsDailyModelTokens[];
  modelUsage?: Record<string, ClaudeStatsModelUsage>;
}

interface ClaudeStatsDailyActivity {
  date?: string;
  sessionCount?: number;
}

interface ClaudeStatsDailyModelTokens {
  date?: string;
  tokensByModel?: Record<string, number>;
}

interface ClaudeStatsModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  costUSD?: number;
}

interface AggregatedUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  webSearchRequests: number;
  webFetchRequests: number;
}

interface ClaudeSessionAggregate {
  sourceSessionId: string;
  projectPath: string;
  sessionDirPath?: string;
  rootFilePath?: string;
  sourcePathOverride?: string;
  modifiedAt: number;
  size: number;
}

interface ClaudeStatsCacheSessionRef {
  cacheFilePath: string;
  date: string;
  model: string;
}

const CLAUDE_LEGACY_STATS_ADAPTER = "claude-code-legacy-stats";
const CLAUDE_STATS_SESSION_PREFIX = "legacy-stats";

abstract class ClaudeCodeBaseAdapter extends BaseSourceAdapter {
  readonly sourceApp = "claude-code" as const;
  readonly displayName: string = "Claude Code";

  protected parseFiles(
    sourceSessionId: string,
    sourcePath: string,
    filePaths: string[]
  ): ParseResult {
    try {
      const validEntries: ClaudeProjectEntry[] = [];

      let firstTimestamp: number | undefined;
      let lastTimestamp: number | undefined;
      let resolvedSessionId = sourceSessionId;
      let cwd: string | undefined;
      let project: string | undefined;
      let gitBranch: string | undefined;
      let version: string | undefined;
      let isSidechain = false;

      const models = new Set<string>();
      const seenAssistantMessages = new Set<string>();
      const usage = this.createEmptyUsage();
      const parsedFilePaths: string[] = [];

      for (const filePath of filePaths) {
        if (!fs.existsSync(filePath)) {
          continue;
        }

        const content = fs.readFileSync(filePath, "utf-8");
        if (!content.trim()) {
          continue;
        }

        parsedFilePaths.push(filePath);
        const lines = content.trim().split("\n");

        for (let index = 0; index < lines.length; index++) {
          const line = lines[index]!;

          try {
            const entry = JSON.parse(line) as ClaudeProjectEntry;
            validEntries.push(entry);

            const timestamp = this.parseTimestamp(entry.timestamp);
            if (timestamp !== undefined) {
              if (firstTimestamp === undefined || timestamp < firstTimestamp) {
                firstTimestamp = timestamp;
              }
              if (lastTimestamp === undefined || timestamp > lastTimestamp) {
                lastTimestamp = timestamp;
              }
            }

            if (entry.sessionId) {
              resolvedSessionId = entry.sessionId;
            }
            if (entry.cwd) {
              cwd = entry.cwd;
              project = path.basename(entry.cwd);
            }
            if (entry.gitBranch) {
              gitBranch = entry.gitBranch;
            }
            if (entry.version) {
              version = entry.version;
            }
            if (entry.isSidechain) {
              isSidechain = true;
            }

            const model = entry.message?.model;
            if (model && model !== "<synthetic>") {
              models.add(model);
            }

            const assistantUsage = entry.message?.usage;
            const isAssistantEntry =
              entry.type === "assistant" || entry.message?.role === "assistant";
            if (isAssistantEntry && assistantUsage) {
              const messageKey = this.createAssistantMessageKey(entry, `${filePath}:${index}`);
              if (!seenAssistantMessages.has(messageKey)) {
                seenAssistantMessages.add(messageKey);
                this.addUsage(usage, assistantUsage);
              }
            }
          } catch {
            // Ignore malformed lines to salvage valid entries from the session.
          }
        }
      }

      if (parsedFilePaths.length === 0) {
        return {
          success: false,
          error: "Empty Claude Code session file",
          sourceSessionId,
          sourcePath,
        };
      }

      if (validEntries.length === 0) {
        return {
          success: false,
          error: "No valid Claude Code session entries found",
          sourceSessionId,
          sourcePath,
        };
      }

      const model = this.selectModel(models);
      const tokens = this.toTokenUsage(usage);

      const parsedSession: ParsedSession = {
        sourceSessionId: resolvedSessionId,
        adapter: this.sourceApp,
        project,
        sessionStartedAt: firstTimestamp,
        sessionEndedAt: lastTimestamp,
        model,
        provider: this.detectProvider(model),
        tokens,
        rawMetadata: {
          sourceFormat: parsedFilePaths.length > 1 ? "claude-projects-session" : "claude-projects-jsonl",
          entryCount: validEntries.length,
          assistantMessageCount: seenAssistantMessages.size,
          project,
          cwd,
          gitBranch,
          version,
          isSidechain,
          models: Array.from(models),
          artifactCount: parsedFilePaths.length,
          artifactPaths: parsedFilePaths,
          webSearchRequests: usage.webSearchRequests || undefined,
          webFetchRequests: usage.webFetchRequests || undefined,
        },
      };

      return {
        success: true,
        session: parsedSession,
        sourceSessionId: resolvedSessionId,
        sourcePath,
      };
    } catch (error) {
      return {
        success: false,
        error: `Failed to parse Claude Code session: ${error}`,
        sourceSessionId,
        sourcePath,
      };
    }
  }

  protected getDefaultProjectsPaths(): string[] {
    const legacyProjectsPath = path.join(getDefaultClaudeCodePath(), "projects");
    const home = process.env.HOME || process.env.USERPROFILE;

    if (!home) {
      return [legacyProjectsPath];
    }

    return Array.from(
      new Set([
        path.join(home, ".config", "claude", "projects"),
        legacyProjectsPath,
      ])
    );
  }

  protected createEmptyUsage(): AggregatedUsage {
    return {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      webSearchRequests: 0,
      webFetchRequests: 0,
    };
  }

  protected addUsage(target: AggregatedUsage, usage: ClaudeUsageEntry): void {
    target.inputTokens += usage.input_tokens || 0;
    target.outputTokens += usage.output_tokens || 0;
    target.cacheReadTokens += usage.cache_read_input_tokens || 0;
    target.cacheWriteTokens += usage.cache_creation_input_tokens || 0;
    target.webSearchRequests += usage.server_tool_use?.web_search_requests || 0;
    target.webFetchRequests += usage.server_tool_use?.web_fetch_requests || 0;
  }

  protected createAssistantMessageKey(entry: ClaudeProjectEntry, fallback: string): string {
    const messageId = entry.message?.id;
    const requestId = entry.requestId;
    const agentId = entry.agentId;

    if (messageId && requestId && agentId) {
      return `${messageId}:${requestId}:${agentId}`;
    }
    if (messageId && requestId) {
      return `${messageId}:${requestId}`;
    }
    return entry.uuid || fallback;
  }

  protected toTokenUsage(usage: AggregatedUsage): TokenUsage | undefined {
    const totalTokens =
      usage.inputTokens +
      usage.outputTokens +
      usage.cacheReadTokens +
      usage.cacheWriteTokens;

    if (totalTokens === 0) {
      return undefined;
    }

    return {
      inputTokens: usage.inputTokens || undefined,
      outputTokens: usage.outputTokens || undefined,
      cacheReadTokens: usage.cacheReadTokens || undefined,
      cacheWriteTokens: usage.cacheWriteTokens || undefined,
      totalTokens,
    };
  }

  protected parseTimestamp(timestamp?: string): number | undefined {
    if (!timestamp) {
      return undefined;
    }

    const value = new Date(timestamp).getTime();
    return Number.isFinite(value) ? value : undefined;
  }

  protected selectModel(models: Set<string>): string | undefined {
    if (models.size === 0) {
      return undefined;
    }

    return Array.from(models).at(-1);
  }

  protected detectProvider(model?: string): Provider | undefined {
    if (!model) return undefined;

    const normalized = model.toLowerCase();

    if (normalized.includes("claude")) {
      return "anthropic";
    }
    if (
      normalized.includes("gpt") ||
      normalized.includes("o1") ||
      normalized.includes("o3") ||
      normalized.includes("gemini")
    ) {
      return "openai";
    }

    return "unknown";
  }
}

/**
 * Default Claude Code adapter.
 * Aggregates all artifacts that belong to the same session.
 */
export class ClaudeCodeAdapter extends ClaudeCodeBaseAdapter {
  async discover(scanPath?: string): Promise<DiscoveryResult> {
    const errors: DiscoveryError[] = [];
    const aggregates = new Map<string, ClaudeSessionAggregate>();
    const scanTargets = scanPath ? [scanPath] : this.getDefaultScanPaths();

    for (const targetPath of scanTargets) {
      if (!fs.existsSync(targetPath)) {
        continue;
      }

      try {
        const stats = fs.statSync(targetPath);

        if (stats.isFile()) {
          if (this.isStatsCacheFile(targetPath)) {
            this.addStatsCacheSessions(targetPath, aggregates);
            continue;
          }
          this.addAggregateFromFile(targetPath, aggregates);
          continue;
        }

        if (this.isSessionDirectory(targetPath)) {
          this.addAggregateFromSessionDirectory(targetPath, aggregates);
          continue;
        }

        this.collectAggregatedSessions(targetPath, aggregates, errors);
      } catch (error) {
        errors.push({
          path: targetPath,
          message: `Could not read path: ${error}`,
          recoverable: false,
        });
      }
    }

    const sessions = Array.from(aggregates.values())
      .map((aggregate) => this.toDiscoveredSession(aggregate))
      .sort((a, b) => b.modifiedAt - a.modifiedAt);

    if (sessions.length === 0 && errors.length === 0) {
      return {
        sourceApp: this.sourceApp,
        sessions: [],
        errors: [
          {
            path: scanTargets.join(", "),
            message: "Claude Code projects directory not found. Make sure Claude Code has been used.",
            recoverable: false,
          },
        ],
        scannedPath: scanPath ?? scanTargets.join(", "),
      };
    }

    return {
      sourceApp: this.sourceApp,
      sessions,
      errors,
      scannedPath: scanPath ?? scanTargets.join(", "),
    };
  }

  async parse(session: DiscoveredSession): Promise<ParseResult> {
    if (this.isStatsCacheSession(session)) {
      return this.parseStatsCacheSession(session);
    }

    if (this.isTranscriptFile(session.sourcePath)) {
      return this.parseTranscriptFile(session);
    }

    const filePaths = this.getSessionArtifactFiles(session);
    return this.parseFiles(session.sourceSessionId, session.sourcePath, filePaths);
  }

  private parseTranscriptFile(session: DiscoveredSession): ParseResult {
    const { sourceSessionId, sourcePath } = session;

    try {
      const content = fs.readFileSync(sourcePath, "utf-8");
      if (!content.trim()) {
        return {
          success: false,
          error: "Empty Claude Code transcript file",
          sourceSessionId,
          sourcePath,
        };
      }

      const lines = content.trim().split("\n");
      let firstTimestamp: number | undefined;
      let lastTimestamp: number | undefined;
      let validEntryCount = 0;
      let userMessageCount = 0;
      let toolUseCount = 0;
      let toolResultCount = 0;

      for (const line of lines) {
        try {
          const entry = JSON.parse(line) as ClaudeTranscriptEntry;
          validEntryCount++;

          const timestamp = this.parseTimestamp(entry.timestamp);
          if (timestamp !== undefined) {
            if (firstTimestamp === undefined || timestamp < firstTimestamp) {
              firstTimestamp = timestamp;
            }
            if (lastTimestamp === undefined || timestamp > lastTimestamp) {
              lastTimestamp = timestamp;
            }
          }

          if (entry.type === "user") {
            userMessageCount++;
          } else if (entry.type === "tool_use") {
            toolUseCount++;
          } else if (entry.type === "tool_result") {
            toolResultCount++;
          }
        } catch {
          // Ignore malformed transcript lines.
        }
      }

      if (validEntryCount === 0) {
        return {
          success: false,
          error: "No valid Claude Code transcript entries found",
          sourceSessionId,
          sourcePath,
        };
      }

      const parsedSession: ParsedSession = {
        sourceSessionId,
        adapter: this.sourceApp,
        sessionStartedAt: firstTimestamp,
        sessionEndedAt: lastTimestamp,
        rawMetadata: {
          sourceFormat: "claude-transcript-jsonl",
          entryCount: validEntryCount,
          userMessageCount,
          toolUseCount,
          toolResultCount,
          legacyTranscript: true,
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
        error: `Failed to parse Claude Code transcript: ${error}`,
        sourceSessionId,
        sourcePath,
      };
    }
  }

  private parseStatsCacheSession(session: DiscoveredSession): ParseResult {
    const reference = this.parseStatsCacheSessionRef(session);
    const { sourceSessionId, sourcePath } = session;

    if (!reference) {
      return {
        success: false,
        error: "Invalid Claude Code stats-cache session reference",
        sourceSessionId,
        sourcePath,
      };
    }

    try {
      const statsCache = this.readStatsCache(reference.cacheFilePath);
      const dailyModelEntry = statsCache.dailyModelTokens?.find(
        (entry) => entry.date === reference.date
      );
      const dailyTokens = dailyModelEntry?.tokensByModel?.[reference.model];

      if (!Number.isFinite(dailyTokens) || dailyTokens === undefined || dailyTokens <= 0) {
        return {
          success: false,
          error: "No token data found for Claude Code legacy stats entry",
          sourceSessionId,
          sourcePath,
        };
      }

      const modelUsage = statsCache.modelUsage?.[reference.model];
      const estimatedTokens = this.estimateStatsCacheTokens(
        reference.model,
        dailyTokens,
        statsCache,
        modelUsage
      );
      const dayBounds = this.getDayBounds(reference.date);
      const dailyActivity = statsCache.dailyActivity?.find((entry) => entry.date === reference.date);

      const parsedSession: ParsedSession = {
        sourceSessionId,
        adapter: CLAUDE_LEGACY_STATS_ADAPTER,
        sessionStartedAt: dayBounds?.start,
        sessionEndedAt: dayBounds?.end,
        model: reference.model,
        provider: this.detectProvider(reference.model),
        tokens: estimatedTokens,
        estimatedCostUsd: this.estimateDailyCost(reference.model, dailyTokens, statsCache, modelUsage),
        rawMetadata: {
          sourceFormat: "claude-stats-cache",
          legacyStats: true,
          aggregationLevel: "daily-model",
          legacyTranscript: false,
          estimatedBreakdown: Boolean(modelUsage),
          legacyDate: reference.date,
          dailyTokens,
          dailySessionCount: dailyActivity?.sessionCount,
          cacheFilePath: reference.cacheFilePath,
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
        error: `Failed to parse Claude Code stats-cache session: ${error}`,
        sourceSessionId,
        sourcePath,
      };
    }
  }

  private collectAggregatedSessions(
    currentPath: string,
    aggregates: Map<string, ClaudeSessionAggregate>,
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
        if (entry.name === "memory") {
          continue;
        }
        if (this.isSessionDirectory(entryPath)) {
          this.addAggregateFromSessionDirectory(entryPath, aggregates);
          continue;
        }
        this.collectAggregatedSessions(entryPath, aggregates, errors);
        continue;
      }

      if (this.isTranscriptFile(entryPath)) {
        this.addTranscriptSession(entryPath, aggregates);
        continue;
      }

      if (this.isStatsCacheFile(entryPath)) {
        this.addStatsCacheSessions(entryPath, aggregates);
        continue;
      }

      this.addAggregateFromFile(entryPath, aggregates);
    }
  }

  private addAggregateFromFile(
    filePath: string,
    aggregates: Map<string, ClaudeSessionAggregate>
  ): void {
    if (!this.isRootSessionFile(filePath)) {
      return;
    }

    const projectPath = path.dirname(filePath);
    const sourceSessionId = path.basename(filePath, ".jsonl");
    const stats = fs.statSync(filePath);
    const key = this.createAggregateKey(projectPath, sourceSessionId);
    const existing = aggregates.get(key);

    aggregates.set(key, {
      sourceSessionId,
      projectPath,
      sessionDirPath: existing?.sessionDirPath,
      rootFilePath: filePath,
      modifiedAt: Math.max(existing?.modifiedAt ?? 0, stats.mtimeMs),
      size: (existing?.size ?? 0) + stats.size,
    });
  }

  private addTranscriptSession(
    filePath: string,
    aggregates: Map<string, ClaudeSessionAggregate>
  ): void {
    const sourceSessionId = this.extractTranscriptSessionId(filePath);
    if (!sourceSessionId) {
      return;
    }

    const stats = fs.statSync(filePath);
    aggregates.set(`transcript::${filePath}`, {
      sourceSessionId,
      projectPath: path.dirname(filePath),
      rootFilePath: filePath,
      modifiedAt: stats.mtimeMs,
      size: stats.size,
    });
  }

  private addStatsCacheSessions(
    filePath: string,
    aggregates: Map<string, ClaudeSessionAggregate>
  ): void {
    const stats = fs.statSync(filePath);
    const statsCache = this.readStatsCache(filePath);

    for (const entry of statsCache.dailyModelTokens ?? []) {
      if (!entry.date || !entry.tokensByModel) {
        continue;
      }

      for (const [model, totalTokens] of Object.entries(entry.tokensByModel)) {
        if (!model || !Number.isFinite(totalTokens) || totalTokens <= 0) {
          continue;
        }

        const sourceSessionId = this.createStatsCacheSessionId(entry.date, model);
        const sourcePathOverride = this.createStatsCacheSourcePath(filePath, entry.date, model);

        aggregates.set(`stats-cache::${filePath}::${entry.date}::${model}`, {
          sourceSessionId,
          projectPath: path.dirname(filePath),
          rootFilePath: filePath,
          sourcePathOverride,
          modifiedAt: stats.mtimeMs,
          size: stats.size,
        });
      }
    }
  }

  private addAggregateFromSessionDirectory(
    sessionDirPath: string,
    aggregates: Map<string, ClaudeSessionAggregate>
  ): void {
    const sourceSessionId = path.basename(sessionDirPath);
    const projectPath = path.dirname(sessionDirPath);
    const artifactFiles = this.collectJsonlFiles(sessionDirPath);
    if (artifactFiles.length === 0) {
      return;
    }

    let modifiedAt = 0;
    let size = 0;

    for (const filePath of artifactFiles) {
      const stats = fs.statSync(filePath);
      modifiedAt = Math.max(modifiedAt, stats.mtimeMs);
      size += stats.size;
    }

    const rootFilePath = this.getAdjacentRootFilePath(projectPath, sourceSessionId);
    if (rootFilePath && fs.existsSync(rootFilePath)) {
      const stats = fs.statSync(rootFilePath);
      modifiedAt = Math.max(modifiedAt, stats.mtimeMs);
      size += stats.size;
    }

    const key = this.createAggregateKey(projectPath, sourceSessionId);
    const existing = aggregates.get(key);

    aggregates.set(key, {
      sourceSessionId,
      projectPath,
      sessionDirPath,
      rootFilePath: rootFilePath && fs.existsSync(rootFilePath)
        ? rootFilePath
        : existing?.rootFilePath,
      modifiedAt: Math.max(existing?.modifiedAt ?? 0, modifiedAt),
      size: Math.max(existing?.size ?? 0, size),
    });
  }

  private toDiscoveredSession(aggregate: ClaudeSessionAggregate): DiscoveredSession {
    return {
      sourceSessionId: aggregate.sourceSessionId,
      sourcePath: aggregate.sourcePathOverride ?? aggregate.sessionDirPath ?? aggregate.rootFilePath!,
      modifiedAt: aggregate.modifiedAt,
      size: aggregate.size,
    };
  }

  private getSessionArtifactFiles(session: DiscoveredSession): string[] {
    if (this.isTranscriptFile(session.sourcePath) || this.isStatsCacheSession(session)) {
      return [session.sourcePath];
    }

    if (fs.existsSync(session.sourcePath) && fs.statSync(session.sourcePath).isDirectory()) {
      const projectPath = path.dirname(session.sourcePath);
      const files = this.collectJsonlFiles(session.sourcePath);
      const rootFilePath = this.getAdjacentRootFilePath(projectPath, session.sourceSessionId);

      if (rootFilePath && fs.existsSync(rootFilePath)) {
        files.unshift(rootFilePath);
      }

      return Array.from(new Set(files)).sort();
    }

    return [session.sourcePath];
  }

  private collectJsonlFiles(currentPath: string): string[] {
    const files: string[] = [];
    const entries = fs.readdirSync(currentPath, { withFileTypes: true });

    for (const entry of entries) {
      const entryPath = path.join(currentPath, entry.name);

      if (entry.isDirectory()) {
        if (entry.name === "tool-results" || entry.name === "memory") {
          continue;
        }
        files.push(...this.collectJsonlFiles(entryPath));
        continue;
      }

      if (entry.name.endsWith(".jsonl")) {
        files.push(entryPath);
      }
    }

    return files;
  }

  private isRootSessionFile(filePath: string): boolean {
    if (!filePath.endsWith(".jsonl")) {
      return false;
    }

    const filename = path.basename(filePath);
    if (filename === "sessions-index.json") {
      return false;
    }

    const parentDir = path.basename(path.dirname(filePath));
    return parentDir !== "subagents";
  }

  private isTranscriptFile(filePath: string): boolean {
    return path.basename(path.dirname(filePath)) === "transcripts" &&
      this.extractTranscriptSessionId(filePath) !== undefined;
  }

  private isStatsCacheFile(filePath: string): boolean {
    return path.basename(filePath) === "stats-cache.json";
  }

  private isStatsCacheSession(session: DiscoveredSession): boolean {
    return session.sourceSessionId.startsWith(`${CLAUDE_STATS_SESSION_PREFIX}:`) ||
      this.extractStatsCachePath(session.sourcePath) !== session.sourcePath;
  }

  private extractTranscriptSessionId(filePath: string): string | undefined {
    const filename = path.basename(filePath);
    const match = filename.match(/^ses_(.+)\.jsonl$/);
    return match?.[1];
  }

  private getDefaultScanPaths(): string[] {
    const home = process.env.HOME || process.env.USERPROFILE;
    const paths = [...this.getDefaultProjectsPaths()];

    if (home) {
      paths.push(path.join(home, ".claude", "transcripts"));
      paths.push(path.join(home, ".claude", "stats-cache.json"));
    }

    return Array.from(new Set(paths));
  }

  private isSessionDirectory(dirPath: string): boolean {
    const dirName = path.basename(dirPath);
    const parentDir = path.basename(path.dirname(dirPath));
    if (dirName === "memory" || dirName === "tool-results" || dirName === "subagents" || parentDir === "subagents") {
      return false;
    }

    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      return entries.some(
        (entry) => entry.isDirectory() && (entry.name === "subagents" || entry.name === "tool-results")
      );
    } catch {
      return false;
    }
  }

  private getAdjacentRootFilePath(projectPath: string, sourceSessionId: string): string {
    return path.join(projectPath, `${sourceSessionId}.jsonl`);
  }

  private createAggregateKey(projectPath: string, sourceSessionId: string): string {
    return `${projectPath}::${sourceSessionId}`;
  }

  private createStatsCacheSessionId(date: string, model: string): string {
    return `${CLAUDE_STATS_SESSION_PREFIX}:${date}:${model}`;
  }

  private createStatsCacheSourcePath(filePath: string, date: string, model: string): string {
    return `${filePath}#daily-model:${encodeURIComponent(date)}:${encodeURIComponent(model)}`;
  }

  private parseStatsCacheSessionRef(session: DiscoveredSession): ClaudeStatsCacheSessionRef | undefined {
    const extractedPath = this.extractStatsCachePath(session.sourcePath);
    const marker = "#daily-model:";

    if (session.sourcePath.includes(marker)) {
      const encoded = session.sourcePath.slice(session.sourcePath.indexOf(marker) + marker.length);
      const separatorIndex = encoded.indexOf(":");
      if (separatorIndex <= 0) {
        return undefined;
      }

      return {
        cacheFilePath: extractedPath,
        date: decodeURIComponent(encoded.slice(0, separatorIndex)),
        model: decodeURIComponent(encoded.slice(separatorIndex + 1)),
      };
    }

    const match = session.sourceSessionId.match(/^legacy-stats:([^:]+):(.+)$/);
    if (!match) {
      return undefined;
    }

    return {
      cacheFilePath: extractedPath,
      date: match[1]!,
      model: match[2]!,
    };
  }

  private extractStatsCachePath(sourcePath: string): string {
    const markerIndex = sourcePath.indexOf("#daily-model:");
    return markerIndex >= 0 ? sourcePath.slice(0, markerIndex) : sourcePath;
  }

  private readStatsCache(filePath: string): ClaudeStatsCache {
    const content = fs.readFileSync(filePath, "utf-8");
    return JSON.parse(content) as ClaudeStatsCache;
  }

  private estimateStatsCacheTokens(
    model: string,
    dailyTokens: number,
    statsCache: ClaudeStatsCache,
    modelUsage?: ClaudeStatsModelUsage
  ): TokenUsage {
    if (!modelUsage) {
      return { totalTokens: dailyTokens };
    }

    const modelDailyTotal = this.sumDailyTokensForModel(model, statsCache);
    const denominator = modelDailyTotal > 0 ? modelDailyTotal : this.sumModelUsageTokens(modelUsage);

    if (denominator <= 0) {
      return { totalTokens: dailyTokens };
    }

    const inputTokens = this.scaleMetric(modelUsage.inputTokens, dailyTokens, denominator);
    const outputTokens = this.scaleMetric(modelUsage.outputTokens, dailyTokens, denominator);
    const cacheReadTokens = this.scaleMetric(modelUsage.cacheReadInputTokens, dailyTokens, denominator);
    let cacheWriteTokens = this.scaleMetric(modelUsage.cacheCreationInputTokens, dailyTokens, denominator);

    let accountedTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
    const delta = dailyTokens - accountedTokens;

    if (delta > 0) {
      cacheWriteTokens += delta;
      accountedTokens += delta;
    } else if (delta < 0) {
      const removable = Math.min(cacheWriteTokens, Math.abs(delta));
      cacheWriteTokens -= removable;
      accountedTokens -= removable;
    }

    const normalizedTotal = accountedTokens > 0 ? accountedTokens : dailyTokens;

    return {
      inputTokens: inputTokens || undefined,
      outputTokens: outputTokens || undefined,
      cacheReadTokens: cacheReadTokens || undefined,
      cacheWriteTokens: cacheWriteTokens || undefined,
      totalTokens: normalizedTotal,
    };
  }

  private estimateDailyCost(
    model: string,
    dailyTokens: number,
    statsCache: ClaudeStatsCache,
    modelUsage?: ClaudeStatsModelUsage
  ): number | undefined {
    if (!modelUsage?.costUSD || modelUsage.costUSD <= 0) {
      return undefined;
    }

    const modelDailyTotal = this.sumDailyTokensForModel(model, statsCache);
    const denominator = modelDailyTotal > 0 ? modelDailyTotal : this.sumModelUsageTokens(modelUsage);
    if (denominator <= 0) {
      return undefined;
    }

    const estimatedCost = (modelUsage.costUSD * dailyTokens) / denominator;
    return estimatedCost > 0 ? estimatedCost : undefined;
  }

  private sumDailyTokensForModel(model: string, statsCache: ClaudeStatsCache): number {
    return (statsCache.dailyModelTokens ?? []).reduce((total, entry) => {
      return total + (entry.tokensByModel?.[model] ?? 0);
    }, 0);
  }

  private sumModelUsageTokens(modelUsage: ClaudeStatsModelUsage): number {
    return (modelUsage.inputTokens ?? 0) +
      (modelUsage.outputTokens ?? 0) +
      (modelUsage.cacheReadInputTokens ?? 0) +
      (modelUsage.cacheCreationInputTokens ?? 0);
  }

  private scaleMetric(value: number | undefined, dailyTokens: number, denominator: number): number {
    if (!value || value <= 0 || denominator <= 0) {
      return 0;
    }

    return Math.round((value * dailyTokens) / denominator);
  }

  private getDayBounds(date: string): { start: number; end: number } | undefined {
    const start = new Date(`${date}T00:00:00.000Z`).getTime();
    if (!Number.isFinite(start)) {
      return undefined;
    }

    return {
      start,
      end: start + (24 * 60 * 60 * 1000) - 1,
    };
  }
}

/**
 * Claude Code artifact adapter.
 * Preserves the older, file-oriented discovery mode.
 */
export class ClaudeCodeArtifactAdapter extends ClaudeCodeBaseAdapter {
  override readonly displayName = "Claude Code Artifacts";

  async discover(scanPath?: string): Promise<DiscoveryResult> {
    const errors: DiscoveryError[] = [];
    const sessions: DiscoveredSession[] = [];
    const scanTargets = scanPath ? [scanPath] : this.getDefaultProjectsPaths();

    for (const projectsPath of scanTargets) {
      if (!fs.existsSync(projectsPath)) {
        continue;
      }

      try {
        const stats = fs.statSync(projectsPath);

        if (stats.isFile()) {
          const fileSession = this.createDiscoveredSession(projectsPath);
          if (fileSession) {
            sessions.push(fileSession);
          }
        } else {
          this.collectSessionFiles(projectsPath, sessions, errors);
        }
      } catch (error) {
        errors.push({
          path: projectsPath,
          message: `Could not read path: ${error}`,
          recoverable: false,
        });
      }
    }

    if (sessions.length === 0 && errors.length === 0) {
      return {
        sourceApp: this.sourceApp,
        sessions: [],
        errors: [
          {
            path: scanTargets.join(", "),
            message: "Claude Code projects directory not found. Make sure Claude Code has been used.",
            recoverable: false,
          },
        ],
        scannedPath: scanPath ?? scanTargets.join(", "),
      };
    }

    sessions.sort((a, b) => b.modifiedAt - a.modifiedAt);

    return {
      sourceApp: this.sourceApp,
      sessions,
      errors,
      scannedPath: scanPath ?? scanTargets.join(", "),
    };
  }

  async parse(session: DiscoveredSession): Promise<ParseResult> {
    return this.parseFiles(session.sourceSessionId, session.sourcePath, [session.sourcePath]);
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
        if (entry.name === "subagents" || entry.name === "tool-results" || entry.name === "memory") {
          continue;
        }
        this.collectSessionFiles(entryPath, sessions, errors);
        continue;
      }

      const discovered = this.createDiscoveredSession(entryPath);
      if (discovered) {
        sessions.push(discovered);
      }
    }
  }

  private createDiscoveredSession(filePath: string): DiscoveredSession | undefined {
    if (!filePath.endsWith(".jsonl")) {
      return undefined;
    }

    const filename = path.basename(filePath);
    if (filename === "sessions-index.json") {
      return undefined;
    }

    const sourceSessionId = path.basename(filename, ".jsonl");

    try {
      const stats = fs.statSync(filePath);
      return {
        sourceSessionId,
        sourcePath: filePath,
        modifiedAt: stats.mtimeMs,
        size: stats.size,
      };
    } catch {
      return undefined;
    }
  }
}

export function createClaudeCodeAdapter(): ClaudeCodeAdapter {
  return new ClaudeCodeAdapter();
}

export function createClaudeCodeArtifactAdapter(): ClaudeCodeArtifactAdapter {
  return new ClaudeCodeArtifactAdapter();
}
