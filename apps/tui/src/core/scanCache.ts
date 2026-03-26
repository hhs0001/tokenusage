import type { ParseResult, DiscoveredSession, SourceApp } from "./types";
import { getLocalDb } from "./localDb";

interface CachedParseRow {
  parse_result_json: string;
}

export function getCachedParseResult(
  sourceApp: SourceApp,
  session: DiscoveredSession
): ParseResult | null {
  try {
    const db = getLocalDb();
    const row = db.query(
      `SELECT parse_result_json
       FROM session_parse_cache
       WHERE source_app = $sourceApp
         AND source_session_id = $sourceSessionId
         AND source_path = $sourcePath
         AND file_modified_at = $modifiedAt
         AND file_size = $fileSize`
    ).get({
      sourceApp,
      sourceSessionId: session.sourceSessionId,
      sourcePath: session.sourcePath,
      modifiedAt: session.modifiedAt,
      fileSize: session.size,
    }) as CachedParseRow | null;

    if (!row) {
      return null;
    }

    return JSON.parse(row.parse_result_json) as ParseResult;
  } catch {
    return null;
  }
}

export function saveCachedParseResult(
  sourceApp: SourceApp,
  session: DiscoveredSession,
  parseResult: ParseResult
): void {
  const db = getLocalDb();
  db.query(
    `INSERT OR REPLACE INTO session_parse_cache (
      source_app,
      source_session_id,
      source_path,
      file_modified_at,
      file_size,
      parse_result_json,
      updated_at
    ) VALUES (
      $sourceApp,
      $sourceSessionId,
      $sourcePath,
      $modifiedAt,
      $fileSize,
      $parseResultJson,
      $updatedAt
    )`
  ).run({
    sourceApp,
    sourceSessionId: session.sourceSessionId,
    sourcePath: session.sourcePath,
    modifiedAt: session.modifiedAt,
    fileSize: session.size,
    parseResultJson: JSON.stringify(parseResult),
    updatedAt: Date.now(),
  });
}

export function clearScanCache(): void {
  try {
    getLocalDb().run("DELETE FROM session_parse_cache");
  } catch {
    // Ignore missing or corrupted local state during cleanup.
  }
}

