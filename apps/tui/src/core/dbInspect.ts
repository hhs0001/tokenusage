import { getLocalDb, getStoragePath } from "./localDb";
import { redactApiKey } from "./config";

const DEFAULT_SAMPLE_LIMIT = 5;
const DEFAULT_MAX_VALUE_LENGTH = 120;

export interface LocalDbInspectionRow {
  [key: string]: string | number | boolean | null;
}

export interface LocalDbInspectionTable {
  name: string;
  rowCount: number;
  columns: string[];
  sampleRows: LocalDbInspectionRow[];
}

export interface LocalDbInspection {
  storagePath: string;
  tables: LocalDbInspectionTable[];
}

export interface InspectLocalDbOptions {
  table?: string;
  sampleLimit?: number;
  maxValueLength?: number;
}

const KNOWN_TABLES = ["config", "sent_sessions", "session_parse_cache"] as const;

export function inspectLocalDb(
  options: InspectLocalDbOptions = {}
): LocalDbInspection {
  const sampleLimit = clamp(options.sampleLimit ?? DEFAULT_SAMPLE_LIMIT, 1, 50);
  const maxValueLength = clamp(
    options.maxValueLength ?? DEFAULT_MAX_VALUE_LENGTH,
    16,
    500
  );
  const db = getLocalDb();
  const tableNames = options.table ? [normalizeTableName(options.table)] : [...KNOWN_TABLES];

  const tables = tableNames.map((tableName) =>
    inspectTable(db, tableName, sampleLimit, maxValueLength)
  );

  return {
    storagePath: getStoragePath(),
    tables,
  };
}

function inspectTable(
  db: ReturnType<typeof getLocalDb>,
  tableName: string,
  sampleLimit: number,
  maxValueLength: number
): LocalDbInspectionTable {
  const rowCountResult = db
    .query(`SELECT COUNT(*) AS count FROM ${escapeIdentifier(tableName)}`)
    .get() as { count: number } | null;
  const columns = getTableColumns(db, tableName);
  const orderBy = getTableOrderBy(tableName, columns);
  const rows = db
    .query(
      `SELECT * FROM ${escapeIdentifier(tableName)} ${orderBy} LIMIT ${sampleLimit}`
    )
    .all() as Record<string, unknown>[];

  return {
    name: tableName,
    rowCount: rowCountResult?.count ?? 0,
    columns,
    sampleRows: rows.map((row) => sanitizeRow(tableName, row, maxValueLength)),
  };
}

function getTableColumns(
  db: ReturnType<typeof getLocalDb>,
  tableName: string
): string[] {
  const rows = db
    .query(`PRAGMA table_info(${escapeIdentifier(tableName)})`)
    .all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

function getTableOrderBy(tableName: string, columns: string[]): string {
  if (tableName === "config" && columns.includes("updated_at")) {
    return "ORDER BY updated_at DESC, key ASC";
  }
  if (tableName === "sent_sessions" && columns.includes("sent_at")) {
    return "ORDER BY sent_at DESC, source_app ASC, source_session_id ASC";
  }
  if (tableName === "session_parse_cache" && columns.includes("updated_at")) {
    return "ORDER BY updated_at DESC, source_app ASC, source_session_id ASC";
  }
  return "";
}

function sanitizeRow(
  tableName: string,
  row: Record<string, unknown>,
  maxValueLength: number
): LocalDbInspectionRow {
  const sanitized: LocalDbInspectionRow = {};
  const configKey =
    tableName === "config" && typeof row.key === "string" ? row.key : undefined;

  for (const [key, value] of Object.entries(row)) {
    sanitized[key] = sanitizeValue(
      tableName,
      key,
      value,
      maxValueLength,
      configKey
    );
  }

  return sanitized;
}

function sanitizeValue(
  tableName: string,
  key: string,
  value: unknown,
  maxValueLength: number,
  configKey?: string
): string | number | boolean | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (typeof value !== "string") {
    return truncate(JSON.stringify(value), maxValueLength);
  }

  if (tableName === "config" && key === "value") {
    return redactConfigValue(configKey, value, maxValueLength);
  }

  if (key === "parse_result_json") {
    return summarizeJson(value, maxValueLength);
  }

  return truncate(value, maxValueLength);
}

function redactConfigValue(
  configKey: string | undefined,
  value: string,
  maxValueLength: number
): string {
  if (configKey === "apiKey" || value.startsWith("tu_live_")) {
    return redactApiKey(value);
  }

  return truncate(value, maxValueLength);
}

function summarizeJson(value: string, maxValueLength: number): string {
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    const summary: Record<string, unknown> = {};

    for (const key of ["success", "sourceSessionId", "error"]) {
      if (key in parsed) {
        summary[key] = parsed[key];
      }
    }

    if ("session" in parsed && parsed.session && typeof parsed.session === "object") {
      const session = parsed.session as Record<string, unknown>;
      summary.session = {
        model: session.model,
        provider: session.provider,
        project: session.project,
      };
    }

    return truncate(JSON.stringify(summary), maxValueLength);
  } catch {
    return truncate(value, maxValueLength);
  }
}

function truncate(value: string, maxValueLength: number): string {
  if (value.length <= maxValueLength) {
    return value;
  }

  return `${value.slice(0, maxValueLength - 3)}...`;
}

function escapeIdentifier(identifier: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(identifier)) {
    throw new Error(`Unsupported table name: ${identifier}`);
  }

  return `"${identifier}"`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeTableName(tableName: string): string {
  const normalized = tableName.trim().toLowerCase();

  if (!KNOWN_TABLES.includes(normalized as (typeof KNOWN_TABLES)[number])) {
    throw new Error(
      `Unknown local DB table: ${tableName}. Available: ${KNOWN_TABLES.join(", ")}`
    );
  }

  return normalized;
}
