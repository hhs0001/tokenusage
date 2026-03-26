/**
 * Deduplication stage for the scan flow.
 *
 * This module implements the explicit dedupe stage in the architecture:
 * discover -> parse -> normalize -> dedupe
 *
 * Deduplication happens at two levels:
 * 1. Local: Track previously-sent session IDs in local config to avoid re-processing
 * 2. Remote: Backend enforces deduplication by userId + sourceApp + sourceSessionId
 *
 * This module provides local deduplication to optimize bandwidth and provide
 * immediate feedback to users about which sessions are new vs already synced.
 */

import type { NormalizedSessionPayload, SourceApp } from "@tokenusage/backend/contract";
import { getLocalDb } from "./localDb";

/**
 * Sync state tracking which sessions have been sent.
 */
export interface SyncState {
  /** Map of sourceApp -> Set of sourceSessionIds that have been sent */
  sentSessions: Record<string, string[]>;
  /** Last sync timestamp per source */
  lastSyncBySource: Record<string, number>;
  /** Version for migrations */
  version: number;
}

const CURRENT_SYNC_STATE_VERSION = 1;

/**
 * Load the sync state from disk.
 */
export function loadSyncState(): SyncState {
  try {
    const db = getLocalDb();
    const rows = db.query(
      "SELECT source_app, source_session_id, sent_at FROM sent_sessions ORDER BY source_app, source_session_id"
    ).all() as Array<{
      source_app: string;
      source_session_id: string;
      sent_at: number;
    }>;

    const state: SyncState = {
      sentSessions: {},
      lastSyncBySource: {},
      version: CURRENT_SYNC_STATE_VERSION,
    };

    for (const row of rows) {
      if (!state.sentSessions[row.source_app]) {
        state.sentSessions[row.source_app] = [];
      }
      state.sentSessions[row.source_app]!.push(row.source_session_id);

      const currentLastSync = state.lastSyncBySource[row.source_app] ?? 0;
      if (row.sent_at > currentLastSync) {
        state.lastSyncBySource[row.source_app] = row.sent_at;
      }
    }

    if (state.version !== CURRENT_SYNC_STATE_VERSION) {
      return migrateSyncState(state);
    }

    return state;
  } catch {
    return {
      sentSessions: {},
      lastSyncBySource: {},
      version: CURRENT_SYNC_STATE_VERSION,
    };
  }
}

/**
 * Save the sync state to disk.
 */
export function saveSyncState(state: SyncState): void {
  const db = getLocalDb();
  const save = db.transaction((input: SyncState) => {
    db.run("DELETE FROM sent_sessions");

    const insert = db.prepare(
      "INSERT INTO sent_sessions (source_app, source_session_id, sent_at) VALUES ($sourceApp, $sourceSessionId, $sentAt)"
    );

    for (const [sourceApp, sessionIds] of Object.entries(input.sentSessions)) {
      const sentAt = input.lastSyncBySource[sourceApp] ?? Date.now();
      for (const sourceSessionId of sessionIds) {
        insert.run({
          sourceApp,
          sourceSessionId,
          sentAt,
        });
      }
    }
  });

  save(migrateSyncState(state));
}

/**
 * Migrate sync state to current version.
 */
function migrateSyncState(state: SyncState): SyncState {
  // Currently only version 1, but handle future migrations
  return {
    ...state,
    version: CURRENT_SYNC_STATE_VERSION,
  };
}

/**
 * Result of the dedupe operation.
 */
export interface DedupeResult {
  /** Sessions that are new (not previously sent) */
  newSessions: NormalizedSessionPayload[];
  /** Sessions that were already sent (skipped) */
  duplicateSessions: NormalizedSessionPayload[];
  /** Total sessions before dedupe */
  totalInput: number;
  /** Sync state used for deduplication */
  syncState: SyncState;
}

/**
 * Deduplicate sessions against the local sync state.
 * 
 * This is the explicit dedupe stage in the scan flow architecture:
 * discover -> parse -> normalize -> dedupe
 * 
 * @param sessions Normalized sessions to deduplicate
 * @param syncState Optional sync state (loads from disk if not provided)
 * @returns DedupeResult with new and duplicate sessions
 */
export function dedupeSessions(
  sessions: NormalizedSessionPayload[],
  syncState?: SyncState
): DedupeResult {
  const state = syncState ?? loadSyncState();
  
  const newSessions: NormalizedSessionPayload[] = [];
  const duplicateSessions: NormalizedSessionPayload[] = [];
  
  for (const session of sessions) {
    const sourceApp = session.sourceApp;
    const sessionId = session.sourceSessionId;
    
    // Get the set of sent sessions for this source
    const sentForSource = state.sentSessions[sourceApp] ?? [];
    
    if (sentForSource.includes(sessionId)) {
      duplicateSessions.push(session);
    } else {
      newSessions.push(session);
    }
  }
  
  return {
    newSessions,
    duplicateSessions,
    totalInput: sessions.length,
    syncState: state,
  };
}

/**
 * Mark sessions as sent in the sync state.
 * 
 * Call this after successful ingestion to update local tracking.
 */
export function markSessionsSent(
  sessions: NormalizedSessionPayload[],
  syncState?: SyncState
): SyncState {
  const state = syncState ?? loadSyncState();
  const db = getLocalDb();
  const now = Date.now();
  
  const mark = db.transaction((items: NormalizedSessionPayload[]) => {
    const insert = db.prepare(
      "INSERT OR IGNORE INTO sent_sessions (source_app, source_session_id, sent_at) VALUES ($sourceApp, $sourceSessionId, $sentAt)"
    );

    for (const session of items) {
      const sourceApp = session.sourceApp;
      const sessionId = session.sourceSessionId;

      if (!state.sentSessions[sourceApp]) {
        state.sentSessions[sourceApp] = [];
      }

      if (!state.sentSessions[sourceApp]!.includes(sessionId)) {
        state.sentSessions[sourceApp]!.push(sessionId);
      }

      state.lastSyncBySource[sourceApp] = now;

      insert.run({
        sourceApp,
        sourceSessionId: sessionId,
        sentAt: now,
      });
    }
  });

  mark(sessions);
  return state;
}

/**
 * Clear sync state (e.g., when clearing config).
 */
export function clearSyncState(): void {
  try {
    getLocalDb().run("DELETE FROM sent_sessions");
  } catch {
    // Ignore missing or corrupted local state during cleanup.
  }
}

/**
 * Get stats about sync state.
 */
export function getSyncStats(): {
  totalSessions: number;
  bySource: Record<string, number>;
  lastSyncBySource: Record<string, Date | null>;
} {
  const state = loadSyncState();
  
  const bySource: Record<string, number> = {};
  let totalSessions = 0;
  
  for (const [source, sessions] of Object.entries(state.sentSessions)) {
    bySource[source] = sessions.length;
    totalSessions += sessions.length;
  }
  
  const lastSyncBySource: Record<string, Date | null> = {};
  for (const [source, timestamp] of Object.entries(state.lastSyncBySource)) {
    lastSyncBySource[source] = new Date(timestamp);
  }
  
  return {
    totalSessions,
    bySource,
    lastSyncBySource,
  };
}

/**
 * Check if a specific session has been sent.
 */
export function isSessionSent(
  sourceApp: SourceApp,
  sourceSessionId: string,
  syncState?: SyncState
): boolean {
  const state = syncState ?? loadSyncState();
  const sentForSource = state.sentSessions[sourceApp] ?? [];
  return sentForSource.includes(sourceSessionId);
}
