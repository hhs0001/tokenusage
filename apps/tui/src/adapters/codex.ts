import * as fs from "fs";
import * as path from "path";
import { BaseSourceAdapter } from "../core/adapter";
import type {
  DiscoveryError,
  DiscoveryResult,
  DiscoveredSession,
  ParseResult,
  ParsedSession,
  TokenUsage,
} from "../core/types";

interface CodexEntry {
  type?: string;
  timestamp?: string;
  payload?: Record<string, unknown>;
}

interface RawUsage {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
}

const CODEX_HOME_ENV = "CODEX_HOME";
const LEGACY_FALLBACK_MODEL = "gpt-5";

export class CodexAdapter extends BaseSourceAdapter {
  readonly sourceApp = "codex" as const;
  readonly displayName = "Codex";

  async discover(scanPath?: string): Promise<DiscoveryResult> {
    const errors: DiscoveryError[] = [];
    const sessions: DiscoveredSession[] = [];
    const scanTargets = scanPath ? [scanPath] : [this.getDefaultSessionsPath()];

    for (const targetPath of scanTargets) {
      if (!fs.existsSync(targetPath)) {
        continue;
      }

      try {
        const stats = fs.statSync(targetPath);

        if (stats.isFile()) {
          const session = this.createDiscoveredSession(targetPath, path.dirname(targetPath));
          if (session) {
            sessions.push(session);
          }
          continue;
        }

        this.collectSessionFiles(targetPath, targetPath, sessions, errors);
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
            path: scanTargets.join(", "),
            message: "Codex sessions directory not found. Make sure Codex has been used.",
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
    const { sourceSessionId, sourcePath } = session;

    try {
      const content = fs.readFileSync(sourcePath, "utf-8");
      if (!content.trim()) {
        return {
          success: false,
          error: "Empty Codex session file",
          sourceSessionId,
          sourcePath,
        };
      }

      let project: string | undefined;
      let cwd: string | undefined;
      let gitBranch: string | undefined;
      let cliVersion: string | undefined;
      let originator: string | undefined;
      let source: string | undefined;
      let firstTimestamp: number | undefined;
      let lastTimestamp: number | undefined;
      let currentModel: string | undefined;
      let currentModelIsFallback = false;
      let legacyFallbackUsed = false;
      let previousTotals: RawUsage | null = null;
      let eventCount = 0;

      const tokens: TokenUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      };

      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) {
          continue;
        }

        let entry: CodexEntry;
        try {
          entry = JSON.parse(trimmed) as CodexEntry;
        } catch {
          continue;
        }

        const timestamp = this.parseTimestamp(entry.timestamp);
        if (timestamp !== undefined) {
          if (firstTimestamp === undefined || timestamp < firstTimestamp) {
            firstTimestamp = timestamp;
          }
          if (lastTimestamp === undefined || timestamp > lastTimestamp) {
            lastTimestamp = timestamp;
          }
        }

        if (entry.type === "session_meta") {
          const payload = entry.payload ?? {};
          const metaCwd = this.asNonEmptyString(payload.cwd);
          if (metaCwd) {
            cwd = metaCwd;
            project = path.basename(metaCwd);
          }
          originator = this.asNonEmptyString(payload.originator) ?? originator;
          cliVersion = this.asNonEmptyString(payload.cli_version) ?? cliVersion;
          source = this.asNonEmptyString(payload.source) ?? source;

          const git = this.asRecord(payload.git);
          gitBranch = this.asNonEmptyString(git?.branch) ?? gitBranch;
          continue;
        }

        if (entry.type === "turn_context") {
          const payload = entry.payload ?? {};
          const contextCwd = this.asNonEmptyString(payload.cwd);
          if (contextCwd) {
            cwd = contextCwd;
            project = path.basename(contextCwd);
          }

          const contextModel = this.extractModel(payload);
          if (contextModel) {
            currentModel = contextModel;
            currentModelIsFallback = false;
          }
          continue;
        }

        if (entry.type !== "event_msg") {
          continue;
        }

        const payload = entry.payload ?? {};
        if (payload.type !== "token_count" || !entry.timestamp) {
          continue;
        }

        const info = this.asRecord(payload.info);
        const lastUsage = this.normalizeRawUsage(info?.last_token_usage);
        const totalUsage = this.normalizeRawUsage(info?.total_token_usage);

        let rawUsage = lastUsage;
        if (!rawUsage && totalUsage) {
          rawUsage = this.subtractRawUsage(totalUsage, previousTotals);
        }

        if (totalUsage) {
          previousTotals = totalUsage;
        }

        if (!rawUsage) {
          continue;
        }

        const extractionSource = {
          ...payload,
          info,
        };
        const extractedModel = this.extractModel(extractionSource);
        let isFallbackModel = false;

        if (extractedModel) {
          currentModel = extractedModel;
          currentModelIsFallback = false;
        }

        let model = extractedModel ?? currentModel;
        if (!model) {
          model = LEGACY_FALLBACK_MODEL;
          currentModel = model;
          currentModelIsFallback = true;
          legacyFallbackUsed = true;
          isFallbackModel = true;
        } else if (!extractedModel && currentModelIsFallback) {
          isFallbackModel = true;
        }

        tokens.inputTokens = (tokens.inputTokens ?? 0) + rawUsage.input_tokens;
        tokens.outputTokens = (tokens.outputTokens ?? 0) + rawUsage.output_tokens;
        tokens.cacheReadTokens = (tokens.cacheReadTokens ?? 0) + Math.min(rawUsage.cached_input_tokens, rawUsage.input_tokens);
        tokens.reasoningTokens = (tokens.reasoningTokens ?? 0) + rawUsage.reasoning_output_tokens;
        tokens.totalTokens = (tokens.totalTokens ?? 0) + rawUsage.total_tokens;
        eventCount++;

        if (model) {
          currentModel = model;
        }
        if (isFallbackModel) {
          currentModelIsFallback = true;
        }
      }

      const normalizedTokens = this.normalizeTokens(tokens);
      const parsedSession: ParsedSession = {
        sourceSessionId,
        adapter: this.sourceApp,
        project,
        sessionStartedAt: firstTimestamp,
        sessionEndedAt: lastTimestamp,
        model: currentModel,
        provider: this.detectProvider(currentModel),
        tokens: normalizedTokens,
        rawMetadata: {
          sourceFormat: "codex-session-jsonl",
          cwd,
          gitBranch,
          cliVersion,
          originator,
          source,
          tokenEventCount: eventCount,
          legacyFallbackModel: legacyFallbackUsed || undefined,
          fallbackModelName: legacyFallbackUsed ? LEGACY_FALLBACK_MODEL : undefined,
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
        error: `Failed to parse Codex session: ${error}`,
        sourceSessionId,
        sourcePath,
      };
    }
  }

