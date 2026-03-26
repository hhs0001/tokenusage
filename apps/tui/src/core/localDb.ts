/**
 * Shared local SQLite storage for CLI/TUI state.
 */

import { Database } from "bun:sqlite";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const STORAGE_DIR = ".tokenusage";
const STORAGE_FILE = "state.sqlite";

let cachedDb: Database | null = null;
let cachedPath: string | null = null;

export function getStorageDir(): string {
  return path.join(os.homedir(), STORAGE_DIR);
}

export function getStoragePath(): string {
  return path.join(getStorageDir(), STORAGE_FILE);
}

function ensureStorageDir(): void {
  const dir = getStorageDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function initializeSchema(db: Database): void {
  db.run("PRAGMA journal_mode = WAL;");
  db.run("PRAGMA foreign_keys = ON;");
  db.run(`
    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sent_sessions (
      source_app TEXT NOT NULL,
      source_session_id TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      PRIMARY KEY (source_app, source_session_id)
    );

    CREATE TABLE IF NOT EXISTS session_parse_cache (
      source_app TEXT NOT NULL,
      source_session_id TEXT NOT NULL,
      source_path TEXT NOT NULL,
      file_modified_at INTEGER NOT NULL,
      file_size INTEGER NOT NULL,
      parse_result_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (source_app, source_session_id, source_path)
    );

    CREATE INDEX IF NOT EXISTS idx_sent_sessions_source_app
      ON sent_sessions (source_app);

    CREATE INDEX IF NOT EXISTS idx_sent_sessions_sent_at
      ON sent_sessions (sent_at);

    CREATE INDEX IF NOT EXISTS idx_session_parse_cache_lookup
      ON session_parse_cache (source_app, source_path, file_modified_at, file_size);
  `);
}

export function getLocalDb(): Database {
  const storagePath = getStoragePath();

  if (cachedDb && cachedPath === storagePath) {
    return cachedDb;
  }

  if (cachedDb) {
    cachedDb.close(false);
    cachedDb = null;
    cachedPath = null;
  }

  ensureStorageDir();

  const db = new Database(storagePath, {
    create: true,
    strict: true,
  });

  initializeSchema(db);

  cachedDb = db;
  cachedPath = storagePath;

  return db;
}

export function closeLocalDb(): void {
  if (cachedDb) {
    cachedDb.close(false);
    cachedDb = null;
    cachedPath = null;
  }
}