  private collectSessionFiles(
    currentPath: string,
    basePath: string,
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
        this.collectSessionFiles(entryPath, basePath, sessions, errors);
        continue;
      }

      const session = this.createDiscoveredSession(entryPath, basePath);
      if (session) {
        sessions.push(session);
      }
    }
  }

  private createDiscoveredSession(filePath: string, basePath: string): DiscoveredSession | undefined {
    if (!filePath.endsWith(".jsonl")) {
      return undefined;
    }

    try {
      const stats = fs.statSync(filePath);
      const relativePath = path.relative(basePath, filePath).split(path.sep).join("/");
      const sourceSessionId = relativePath.replace(/\.jsonl$/i, "");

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

  private getDefaultSessionsPath(): string {
    const codexHome = process.env[CODEX_HOME_ENV]?.trim() || path.join(process.env.USERPROFILE || process.env.HOME || "", ".codex");
    return path.join(codexHome, "sessions");
  }

  private parseTimestamp(timestamp?: string): number | undefined {
    if (!timestamp) {
      return undefined;
    }

    const value = new Date(timestamp).getTime();
    return Number.isFinite(value) ? value : undefined;
  }

  private asRecord(value: unknown): Record<string, unknown> | undefined {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    return undefined;
  }

  private asNonEmptyString(value: unknown): string | undefined {
    if (typeof value !== "string") {
      return undefined;
    }

    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }

  private ensureNumber(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  }

  private normalizeRawUsage(value: unknown): RawUsage | null {
    const record = this.asRecord(value);
    if (!record) {
      return null;
    }

    const input = this.ensureNumber(record.input_tokens);
    const cached = this.ensureNumber(record.cached_input_tokens ?? record.cache_read_input_tokens);
    const output = this.ensureNumber(record.output_tokens);
    const reasoning = this.ensureNumber(record.reasoning_output_tokens);
    const total = this.ensureNumber(record.total_tokens);

    return {
      input_tokens: input,
      cached_input_tokens: cached,
      output_tokens: output,
      reasoning_output_tokens: reasoning,
      total_tokens: total > 0 ? total : input + output,
    };
  }

  private subtractRawUsage(current: RawUsage, previous: RawUsage | null): RawUsage {
    return {
      input_tokens: Math.max(current.input_tokens - (previous?.input_tokens ?? 0), 0),
      cached_input_tokens: Math.max(current.cached_input_tokens - (previous?.cached_input_tokens ?? 0), 0),
      output_tokens: Math.max(current.output_tokens - (previous?.output_tokens ?? 0), 0),
      reasoning_output_tokens: Math.max(current.reasoning_output_tokens - (previous?.reasoning_output_tokens ?? 0), 0),
      total_tokens: Math.max(current.total_tokens - (previous?.total_tokens ?? 0), 0),
    };
  }

  private extractModel(value: unknown): string | undefined {
    const record = this.asRecord(value);
    if (!record) {
      return undefined;
    }

    const info = this.asRecord(record.info);
    const directCandidates = [
      info?.model,
      info?.model_name,
      record.model,
    ];

    for (const candidate of directCandidates) {
      const model = this.asNonEmptyString(candidate);
      if (model) {
        return model;
      }
    }

    const metadata = this.asRecord(info?.metadata ?? record.metadata);
    return this.asNonEmptyString(metadata?.model);
  }

  private detectProvider(model?: string): "openai" | "anthropic" | "unknown" | undefined {
    if (!model) {
      return undefined;
    }

    const normalized = model.toLowerCase();
    if (normalized.includes("claude")) {
      return "anthropic";
    }
    if (normalized.includes("gpt") || normalized.includes("o1") || normalized.includes("o3") || normalized.includes("codex")) {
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
      reasoningTokens: tokens.reasoningTokens || undefined,
      totalTokens,
    };
  }
}

export function createCodexAdapter(): CodexAdapter {
  return new CodexAdapter();
}
