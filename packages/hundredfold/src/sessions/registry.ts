import { removeHeldFolders } from "./held/folder.js";
import { closeHoldsOf, isHeldSession, recordHold, type HeldGrant } from './held/held-sessions.js';
import { copyFileChats } from './file-chats.js';
import { heldGrantForEmployee } from './held/standing.js';
import { parseBlocksColumn, parseMetaColumn, rowToMessage, type MessageRow, type MessageMedia, type SessionMessage, type MessagePage, type MessagePageOptions } from './message-row.js';
export type { MessageMedia, SessionMessage, MessagePage, MessagePageOptions } from './message-row.js';
import { markDelivery } from "../calendar/privacy/marks.js";
import { peopleOfDelivery, recordWriters } from "../calendar/privacy/people-writes.js";
import { startPeople } from "../calendar/privacy/session-people.js";
import { chatsOf, isChatToken, startChats } from "../calendar/privacy/session-chats.js";
import { markPersonalEmployeeSession } from "../calendar/privacy/personal-employee-marks.js";
import type { AccountPick } from "../shared/fallback-chain-wire.js";
import { CALLBACK_DELIVERY_SELECT } from "./callback-delivery-query.js";
import { pendingCompletionBatch } from "./completion-batching.js";
import { LOST_CONVERSATION_META_KEY, withoutCatchUpMarkers } from "./sync-markers.js";
import { isClaudeAccount } from "../shared/engine-account.js";
import { metaWithRemoteAccountPin, type RemoteAccountPin } from "./remote-account-pin.js";
import { legacyThreadRef, threadSlot, withLegacySlotMoved, withoutAccountOverride } from "./session-account.js";
export { coalescePendingParentCompletionQueueItems } from "./completion-batching.js";
import { filesDispatchPayload } from './queue-dispatch.js';
export { shouldHoldParentCompletionQueueDispatch, listReleasableParentCompletionQueuesForSource } from "./completion-drain.js";
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '../shared/logger.js';
import { mergeToolDetail, type ToolDetail } from '../shared/tool-detail.js';
import { deleteOrphanedToolDetails } from './tool-details.js';
import { initDb } from '../shared/db.js';
import { recordEngineSpend } from './engine-spend.js';
import { recordTurnUsage } from './usage-ledger.js';
import { isCurrentCostMark, recordCostMark } from './cost-marks.js';
import { stripControlChars } from '../shared/sanitize.js';
import { AUTO_COMPACT_BUDGET_HOLD_KEY } from '../shared/auto-compact-config.js';
import { DROP_RELAY_FTS, getMeta, setMeta, runImmediateMigrationWithRetry, canonicalCallbackIdentityText, canonicalSessionDeliveryIdentity, sessionDeliveryFromRow, validateSessionDeliveryIdentity, type SessionDeliveryRow } from './migrate.js';
import { parseTodoId } from '../work-items/id.js';
import { toWorkItemLinkRole } from '../work-items/link-role.js';
import { scopedDepartmentOf } from '../work-items/department-scope.js';
import { TODO_ANCESTRY_CTE_SQL, TODO_DETACHED_DELIVERY_REASON, TODO_SESSION_TAG_DELIVERY_KIND } from '../work-items/todo-detachments-schema.js';
import { storedFallbackMode, storedFallbackTarget, type SessionFallbackMode, type StoredFallbackTarget } from '../shared/session-fallback-config.js';
import type { ChatBlock, ChatBlockEnvelope, EngineResult, EngineSessionRef, EngineSessionRefs, JsonObject, ReplyContext, Session, SessionAttemptOutcome, SessionDelivery, SessionDeliveryIdentity, SessionDeliveryPayload, SessionAttemptInterruptionCause } from '../shared/types.js';
import { blockFallbackText, mergeBlock, validateBlockEnvelope } from '../shared/blocks.js';
import { ptySnapshotStore } from '../engines/pty-snapshot.js';
import { withoutSideSessionMeta } from '../apps/side-session-meta.js';
import { isLegacyWorkflowPhaseRow, isLegacyWorkflowPhaseSession, LEGACY_WORKFLOW_PHASE_SQL } from './legacy-workflow-phase.js';
import { clearSessionStopped, stoppedMarkerKey } from './stopped-marker.js';
import { NOT_TERMINAL_SQL } from '../terminals/session.js';
import { agentReadableContent, readFullMessageMeta, type FullMessageFields } from '../shared/full-message.js';
import { pausedAtMetaSql, pausedAtParam } from './pause-notice.js';

export const RESTART_ACK_META_KEY = "restartAcknowledgedAt";
/** Stamped on a session the gateway itself interrupted, so the next boot can tell it apart from one that was already idle. Consumed in sessions/restart-resume.ts. */
export const RESTART_RESUME_META_KEY = "restartInterruptedAt";
/** Why a session carrying RESTART_RESUME_META_KEY is owed a nudge, when it is not the default
 *  (a turn the restart cut short). Consumed with the mark. */
export const RESTART_RESUME_REASON_META_KEY = "restartResumeReason";
/** When a restart-requesting session was nudged back after its own restarts, newest last, pruned to
 *  the loop-guard window. Kept, not consumed: it is what the restart-loop guard reads the next time
 *  the same session asks for a restart. */
export const RESTART_REQUESTER_NUDGES_META_KEY = "restartRequesterNudges";
/** The restart-loop guard: a session already nudged back RESTART_REQUESTER_LOOP_GUARD_NUDGES times
 *  within RESTART_REQUESTER_LOOP_GUARD_MS gets the passive notice only for its next request. One
 *  strike would orphan the ordinary deploy → verify fails → fix → redeploy, which is the very
 * session is about; this bounds a session answering every nudge with a restart to three
 *  restarts in half an hour instead. */
export const RESTART_REQUESTER_LOOP_GUARD_NUDGES = 2;
export const RESTART_REQUESTER_LOOP_GUARD_MS = 30 * 60_000;
/** An acknowledgement older than this at boot belongs to a restart that never happened (the helper
 *  failed and some later restart found the marker), so it gets the notice but not a nudge. */
export const RESTART_REQUESTER_MAX_AGE_MS = 30 * 60_000;
export const GATEWAY_RESTARTED_MESSAGE = "Gateway restarted successfully.";

function parseJsonObject(value: unknown, label?: string): JsonObject | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value) as JsonObject;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    // Degrade without crashing, but say so: a silently lost reply_context reads as a cryptic "no target".
    logger.warn(`registry: dropped corrupt JSON in ${label ?? 'session field'}`);
    return null;
  }
}

function parseEngineSessions(value: unknown): EngineSessionRefs | null {
  const parsed = parseJsonObject(value, 'engine_sessions');
  if (!parsed) return null;

  const refs: EngineSessionRefs = {};
  for (const [engine, raw] of Object.entries(parsed)) {
    if (!engine || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    const ref: EngineSessionRef = {};
    if (typeof obj.id === 'string' && obj.id.trim()) ref.id = obj.id;
    if (typeof obj.model === 'string' && obj.model.trim()) ref.model = obj.model;
    if (typeof obj.effortLevel === 'string' && obj.effortLevel.trim()) ref.effortLevel = obj.effortLevel;
    if (typeof obj.lastSyncedAt === 'string' && obj.lastSyncedAt.trim()) ref.lastSyncedAt = obj.lastSyncedAt;
    if (typeof obj.platformContextFingerprint === 'string' && obj.platformContextFingerprint.trim()) ref.platformContextFingerprint = obj.platformContextFingerprint;
    if (Object.keys(ref).length > 0) refs[engine] = ref;
  }
  return Object.keys(refs).length > 0 ? refs : null;
}

function cleanEngineSessionRef(ref: EngineSessionRef): EngineSessionRef {
  const cleaned: EngineSessionRef = {};
  if (ref.id?.trim()) cleaned.id = ref.id;
  if (ref.model?.trim()) cleaned.model = ref.model;
  if (ref.effortLevel?.trim()) cleaned.effortLevel = ref.effortLevel;
  if (ref.lastSyncedAt?.trim()) cleaned.lastSyncedAt = ref.lastSyncedAt;
  if (ref.platformContextFingerprint?.trim()) cleaned.platformContextFingerprint = ref.platformContextFingerprint;
  return cleaned;
}

function cleanEngineSessionRefs(refs: EngineSessionRefs | null | undefined): EngineSessionRefs | null {
  if (!refs || typeof refs !== 'object') return null;
  const cleaned: EngineSessionRefs = {};
  for (const [engine, ref] of Object.entries(refs)) {
    if (!engine || !ref || typeof ref !== 'object' || Array.isArray(ref)) continue;
    const next = cleanEngineSessionRef(ref);
    if (Object.keys(next).length > 0) cleaned[engine] = next;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function rowToSession(row: Record<string, unknown>): Session {
  const replyContext = parseJsonObject(row.reply_context, 'reply_context');
  const transportMeta = parseJsonObject(row.transport_meta, 'transport_meta');
  const engineSessions = parseEngineSessions(row.engine_sessions);
  const sessionKey = ((row.session_key as string) || (row.source_ref as string));
  const connector = (row.connector as string) ?? (row.source as string) ?? null;
  return {
    id: row.id as string,
    engine: row.engine as string,
    engineSessionId: (row.engine_session_id as string) ?? null,
    engineSessions,
    source: row.source as string,
    sourceRef: row.source_ref as string,
    connector,
    sessionKey,
    workItemId: (row.work_item_id as string) ?? null,
    workItemRole: (row.work_item_role as string) ? toWorkItemLinkRole(row.work_item_role) : null,
    replyContext: replyContext as ReplyContext | null,
    messageId: (row.message_id as string) ?? null,
    transportMeta,
    employee: (row.employee as string) ?? null,
    model: (row.model as string) ?? null,
    title: (row.title as string) ?? null,
    titleSource: row.title_source === 'generated' || row.title_source === 'manual' ? row.title_source : null,
    promptExcerpt: (row.prompt_excerpt as string) ?? null,
    archivedAt: (row.archived_at as string) ?? null,
    parentSessionId: (row.parent_session_id as string) ?? null,
    scopeDepartment: (row.scope_department as string) ?? null,
    userId: (row.user_id as string) ?? null,
    effortLevel: (row.effort_level as string) ?? null,
    fallbackMode: storedFallbackMode(row.fallback_mode),
    fallbackTarget: storedFallbackTarget(row.fallback_target),
    claudeConfigDir: (row.claude_config_dir as string) ?? null,
    status: row.status as Session['status'],
    attemptOutcome: (row.attempt_outcome as SessionAttemptOutcome) ?? null,
    attemptToken: (row.attempt_token as string) ?? null,
    attemptTerminalVersion: (row.attempt_terminal_version as number) ?? 0,
    attemptTurn: (row.attempt_turn as number) ?? 0,
    attemptInterruptionCause: (row.attempt_interruption_cause as SessionAttemptInterruptionCause) ?? null,
    attemptInterruptionTurn: (row.attempt_interruption_turn as number) ?? null,
    attemptOperatorTurn: row.attempt_operator_turn === 1,
    totalCost: (row.total_cost as number) ?? 0,
    totalTurns: (row.total_turns as number) ?? 0,
    lastContextTokens: (row.last_context_tokens as number) ?? null,
    createdAt: row.created_at as string,
    lastActivity: row.last_activity as string,
    lastError: (row.last_error as string) ?? null,
  };
}

const FTS_BACKFILL_CHUNK = 1000;

/**
 * Seed one chunk of pre-existing user/assistant rows into the FTS index, in a
 * single transaction. Resumable: progress is persisted in `meta.fts_backfill_rowid`
 * so a mid-backfill restart picks up where it left off. Returns true once there is
 * no more work (and stamps `fts_backfill_done`).
 */
function ftsBackfillStep(database: Database.Database, chunkSize = FTS_BACKFILL_CHUNK): boolean {
  if (getMeta(database, 'fts_backfill_done') === '1') return true;
  // IMMEDIATE: read the progress and write the chunk under one write lock, so a second process draining
  // the same file, or one disabling FTS, cannot interleave between the two.
  return database.transaction((): boolean => {
    if (getMeta(database, 'fts_backfill_done') === '1') return true;
    const maxMeta = getMeta(database, 'fts_backfill_max');
    // Boot always pins the watermark, so a missing one means the index was dropped under us (another
    // process disabled FTS). Stop without stamping done: the next boot pins a fresh watermark and rebuilds.
    if (maxMeta === null) return true;
    const max = Number(maxMeta);
    const progress = Number(getMeta(database, 'fts_backfill_rowid') ?? '0');
    if (progress >= max) {
      setMeta(database, 'fts_backfill_done', '1');
      return true;
    }
    const rows = database
      .prepare(
        `SELECT rowid, content FROM messages
         WHERE role IN ('user','assistant') AND rowid > ? AND rowid <= ?
         ORDER BY rowid ASC LIMIT ?`,
      )
      .all(progress, max, chunkSize) as Array<{ rowid: number; content: string }>;
    if (rows.length === 0) {
      // No indexable rows left in (progress, max]: done.
      setMeta(database, 'fts_backfill_done', '1');
      return true;
    }
    const insert = database.prepare('INSERT INTO messages_fts(rowid, content) VALUES (?, ?)');
    for (const r of rows) insert.run(r.rowid, r.content);
    const lastRowid = rows[rows.length - 1].rowid;
    setMeta(database, 'fts_backfill_rowid', String(lastRowid));
    if (lastRowid >= max) {
      setMeta(database, 'fts_backfill_done', '1');
      return true;
    }
    return false;
  }).immediate();
}

// Relay bodies are up to 16,000 chars each, so their backfill walks a narrow rowid window per
// transaction rather than a fixed row count, bounding the bytes one transaction tokenizes and the
// time it holds the write lock.
const RELAY_FTS_BACKFILL_SPAN = 200;

/**
 * Seed one rowid window of pre-existing relay bodies (see migrateRelayFts) into relay_messages_fts, in one
 * transaction. Resumable through `meta.relay_fts_backfill_rowid`; only rows at or below the watermark are
 * touched, the insert trigger owns the rest. Returns true once the window reaches the watermark.
 */
export function relayFtsBackfillStep(database: Database.Database, span = RELAY_FTS_BACKFILL_SPAN): boolean {
  if (getMeta(database, 'relay_fts_backfill_done') === '1') return true;
  // IMMEDIATE: another process may be draining the same database (every process that opens it can schedule
  // the backfill), and two windows over the same rowids would index a row twice.
  return database.transaction((): boolean => {
    if (getMeta(database, 'relay_fts_backfill_done') === '1') return true;
    const maxMeta = getMeta(database, 'relay_fts_backfill_max');
    // A missing watermark means the index was dropped under us (see ftsBackfillStep): never stamp done.
    if (maxMeta === null) return true;
    const max = Number(maxMeta);
    const progress = Number(getMeta(database, 'relay_fts_backfill_rowid') ?? '0');
    if (progress >= max) {
      setMeta(database, 'relay_fts_backfill_done', '1');
      return true;
    }
    const upper = Math.min(progress + Math.max(1, Math.floor(span)), max);
    const rows = database
      .prepare('SELECT rid, body FROM relay_message_bodies WHERE rid > ? AND rid <= ? ORDER BY rid ASC')
      .all(progress, upper) as Array<{ rid: number; body: string }>;
    const insert = database.prepare('INSERT INTO relay_messages_fts(rowid, body) VALUES (?, ?)');
    for (const r of rows) insert.run(r.rid, r.body);
    setMeta(database, 'relay_fts_backfill_rowid', String(upper));
    if (upper >= max) setMeta(database, 'relay_fts_backfill_done', '1');
    return upper >= max;
  }).immediate();
}

/** One backfill round over both indexes; true once both are complete. */
function ftsBackfillRound(database: Database.Database, chunkSize: number): boolean {
  const messagesDone = ftsBackfillStep(database, chunkSize);
  const relaysDone = relayFtsBackfillStep(database, Math.min(chunkSize, RELAY_FTS_BACKFILL_SPAN));
  return messagesDone && relaysDone;
}

/**
 * Run the FTS backfill to completion synchronously. Exposed for tests and for
 * callers that genuinely want to block; the request path uses
 * `scheduleFtsBackfill` (which yields between chunks) instead.
 */
export function backfillFtsSync(database: Database.Database, chunkSize = FTS_BACKFILL_CHUNK): void {
  while (!ftsBackfillRound(database, chunkSize)) {
    /* keep draining chunks */
  }
}

// False when the FTS boot drain fails: `searchMessages` then returns [] without touching the table.
let ftsAvailable = true;

/** Every backfill progress key, messages and relays. */
const RESET_FTS_PROGRESS_SQL =
  "DELETE FROM meta WHERE key IN ('fts_backfill_done','fts_backfill_rowid','fts_backfill_max','relay_fts_backfill_done','relay_fts_backfill_rowid','relay_fts_backfill_max')";

/**
 * Drop all FTS infrastructure from `database` and reset the backfill progress flags so
 * the NEXT boot retries the migration + backfill from scratch. Sets `ftsAvailable =
 * false` for the lifetime of this process so that `searchMessages` returns [] without
 * hitting the (now-absent) table.
 *
 * Called automatically by `initDb()` when the boot drain throws. Also exported as a
 * seam for tests and for callers that want to explicitly disable FTS (e.g. on detecting
 * external corruption).
 */
export function disableFtsForProcess(database: Database.Database, reason?: unknown): void {
  const msg = reason instanceof Error ? reason.message : reason != null ? String(reason) : 'explicit disable';
  console.error(`[fts] Boot drain failed (${msg}). Disabling FTS for this process — next boot will retry.`);
  // One IMMEDIATE transaction for the drops AND the progress reset. Run apart, another process booting between
  // them would migrateFtsSchema a fresh index, find the stale `*_backfill_max` still present and pin no new
  // watermark; our DELETE would then remove the stale one, the trigger guards would fall back to `rowid > 0`,
  // and the AD/AU triggers would send FTS 'delete' commands for rows that were never indexed (the next delete
  // of an old row throws "database disk image is malformed"). Inside the transaction a peer sees either the old
  // state or the fully disabled one. Already in a caller's transaction: that one gives the same guarantee.
  const disable = (): void => {
    database.exec(`
      DROP TRIGGER IF EXISTS messages_fts_ai;
      DROP TRIGGER IF EXISTS messages_fts_ad;
      DROP TRIGGER IF EXISTS messages_fts_au;
      DROP TABLE IF EXISTS messages_fts;
      ${DROP_RELAY_FTS}
    `);
    try {
      database.prepare(RESET_FTS_PROGRESS_SQL).run();
    } catch {
      // meta table may not exist in edge cases — not a fatal error, and a failed statement leaves the drops intact
    }
  };
  try {
    if (database.inTransaction) disable();
    else runImmediateMigrationWithRetry(database.transaction(disable));
  } catch (dropErr) {
    console.error(`[fts] Failed to drop FTS infrastructure during disable: ${dropErr instanceof Error ? dropErr.message : dropErr}`);
    // Nothing was dropped (the transaction rolled back). Still reset progress so the next boot starts from scratch.
    try {
      database.prepare(RESET_FTS_PROGRESS_SQL).run();
    } catch {
      // as above
    }
  }
  ftsAvailable = false;
}

const ftsBackfillPromises = new WeakMap<Database.Database, Promise<void>>();

/**
 * Kick the one-time FTS backfill off the hot path. startGateway calls this only
 * after listen(); searchMessages calls it as a lazy fallback for library/test
 * consumers. Guarded by the persistent `fts_backfill_done` / `relay_fts_backfill_done` flags and a per-DB
 * in-process promise so concurrent callers share one drain. Each chunk is its own
 * transaction with a `setImmediate` yield in between, so a large historical table
 * is seeded without blocking the event loop.
 */
export function scheduleFtsBackfill(
  database: Database.Database = initDb(),
  chunkSize = FTS_BACKFILL_CHUNK,
): Promise<void> {
  if (!ftsAvailable || (getMeta(database, 'fts_backfill_done') === '1' && getMeta(database, 'relay_fts_backfill_done') === '1')) {
    return Promise.resolve();
  }
  const existing = ftsBackfillPromises.get(database);
  if (existing) return existing;

  const completion = new Promise<void>((resolve) => {
    const pump = (): void => {
      try {
        if (ftsBackfillRound(database, chunkSize)) {
          ftsBackfillPromises.delete(database);
          resolve();
          return;
        }
        setImmediate(pump);
      } catch (err) {
        logger.warn(`FTS backfill failed: ${err instanceof Error ? err.message : err}`);
        disableFtsForProcess(database, err);
        ftsBackfillPromises.delete(database);
        resolve();
      }
    };
    setImmediate(pump);
  });
  ftsBackfillPromises.set(database, completion);
  return completion;
}

export interface MessageSearchResult {
  /** Anchor for getMessageContext — the matched message's id. */
  messageId: string;
  sessionId: string;
  snippet: string;
  role: string;
  timestamp: number;
  /** Owning session's employee/engine (null when the session row is gone). */
  employee: string | null;
  engine: string | null;
}

/** Deterministic AND-composed narrowing for searchMessages (GRS-020a). All
 *  values become bound SQL parameters — never spliced into the statement. */
export interface MessageSearchFilter {
  /** Sessions to leave out: those a private board hides from the caller. */
  excludeIds?: readonly string[];
  sessionId?: string;
  /** Exclude one session's messages (GRS-020a-fix finding 1: the MCP tool
   *  passes the caller's own session here by default, so "search for X" never
   *  returns the caller's own act of searching for X). */
  excludeSessionId?: string;
  /** Case-insensitive equality on the owning session's employee. */
  employee?: string;
  /** Case-insensitive equality on the owning session's engine. */
  engine?: string;
  role?: 'user' | 'assistant';
  /** Only messages of sessions bound to this department (FR-008). */
  scopeDepartment?: string;
  /** Inclusive epoch-ms bounds on the message timestamp. */
  since?: number;
  until?: number;
}

/**
 * Turn arbitrary user text into a safe FTS5 MATCH expression. NUL and other
 * control bytes are stripped first (GRS-020a-fix finding 2: an embedded NUL
 * inside a quoted FTS5 phrase throws "unterminated string" — hostile input must
 * yield a normal result, never an error). Then each whitespace token becomes a
 * double-quoted phrase (any embedded `"` stripped), so FTS5 operators (`*`, `(`,
 * `)`, `-`, `NEAR`, `"`) are treated as literal text and can never throw a
 * syntax error. Space-separated phrases AND together implicitly, so a
 * multi-word query requires all words. Returns '' when nothing indexable remains.
 */
function sanitizeFtsQuery(query: string): string {
  return stripControlChars(query)
    .split(/\s+/)
    .map((tok) => tok.replace(/"/g, ''))
    .filter(Boolean)
    .map((tok) => `"${tok}"`)
    .join(' ');
}

const notAmong = (column: string): string => `${column} NOT IN (SELECT value FROM json_each(?))`;

/** The clause and parameter that leave these sessions out of a query; nothing when there are none. */
const leftOut = (ids: readonly string[] | undefined, column = 'id'): { sql: string; params: string[] } =>
  ids?.length ? { sql: ` AND ${notAmong(column)}`, params: [JSON.stringify(ids)] } : { sql: '', params: [] };

/**
 * Full-text search over user/assistant message bodies and over the bodies of
 * relayed messages and child replies (notifications), newest-first. `snippet`
 * wraps matched terms in «»; results are capped by `limit` (default 50). Triggers
 * the one-time backfill on first call so older history becomes searchable.
 *
 * GRS-020a: optional AND-composed filters, every value a bound parameter. The
 * sessions join is a LEFT JOIN so an orphan message (invariant breach — deleteSession
 * removes both) still surfaces when no session-field filter is passed; an
 * employee/engine equality predicate on a NULL join simply never matches, which is
 * the correct narrowing semantics.
 */
export function searchMessages(query: string, limit = 50, filter?: MessageSearchFilter): MessageSearchResult[] {
  const db = initDb();
  if (!ftsAvailable) return [];
  void scheduleFtsBackfill(db);
  const match = sanitizeFtsQuery(query);
  if (!match) return [];
  const cap = Math.max(1, Math.min(Math.floor(limit) || 50, 200));
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (filter?.sessionId) {
    conditions.push('m.session_id = ?');
    values.push(filter.sessionId);
  }
  if (filter?.excludeSessionId) {
    conditions.push('m.session_id != ?');
    values.push(filter.excludeSessionId);
  }
  if (filter?.role) {
    conditions.push('m.role = ?');
    values.push(filter.role);
  }
  if (typeof filter?.since === 'number') {
    conditions.push('m.timestamp >= ?');
    values.push(filter.since);
  }
  if (typeof filter?.until === 'number') {
    conditions.push('m.timestamp <= ?');
    values.push(filter.until);
  }
  if (filter?.employee) {
    conditions.push('LOWER(s.employee) = ?');
    values.push(filter.employee.toLowerCase());
  }
  if (filter?.engine) {
    conditions.push('LOWER(s.engine) = ?');
    values.push(filter.engine.toLowerCase());
  }
  if (filter?.scopeDepartment) { conditions.push('s.scope_department = ?'); values.push(filter.scopeDepartment); }
  if (filter?.excludeIds?.length) { conditions.push(notAmong('m.session_id')); values.push(JSON.stringify(filter.excludeIds)); }
  const extra = conditions.length ? ` AND ${conditions.join(' AND ')}` : '';
  // Relayed messages and child replies are found by the body they carry, not their banner. They are
  // notification rows, so a user/assistant role filter leaves them out.
  const withRelays = !filter?.role;
  // Take each branch's newest `cap` hits by rowid first, then build snippets for those rows only:
  // snippet() in the ranking query would run over every match before the LIMIT, and a common word
  // across thousands of long relay bodies made that take seconds while holding the event loop.
  // CROSS JOIN keeps the limited set as the outer loop, so the FTS table is probed by rowid.
  const hitQuery = (table: string): string => `SELECT x.messageId AS messageId,
           x.sessionId AS sessionId,
           snippet(${table}, 0, '«', '»', '…', 12) AS snippet,
           x.role AS role,
           x.timestamp AS timestamp,
           x.employee AS employee,
           x.engine AS engine
         FROM (
           SELECT m.rowid AS r, m.id AS messageId, m.session_id AS sessionId, m.role AS role,
                  m.timestamp AS timestamp, s.employee AS employee, s.engine AS engine
           FROM ${table} f
           JOIN messages m ON m.rowid = f.rowid
           LEFT JOIN sessions s ON s.id = m.session_id
           WHERE f.${table} MATCH ?${extra}
           ORDER BY m.timestamp DESC
           LIMIT ?) x
         CROSS JOIN ${table} ON ${table}.rowid = x.r
         WHERE ${table} MATCH ?`;
  const sql = withRelays
    ? `SELECT * FROM (${hitQuery('messages_fts')} UNION ALL ${hitQuery('relay_messages_fts')}) ORDER BY timestamp DESC LIMIT ?`
    : `SELECT * FROM (${hitQuery('messages_fts')}) ORDER BY timestamp DESC`;
  const branchArgs = [match, ...values, cap, match];
  try {
    return db.prepare(sql).all(...(withRelays ? [...branchArgs, ...branchArgs, cap] : branchArgs)) as MessageSearchResult[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('no such table')) return [];
    throw err;
  }
}

export interface CreateSessionOpts {
  engine: string;
  source: string;
  sourceRef: string;
  connector?: string | null;
  sessionKey?: string;
  replyContext?: ReplyContext | null;
  messageId?: string;
  transportMeta?: JsonObject | null;
  employee?: string | null;
  model?: string;
  title?: string;
  parentSessionId?: string;
  userId?: string | null;
  effortLevel?: string;
  /** The resolved usage-limit mode (sessions/session-fallback.ts); undefined stores NULL, the config default. */
  fallbackMode?: SessionFallbackMode;
  /** The usage-limit fallback a parent passes on (sessions/fallback-target.ts); undefined stores NULL. */
  fallbackTarget?: StoredFallbackTarget;
  /** The declared Claude account's canonical directory the session runs on instead of its employee's own (sessions/primary-profile.ts); undefined stores NULL. */
  claudeConfigDir?: string;
  /** Held sessions only (sessions/held): written in the write that makes the session. */
  held?: HeldGrant;
  /**
   * Optional human-facing excerpt override. When the prompt is scaffolded
   * (e.g. a delegation wraps the operator's ask in a brief + verbatim
   * block), callers pass the original ask here so list UIs don't show
   * scaffold junk. Still flattened/truncated via promptExcerptOf.
   */
  promptExcerpt?: string;
}

function getNextSessionNumber(): number {
  const db = initDb();
  // MAX(rowid) is an O(1) seek (COUNT(*) walks the table) and stays monotonic after deletions.
  const row = db.prepare('SELECT MAX(rowid) as maxRowid FROM sessions').get() as { maxRowid: number | null };
  return (row.maxRowid ?? 0) + 1;
}

function generateTitle(prompt?: string): string {
  const num = getNextSessionNumber();
  if (!prompt) return `#${num}`;
  const cleaned = prompt.replace(/\n/g, ' ').replace(/@\w+/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return `#${num}`;
  const summary = cleaned.slice(0, 30).trim();
  return `#${num} - ${summary}${cleaned.length > 30 ? '...' : ''}`;
}

/** Whitespace-flattened, ≤140-char excerpt of a prompt (undefined when empty). */
export function promptExcerptOf(prompt: string | undefined): string | undefined {
  if (!prompt) return undefined;
  const flat = prompt.replace(/\s+/g, ' ').trim();
  if (!flat) return undefined;
  return flat.length > 140 ? flat.slice(0, 139).trimEnd() + '…' : flat;
}

/** The account a session's parent is attributed to: a child with no account of its own carries its parent's, so a person's whole tree is theirs. A root (cron, hook, workflow) has no parent and stays unattributed. */
function parentUserId(db: Database.Database, parentSessionId: string | undefined): string | null {
  if (!parentSessionId) return null;
  const row = db.prepare('SELECT user_id FROM sessions WHERE id = ?').get(parentSessionId) as { user_id: string | null } | undefined;
  return row?.user_id ?? null;
}

export function createSession(opts: CreateSessionOpts & { prompt?: string; portalName?: string; people?: readonly string[] }): Session {
  const db = initDb();
  const now = new Date().toISOString();
  const id = uuidv4();
  const title = opts.title ?? generateTitle(opts.prompt);
  const promptExcerpt = promptExcerptOf(opts.promptExcerpt) ?? promptExcerptOf(opts.prompt) ?? null;
  const sessionKey = opts.sessionKey ?? opts.sourceRef;
  const connector = opts.connector ?? opts.source;
  const replyContext = opts.replyContext ? JSON.stringify(opts.replyContext) : null;
  const transportMeta = opts.transportMeta ? JSON.stringify(opts.transportMeta) : null;
  // FR-008: a scoped employee's session is bound to its department, once, here, whatever path created it.
  const scopeDepartment = scopedDepartmentOf(opts.employee);
  const userId = opts.userId ?? parentUserId(db, opts.parentSessionId);

  const stmt = db.prepare(`
    INSERT INTO sessions (
      id, engine, source, source_ref, connector, session_key, reply_context, message_id, transport_meta,
      employee, model, title, prompt_excerpt, parent_session_id,
      user_id, effort_level, fallback_mode, fallback_target, claude_config_dir, status, created_at, last_activity, scope_department
    )
    VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, 'idle', ?, ?, ?
    )
  `);
  const write = db.transaction(() => {
    stmt.run(
      id,
      opts.engine,
      opts.source,
      opts.sourceRef,
      connector,
      sessionKey,
      replyContext,
      opts.messageId ?? null,
      transportMeta,
      opts.employee ?? null,
      opts.model ?? null,
      title,
      promptExcerpt,
      opts.parentSessionId ?? null,
      userId,
      opts.effortLevel ?? null,
      opts.fallbackMode ?? null,
      opts.fallbackTarget ? JSON.stringify(opts.fallbackTarget) : null,
      opts.claudeConfigDir ?? null,
      now,
      now,
      scopeDepartment,
    );
    // A person's own employee's chats are readable only by its person and that department from their first moment, whoever started them.
    markPersonalEmployeeSession(db, id, opts.employee);
    // Everybody behind it, in the same write: a way of starting one that names nobody leaves no row, which reaches no personal employee.
    if (opts.people) startPeople(db, id, opts.people, now);
    // The chats behind a parent are behind what it makes, whether or not the start named its people.
    if (opts.parentSessionId) startChats(db, id, chatsOf(db, opts.parentSessionId), now);
    // Held or not is settled by the write that makes the session, so no session exists that is held and does not say so.
    const held = opts.held ?? heldGrantForEmployee(db, opts.employee);
    if (held) recordHold(db, id, held, now);
  });
  write();

  return {
    id,
    engine: opts.engine,
    engineSessionId: null,
    engineSessions: null,
    source: opts.source,
    sourceRef: opts.sourceRef,
    connector,
    sessionKey,
    workItemId: null,
    replyContext: opts.replyContext ?? null,
    messageId: opts.messageId ?? null,
    transportMeta: opts.transportMeta ?? null,
    employee: opts.employee ?? null,
    model: opts.model ?? null,
    title,
    promptExcerpt,
    archivedAt: null,
    parentSessionId: opts.parentSessionId ?? null,
    scopeDepartment,
    userId,
    effortLevel: opts.effortLevel ?? null,
    fallbackMode: opts.fallbackMode ?? null,
    fallbackTarget: opts.fallbackTarget ?? null,
    claudeConfigDir: opts.claudeConfigDir ?? null,
    status: 'idle',
    attemptOutcome: null,
    attemptToken: null,
    attemptTerminalVersion: 0,
    attemptTurn: 0,
    attemptInterruptionCause: null,
    attemptInterruptionTurn: null,
    attemptOperatorTurn: false,
    totalCost: 0,
    totalTurns: 0,
    lastContextTokens: null,
    createdAt: now,
    lastActivity: now,
    lastError: null,
  };
}

/** The sessions whose id starts with `prefix` (hex, at least four characters), newest activity first.
 *  A `~` session tag carries eight characters of an id; the caller refuses a prefix that names several. */
export function listSessionsByIdPrefix(prefix: string, limit = 2, excludeIds?: readonly string[]): Session[] {
  if (!/^[0-9a-f]{4,}$/i.test(prefix)) return [];
  const left = leftOut(excludeIds);
  const rows = initDb()
    .prepare(`SELECT * FROM sessions WHERE id LIKE ?${left.sql} ORDER BY last_activity DESC LIMIT ?`)
    .all(`${prefix.toLowerCase()}%`, ...left.params, limit) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

export function getSession(id: string): Session | undefined {
  const db = initDb();
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToSession(row) : undefined;
}

export function getSessionBySourceRef(sourceRef: string): Session | undefined {
  return getSessionBySessionKey(sourceRef);
}

export function getSessionBySessionKey(sessionKey: string): Session | undefined {
  const db = initDb();
  const row = db.prepare('SELECT * FROM sessions WHERE session_key = ? ORDER BY last_activity DESC LIMIT 1').get(sessionKey) as Record<string, unknown> | undefined;
  return row ? rowToSession(row) : undefined;
}

export interface UpdateSessionFields {
  sessionKey?: string;
  engine?: string;
  engineSessionId?: string | null;
  engineSessions?: EngineSessionRefs | null;
  status?: Session['status'];
  attemptOutcome?: SessionAttemptOutcome | null;
  attemptToken?: string | null;
  attemptTerminalVersion?: number;
  attemptTurn?: number;
  attemptInterruptionCause?: SessionAttemptInterruptionCause | null;
  attemptInterruptionTurn?: number | null;
  attemptOperatorTurn?: boolean;
  model?: string | null;
  effortLevel?: string | null;
  fallbackMode?: SessionFallbackMode | null;
  fallbackTarget?: StoredFallbackTarget | null;
  lastContextTokens?: number | null;
  replyContext?: ReplyContext | null;
  messageId?: string | null;
  transportMeta?: JsonObject | null;
  lastActivity?: string;
  lastError?: string | null;
  title?: string;
  /** Who wrote `title`; absent with a `title` means a person did. */
  titleSource?: 'generated' | 'manual';
  promptExcerpt?: string | null;
  archivedAt?: string | null;
  userId?: string | null;
}

/**
 * Replace a session's title with a generated one, only if nobody has named it since `expectedTitle` was made.
 * One statement, so a rename that lands while the model is thinking is never overwritten. Returns the session
 * when the title was replaced, undefined when it was not (renamed, already generated, or gone).
 */
export function applyGeneratedTitle(id: string, expectedTitle: string, title: string): Session | undefined {
  const result = initDb()
    .prepare(`UPDATE sessions SET title = ?, title_source = 'generated' WHERE id = ? AND title = ? AND title_source IS NULL`)
    .run(title, id, expectedTitle);
  return result.changes > 0 ? getSession(id) : undefined;
}

export function updateSession(id: string, updates: UpdateSessionFields): Session | undefined {
  const db = initDb();
  const sets: string[] = [];
  const values: unknown[] = [];

  if (updates.sessionKey !== undefined) {
    sets.push('session_key = ?');
    values.push(updates.sessionKey);
  }

  if (updates.engine !== undefined) {
    sets.push('engine = ?');
    values.push(updates.engine);
  }
  if (updates.engineSessionId !== undefined) {
    sets.push('engine_session_id = ?');
    values.push(updates.engineSessionId);
  }
  if (updates.engineSessions !== undefined) {
    sets.push('engine_sessions = ?');
    const cleaned = cleanEngineSessionRefs(updates.engineSessions);
    values.push(cleaned ? JSON.stringify(cleaned) : null);
  }
  if (updates.status !== undefined) {
    sets.push('status = ?');
    values.push(updates.status);
  }
  if (updates.attemptOutcome !== undefined) {
    sets.push('attempt_outcome = ?');
    values.push(updates.attemptOutcome);
  } else if (updates.status === 'running' || updates.status === 'waiting') {
    sets.push('attempt_outcome = NULL');
  } else if (updates.status === 'error') {
    sets.push("attempt_outcome = 'failed'");
  } else if (updates.status === 'interrupted') {
    sets.push("attempt_outcome = 'interrupted'");
  }
  if (updates.attemptToken !== undefined) {
    sets.push('attempt_token = ?');
    values.push(updates.attemptToken);
  }
  if (updates.attemptTerminalVersion !== undefined) {
    sets.push('attempt_terminal_version = ?');
    values.push(updates.attemptTerminalVersion);
  } else if (
    (updates.attemptOutcome !== undefined && updates.attemptOutcome !== null)
    || (updates.attemptOutcome === undefined && (updates.status === 'error' || updates.status === 'interrupted'))
  ) {
    sets.push('attempt_terminal_version = attempt_terminal_version + 1');
  }
  if (updates.attemptTurn !== undefined) {
    sets.push('attempt_turn = ?');
    values.push(updates.attemptTurn);
  } else if (
    (updates.attemptOutcome !== undefined && updates.attemptOutcome !== null)
    || (updates.attemptOutcome === undefined && (updates.status === 'error' || updates.status === 'interrupted'))
  ) {
    sets.push('attempt_turn = attempt_turn + 1');
  }
  if (updates.attemptInterruptionCause !== undefined) {
    sets.push('attempt_interruption_cause = ?');
    values.push(updates.attemptInterruptionCause);
  }
  if (updates.attemptInterruptionTurn !== undefined) {
    sets.push('attempt_interruption_turn = ?');
    values.push(updates.attemptInterruptionTurn);
  }
  if (updates.attemptOperatorTurn !== undefined) {
    sets.push('attempt_operator_turn = ?');
    values.push(updates.attemptOperatorTurn ? 1 : 0);
  }
  if (updates.model !== undefined) {
    sets.push('model = ?');
    values.push(updates.model);
  }
  if (updates.effortLevel !== undefined) {
    sets.push('effort_level = ?');
    values.push(updates.effortLevel);
  }
  if (updates.fallbackMode !== undefined) {
    sets.push('fallback_mode = ?');
    values.push(updates.fallbackMode);
  }
  if (updates.fallbackTarget !== undefined) {
    sets.push('fallback_target = ?');
    values.push(updates.fallbackTarget ? JSON.stringify(updates.fallbackTarget) : null);
  }
  if (updates.lastContextTokens !== undefined) {
    sets.push('last_context_tokens = ?');
    values.push(updates.lastContextTokens);
  }
  if (updates.replyContext !== undefined) {
    sets.push('reply_context = ?');
    values.push(updates.replyContext ? JSON.stringify(updates.replyContext) : null);
  }
  if (updates.messageId !== undefined) {
    sets.push('message_id = ?');
    values.push(updates.messageId);
  }
  if (updates.transportMeta !== undefined) {
    sets.push('transport_meta = ?');
    values.push(updates.transportMeta ? JSON.stringify(updates.transportMeta) : null);
  }
  if (updates.lastActivity !== undefined) {
    sets.push('last_activity = ?');
    values.push(updates.lastActivity);
  }
  if (updates.lastError !== undefined) {
    sets.push('last_error = ?');
    values.push(updates.lastError);
  }
  if (updates.promptExcerpt !== undefined) {
    sets.push('prompt_excerpt = ?');
    values.push(updates.promptExcerpt);
  }
  if (updates.title !== undefined) {
    sets.push('title = ?');
    values.push(updates.title);
    // Every write of a title that is not the generator's own is somebody naming the chat: it is theirs from then on.
    sets.push('title_source = ?');
    values.push(updates.titleSource ?? 'manual');
  }
  if (updates.archivedAt !== undefined) {
    sets.push('archived_at = ?');
    values.push(updates.archivedAt);
  }
  if (updates.userId !== undefined) {
    sets.push('user_id = ?');
    values.push(updates.userId);
  }

  if (sets.length === 0) return getSession(id);

  values.push(id);
  db.prepare(`UPDATE sessions SET ${sets.join(', ')} WHERE id = ?`).run(...values);
  // A turn under way, started by whatever path, ends a deliberate stop. Kept here
  // rather than at each start so no runner can leave a stale stop behind it.
  if (updates.status === 'running' || updates.status === 'waiting') clearSessionStopped(id);
  return getSession(id);
}

/** Hide a chat from normal lists without deleting its session, messages, or
 * engine state. Repeated archive requests preserve the original timestamp. */
export function archiveSession(id: string): Session | undefined {
  const db = initDb();
  db.prepare('UPDATE sessions SET archived_at = COALESCE(archived_at, ?) WHERE id = ?')
    .run(new Date().toISOString(), id);
  return getSession(id);
}

/** Restore an archived chat to every normal session list. */
export function unarchiveSession(id: string): Session | undefined {
  const db = initDb();
  db.prepare('UPDATE sessions SET archived_at = NULL WHERE id = ?').run(id);
  return getSession(id);
}

/**
 * Atomically claim the next delegation-completion nudge. The JSON guard and its compare predicate live in one
 * SQLite UPDATE, so two duplicate idle callbacks cannot both observe the same count and both win. The observed
 * count reads 0 for another work item or none and 1 for a guard written before it; a surfaced guard never matches.
 */
export function claimDelegationCompletionNudge(id: string, workItemId: string, sentNudges = 0): Session | undefined {
  const db = initDb();
  const todoId = parseTodoId(workItemId);
  const result = db.prepare(`
    UPDATE sessions
    SET transport_meta = json_set(
      COALESCE(transport_meta, '{}'),
      '$.delegationCompletionContract',
      json_object('workItemId', ?, 'state', 'nudged', 'nudges', ?)
    )
    WHERE id = ?
      AND ? = CASE WHEN COALESCE(json_extract(transport_meta, '$.delegationCompletionContract.workItemId'), '') <> ? THEN 0
        WHEN json_extract(transport_meta, '$.delegationCompletionContract.state') <> 'nudged' THEN -1
        ELSE COALESCE(json_extract(transport_meta, '$.delegationCompletionContract.nudges'), 1) END
  `).run(todoId, sentNudges + 1, id, sentNudges, todoId);
  return result.changes === 1 ? getSession(id) : undefined;
}

/** Atomically consume a previously claimed nudge before surfacing to parent. */
export function markDelegationCompletionSurfaced(id: string, workItemId: string): Session | undefined {
  const db = initDb();
  const todoId = parseTodoId(workItemId);
  const result = db.prepare(`
    UPDATE sessions
    SET transport_meta = json_set(
      COALESCE(transport_meta, '{}'),
      '$.delegationCompletionContract.state',
      'surfaced'
    )
    WHERE id = ?
      AND json_extract(transport_meta, '$.delegationCompletionContract.workItemId') = ?
      AND json_extract(transport_meta, '$.delegationCompletionContract.state') = 'nudged'
  `).run(id, todoId);
  return result.changes === 1 ? getSession(id) : undefined;
}

/** Roll back only the nudge this caller claimed, to the count that preceded it: a failed first nudge leaves no guard, a failed second leaves the first standing. */
export function releaseDelegationCompletionNudge(id: string, workItemId: string, sentNudges = 0): Session | undefined {
  const db = initDb();
  const todoId = parseTodoId(workItemId);
  const result = db.prepare(`
    UPDATE sessions
    SET transport_meta = CASE WHEN ? = 0 THEN json_remove(transport_meta, '$.delegationCompletionContract') ELSE json_set(transport_meta, '$.delegationCompletionContract.nudges', ?) END
    WHERE id = ?
      AND json_extract(transport_meta, '$.delegationCompletionContract.workItemId') = ?
      AND ? = CASE WHEN json_extract(transport_meta, '$.delegationCompletionContract.state') = 'nudged' THEN COALESCE(json_extract(transport_meta, '$.delegationCompletionContract.nudges'), 1) ELSE -1 END
  `).run(sentNudges, sentNudges, id, todoId, sentNudges + 1);
  return result.changes === 1 ? getSession(id) : undefined;
}

/**
 * Atomically clear only the guard observed by the caller. A newer work-item
 * claim wins over a stale operator-cycle reset, and unrelated live metadata is
 * preserved because json_remove executes against the current row.
 */
export function clearDelegationCompletionGuard(id: string, expectedWorkItemId: string): Session | undefined {
  const db = initDb();
  const todoId = parseTodoId(expectedWorkItemId);
  const result = db.prepare(`
    UPDATE sessions
    SET transport_meta = json_remove(transport_meta, '$.delegationCompletionContract')
    WHERE id = ?
      AND json_extract(transport_meta, '$.delegationCompletionContract.workItemId') = ?
  `).run(id, todoId);
  return result.changes === 1 ? getSession(id) : undefined;
}

/**
 * Record that a child explicitly reported UP to its parent via send_to_session
 * during its current attempt. The automatic parent callback for the model turn
 * that made that relay is a duplicate of it, so notifyParentSession suppresses
 * the next callback whose attempt token matches and consumes the marker
 * (consumeChildReportedToParent). The marker is per-attempt: a new turn mints a
 * new token, so it self-expires even if nothing consumes it.
 */
export function recordChildReportedToParent(id: string, attemptToken: string): void {
  const db = initDb();
  db.prepare(`
    UPDATE sessions
    SET transport_meta = json_set(COALESCE(transport_meta, '{}'), '$.reportedToParentAttempt', ?)
    WHERE id = ?
  `).run(attemptToken, id);
}

/** What kind of message from a child the parent last had. */
export type MessageFromChildKind = "child-reply" | "child-error" | "agent-relay";

export interface MessageFromChild extends FullMessageFields {
  kind: MessageFromChildKind;
}

/**
 * The newest message `childId` put in front of `parentId`: the automatic reply
 * callback, its automatic error callback, or its own send_to_session. This is
 * what the parent was last told by that child, for a caller that must not tell
 * it again.
 *
 * "Last told" is the newest of those three, whatever its kind, so a caller can
 * see that the child's last word was an error rather than a reply (`kind`).
 * That is deliberate: the parent heard the error after any earlier reply, so
 * the earlier reply no longer describes the child's state. Lifecycle notices
 * (rate-limited, resumed) are not in the set: they store no body, and they say
 * nothing about what the child answered, so they neither count as told nor
 * move the newest message. The set must stay in step with what the callback
 * writers record (`childNotificationMeta` in callbacks.ts, the relay row).
 *
 * The stored body is clipped for a long message, with the whole one's length
 * and digest beside it. A message whose stored body is exactly `exceptBody` is
 * passed over, so a placeholder the gateway stored in place of a reply is not
 * mistaken for what the child said.
 */
export function lastMessageFromChild(parentId: string, childId: string, exceptBody?: string): MessageFromChild | undefined {
  const db = initDb();
  const row = db.prepare(`
    SELECT meta
    FROM messages
    WHERE session_id = ?
      AND role = 'notification'
      AND ((json_extract(meta, '$.kind') IN ('child-reply', 'child-error') AND json_extract(meta, '$.childSessionId') = ?)
        OR (json_extract(meta, '$.kind') = 'agent-relay' AND json_extract(meta, '$.fromSessionId') = ?))
      AND (? IS NULL OR COALESCE(json_extract(meta, '$.fullMessage'), '') <> ?)
    ORDER BY timestamp DESC, rowid DESC
    LIMIT 1
  `).get(parentId, childId, childId, exceptBody ?? null, exceptBody ?? null) as { meta?: string | null } | undefined;
  const meta = parseMetaColumn(row?.meta ?? null);
  const fields = meta ? readFullMessageMeta(meta) : undefined;
  return meta && fields ? { ...fields, kind: meta["kind"] as MessageFromChildKind } : undefined;
}

/**
 * A child's reply that was held back from its parent because the turn only
 * waited on the child's own background work. Persisted with the session so a
 * restart, which forgets the in-memory background state, can still hand the
 * latest one to the parent instead of losing it.
 */
export interface HeldInterimReply {
  /** Replies held in a row for this Todo, this one included. */
  count: number;
  /** The newest held reply. Older ones are superseded, not queued. */
  text: string;
  at: number;
  workItemId: string;
}

const HELD_INTERIM_REPLY_KEY = "interimRelayHold";

function readHeldInterimReply(db: Database.Database, id: string): HeldInterimReply | undefined {
  const row = db.prepare(`SELECT json_extract(transport_meta, '$.${HELD_INTERIM_REPLY_KEY}') AS held FROM sessions WHERE id = ?`)
    .get(id) as { held?: string | null } | undefined;
  if (!row?.held) return undefined;
  try {
    const held = JSON.parse(row.held) as Partial<HeldInterimReply>;
    return typeof held.text === "string" && typeof held.workItemId === "string"
      ? { count: Number(held.count) || 1, text: held.text, at: Number(held.at) || 0, workItemId: held.workItemId }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Hold one reply, replacing any earlier held one. Returns false once `cap`
 * replies are already held in a row for this Todo, and the caller relays
 * instead. A new Todo starts the count over.
 */
export function holdInterimReply(
  id: string,
  held: Pick<HeldInterimReply, "text" | "workItemId" | "at">,
  cap: number,
): boolean {
  const db = initDb();
  return db.transaction(() => {
    const current = readHeldInterimReply(db, id);
    const count = current && current.workItemId === held.workItemId ? current.count : 0;
    if (count >= cap) return false;
    const record: HeldInterimReply = { ...held, count: count + 1 };
    const result = db.prepare(`
      UPDATE sessions
      SET transport_meta = json_set(COALESCE(transport_meta, '{}'), '$.${HELD_INTERIM_REPLY_KEY}', json(?))
      WHERE id = ?
    `).run(JSON.stringify(record), id);
    return result.changes === 1;
  })();
}

/** Remove and return the held reply, if any: it was relayed, or superseded by a relay. */
export function takeHeldInterimReply(id: string): HeldInterimReply | undefined {
  const db = initDb();
  return db.transaction(() => {
    const held = readHeldInterimReply(db, id);
    if (!held) return undefined;
    db.prepare(`
      UPDATE sessions SET transport_meta = json_remove(transport_meta, '$.${HELD_INTERIM_REPLY_KEY}') WHERE id = ?
    `).run(id);
    return held;
  })();
}

/** Sessions that hold a reply nobody has relayed yet. */
export function listHeldInterimReplySessionIds(): string[] {
  const db = initDb();
  const rows = db.prepare(`
    SELECT id FROM sessions WHERE json_extract(transport_meta, '$.${HELD_INTERIM_REPLY_KEY}') IS NOT NULL
  `).all() as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/**
 * Claim a session's self-compaction slot: at most one per `cooldownMs`. The
 * check and the write are one statement, so two concurrent requests from the
 * same session cannot both win. Returns the claim instant on success, or the
 * instant the previous claim was made when the cooldown refuses this one.
 */
export function claimSelfCompaction(
  id: string,
  now: number,
  cooldownMs: number,
): { claimed: true; at: number } | { claimed: false; previousAt: number } {
  const db = initDb();
  const result = db.prepare(`
    UPDATE sessions
    SET transport_meta = json_set(COALESCE(transport_meta, '{}'), '$.selfCompactionAt', ?)
    WHERE id = ?
      AND COALESCE(json_extract(transport_meta, '$.selfCompactionAt'), 0) <= ?
  `).run(now, id, now - cooldownMs);
  if (result.changes === 1) return { claimed: true, at: now };
  const row = db.prepare(`SELECT json_extract(transport_meta, '$.selfCompactionAt') AS at FROM sessions WHERE id = ?`)
    .get(id) as { at?: number | null } | undefined;
  return { claimed: false, previousAt: Number(row?.at ?? now) };
}

/** Give back a claim whose compaction was never queued, so the session can try
 *  again at once. Only the claim made at `at` is released. */
export function releaseSelfCompaction(id: string, at: number): void {
  const db = initDb();
  db.prepare(`
    UPDATE sessions
    SET transport_meta = json_remove(transport_meta, '$.selfCompactionAt')
    WHERE id = ?
      AND json_extract(transport_meta, '$.selfCompactionAt') = ?
  `).run(id, at);
}

/** The `selfCompactionAt` instant a self-compaction resume delivery was queued
 *  under (its `sourceAttempt`), or undefined for any other delivery. */
export function selfCompactionClaimOfDelivery(delivery: { deliveryKind: string; sourceAttempt: string }): number | undefined {
  if (delivery.deliveryKind !== "self-compaction-resume") return undefined;
  const at = Number(delivery.sourceAttempt.replace(/^self-compaction:/, ""));
  return Number.isFinite(at) ? at : undefined;
}

/** A stop gave up on a resume delivery for good, so the compaction it belonged
 *  to never ran to completion: hand back the claim it was made under, so the
 *  session is not held to a cooldown for a compaction that did not happen. */
export function releaseSelfCompactionOfDelivery(delivery: { targetSessionId: string; deliveryKind: string; sourceAttempt: string }): void {
  const at = selfCompactionClaimOfDelivery(delivery);
  if (at !== undefined) releaseSelfCompaction(delivery.targetSessionId, at);
}

/**
 * Atomically clear the relay marker if it still names `attemptToken`. Returns
 * true when this caller consumed it — i.e. the callback it is about to skip is
 * the relay's duplicate. One relay suppresses one callback: an attempt whose
 * PTY keeps producing turns after settle (Claude Code re-invoking the model when
 * a background subagent finishes) must not lose every later reply to a marker
 * written for an earlier one.
 */
export function consumeChildReportedToParent(id: string, attemptToken: string): boolean {
  const db = initDb();
  const result = db.prepare(`
    UPDATE sessions
    SET transport_meta = json_remove(transport_meta, '$.reportedToParentAttempt')
    WHERE id = ?
      AND json_extract(transport_meta, '$.reportedToParentAttempt') = ?
  `).run(id, attemptToken);
  return result.changes === 1;
}

/** Persisted nudge claims whose queue post may have been lost to a restart. */
export function listDelegationCompletionNudgedSessions(): Session[] {
  const db = initDb();
  const rows = db.prepare(`
    SELECT s.* FROM sessions s
    WHERE json_extract(s.transport_meta, '$.delegationCompletionContract.state') = 'nudged'
      AND NOT EXISTS (
        SELECT 1 FROM queue_items q
        WHERE q.session_id = s.id
          AND q.internal = 1
          AND q.status IN ('pending', 'running')
      )
      AND NOT EXISTS (
      SELECT 1 FROM callback_deliveries d
        WHERE d.target_session_id = s.id
          AND d.source_kind = 'session'
          AND d.source_id = s.id
          AND d.source_attempt = s.attempt_token
          AND d.delivery_kind = 'delegation-completion-nudge'
          AND d.status IN ('pending', 'accepted')
      )
  `).all() as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/** Start a new execution generation and make it the sole owner of terminal
 * writes for this session. The token is durable so stop/reset wins across
 * asynchronous engine completion and process boundaries. The attempt is an
 * operator turn only when the caller says so: every other start clears it. */
export function beginSessionAttempt(id: string, updates: UpdateSessionFields = {}): Session | undefined {
  return updateSession(id, {
    ...updates,
    attemptOperatorTurn: updates.attemptOperatorTurn === true,
    status: 'running',
    attemptOutcome: null,
    attemptToken: uuidv4(),
    attemptTerminalVersion: 0,
  });
}

/** Compare-and-set an update against the active attempt generation and state.
 * Returns undefined when a stop/reset/newer turn has taken ownership. A fields
 * producer runs inside the fence, so its merge cannot outlive a rejected write. */
export function updateSessionForAttempt(
  id: string,
  attemptToken: string,
  updates: UpdateSessionFields | ((current: Session) => UpdateSessionFields),
  expectedStatuses: readonly Session['status'][] = ['running'],
): Session | undefined {
  if (expectedStatuses.length === 0) return undefined;
  const database = initDb();
  const before = getSession(id);
  if (!before || before.attemptToken !== attemptToken || !expectedStatuses.includes(before.status)) return undefined;

  const tx = database.transaction(() => {
    const current = getSession(id);
    if (!current || current.attemptToken !== attemptToken || !expectedStatuses.includes(current.status)) return undefined;
    return updateSession(id, typeof updates === 'function' ? updates(current) : updates);
  });
  return tx();
}

/** Terminal attempt receipt. Only the same generation while actively running
 * may settle; an interrupted row is therefore immutable to late success. */
export function completeSessionAttempt(
  id: string,
  attemptToken: string,
  updates: UpdateSessionFields | ((current: Session) => UpdateSessionFields),
): Session | undefined {
  return updateSessionForAttempt(id, attemptToken, updates, ['running']);
}

/** Upgrade a legacy terminal row that predates attempt tokens. The outcome and
 * terminal version are compare predicates, so a stale callback can never borrow
 * the token of a newer resume generation. */
export function ensureCallbackAttemptToken(
  id: string,
  expectedOutcome: string,
  expectedTerminalVersion: number,
): string | undefined {
  const database = initDb();
  const ensure = database.transaction(() => {
    const current = database.prepare(`
      SELECT attempt_token, attempt_outcome, attempt_terminal_version
      FROM sessions
      WHERE id = ?
    `).get(id) as {
      attempt_token: string | null;
      attempt_outcome: string | null;
      attempt_terminal_version: number;
    } | undefined;
    if (!current || current.attempt_outcome !== expectedOutcome) return undefined;
    const upgradesLegacyVersion =
      !current.attempt_token
      && current.attempt_terminal_version === 0
      && expectedTerminalVersion === 1;
    if (current.attempt_terminal_version !== expectedTerminalVersion && !upgradesLegacyVersion) return undefined;
    if (current.attempt_token) return current.attempt_token;
    const token = uuidv4();
    const result = database.prepare(`
      UPDATE sessions
      SET attempt_token = ?, attempt_terminal_version = ?
      WHERE id = ?
        AND attempt_token IS NULL
        AND attempt_outcome = ?
        AND attempt_terminal_version = ?
    `).run(token, expectedTerminalVersion, id, expectedOutcome, current.attempt_terminal_version);
    if (result.changes === 1) return token;
    const winner = database.prepare('SELECT attempt_token FROM sessions WHERE id = ?').get(id) as { attempt_token: string | null } | undefined;
    return winner?.attempt_token ?? undefined;
  });
  return ensure();
}

export function getEngineSessionRef(session: Session, engine = session.engine): EngineSessionRef {
  const stored = cleanEngineSessionRef(session.engineSessions?.[threadSlot(session, engine)] ?? legacyThreadRef(session, engine) ?? {});
  if (engine === session.engine) {
    // The mirror stands in for a row written before per-engine slots. Not while a live override stands (it parks the
    // PREVIOUS engine's id there), and not when it names another Claude account's thread.
    if (!stored.id && session.engineSessionId && !session.transportMeta?.engineOverride && !claudeThreadOnAnotherAccount(session)) {
      stored.id = session.engineSessionId;
    }
    if (!stored.model && session.model) stored.model = session.model;
    if (!stored.effortLevel && session.effortLevel) stored.effortLevel = session.effortLevel;
  }
  return stored;
}

/**
 * The Claude thread the session last ran, when it is kept under another Claude account's slot and the account the
 * session runs on now has none: the account changed outside the override machinery (its employee's profile was
 * pointed at another login). The mirror still names that thread, but Claude Code will not resume it on this login,
 * so it is not this account's conversation; the turn starts a fresh one instead (FR-079).
 */
export function claudeThreadOnAnotherAccount(session: Session): string | undefined {
  const mirror = session.engineSessionId?.trim();
  if (session.engine !== 'claude' || !mirror || session.transportMeta?.engineOverride) return undefined;
  const slot = threadSlot(session, 'claude');
  const refs = cleanEngineSessionRefs(session.engineSessions) ?? {};
  if (refs[slot]?.id || legacyThreadRef({ ...session, engineSessions: refs }, 'claude')?.id) return undefined;
  const elsewhere = Object.entries(refs).some(([key, ref]) => key !== slot && isClaudeAccount(key) && ref.id === mirror);
  return elsewhere ? mirror : undefined;
}

/**
 * The conversation the session's terminal view opens: its account's own thread, else the other account's thread
 * the mirror names. A turn never resumes that one, but in the terminal the operator is there to answer Claude
 * Code's "belongs to another account" choice (copy it to this login, or leave); starting a fresh conversation there
 * instead would get it filed as this account's and resumed by the next turn without the session's history.
 */
export function terminalResumeId(session: Session): string | undefined {
  return getEngineSessionRef(session).id ?? claudeThreadOnAnotherAccount(session);
}

/** The fields a recorded native id merges into a session, without writing them.
 * Exposed so a caller that must not race folds the merge into its own fence. */
export function nextEngineSessionFields(
  session: Session,
  engine: string,
  nativeId: string,
  meta: Omit<EngineSessionRef, 'id'> = {},
): UpdateSessionFields {
  const id = nativeId.trim();
  if (!engine || !id) return {};
  // Another Claude account's thread is filed under that account already: never under the one the session runs on now
  // (the terminal resumes it, and its SessionStart reports it, before Claude Code refuses it on this login).
  if (engine === 'claude' && id === claudeThreadOnAnotherAccount(session)) return {};
  const next = cleanEngineSessionRef({ ...getEngineSessionRef(session, engine), ...meta, id });
  const updates: UpdateSessionFields = { engineSessions: withLegacySlotMoved(session, engine, { ...cleanEngineSessionRefs(session.engineSessions), [threadSlot(session, engine)]: next }) };
  if (session.engine === engine) updates.engineSessionId = next.id ?? null;
  return updates;
}

export function recordEngineSessionId(
  sessionId: string,
  engine: string,
  nativeId: string,
  meta: Omit<EngineSessionRef, 'id'> = {},
): Session | undefined {
  const session = getSession(sessionId);
  const updates = session ? nextEngineSessionFields(session, engine, nativeId, meta) : {};
  return updates.engineSessions ? updateSession(sessionId, updates) : session;
}

/** What `switchSessionTarget` writes: the target (engine, profile, model, effort) and how the left conversation is carried. */
export interface SwitchSessionTargetOptions {
  engine: string;
  /** The Claude profile directory to run on; `null` is the employee's own login, `undefined` keeps the row's. */
  claudeConfigDir?: string | null;
  /** Required (non-null, or kept from the target's own slot) when the move is to another Claude account: see the slot note in `targetRefs`. */
  model?: string | null;
  effortLevel?: string | null;
  /** `park` keeps the left conversation so a return resumes it; `retire` drops it so a return starts fresh. Default `park`. */
  leftConversation?: "park" | "retire";
  /** The target's own parked conversation, if it holds one, is not resumed: the move opens a new conversation there (a session's own switch tells it so). */
  freshTarget?: boolean;
  /** `pointer` (default) owes the new conversation a history pointer; `none` owes it nothing (a caller that supplies its own prompt). */
  sync?: "pointer" | "none";
  /** Written to `transportMeta.lastSwitch` in the same write. */
  lastSwitch?: JsonObject;
  /** The account balancer's record, written in the same write: set by an engine-only switch onto Claude that picked an account, `null` removes an earlier one (the switch pinned a profile), absent leaves it. */
  accountPick?: AccountPick | null;
  /** The explicit own-login choice (`transportMeta.ownLogin`), written in the same write as the pick so the two never disagree: `true` records it, `false` removes it (any other choice), absent leaves it. A pick always removes it. */
  ownLogin?: boolean;
  /** A remote employee's account pin, written in the same write: a pin set by an engine-only switch onto Claude that picked a remote account, `null` removes an earlier one (the switch picked the employee's own login), absent leaves it. */
  remoteAccountPin?: RemoteAccountPin | null;
}

/** The in-turn write fence: the attempt that owns the running turn. */
export interface SwitchSessionTargetFence {
  attemptToken: string;
}

function metaOf(session: Session): Record<string, unknown> {
  return (session.transportMeta && typeof session.transportMeta === 'object' && !Array.isArray(session.transportMeta))
    ? { ...session.transportMeta }
    : {};
}

/** Moves a legacy `claude` slot (written before slots were keyed by account) under the account it belongs to; a no-op for any other row. */
function rekeyLegacyClaudeSlot(session: Session, refs: EngineSessionRefs): void {
  const legacy = legacyThreadRef({ ...session, engineSessions: refs }, 'claude');
  if (!legacy) return;
  refs[threadSlot(session, 'claude')] ??= legacy;
  delete refs.claude;
}

/**
 * Drop a retired conversation's thread. A Claude account's slot is kept, empty but for its model:
 * with it gone, a lone `claude` slot (the own login's parked thread) would read as a pre-account row's
 * and be taken for the account's, which is how a later return to the profile resumed another login's thread.
 * Another engine's slot, or the default account's own, is deleted outright.
 */
function retireSlot(refs: EngineSessionRefs, slot: string, model: string | undefined): void {
  const stub = slot !== 'claude' && isClaudeAccount(slot) ? cleanEngineSessionRef({ model }) : {};
  if (Object.keys(stub).length > 0) refs[slot] = stub;
  else delete refs[slot];
}

/**
 * The fields that drop conversation `id`, which the engine cannot resume, from the slot `engine` is on now; the slot's
 * model stays. The conversation is marked lost, so the history stays owed to the next one until a turn has carried it.
 */
export function withoutEngineThread(session: Session, engine: string, id: string): UpdateSessionFields {
  const refs = cleanEngineSessionRefs(session.engineSessions) ?? {};
  if (engine === 'claude') rekeyLegacyClaudeSlot(session, refs);
  const slot = threadSlot(session, engine);
  if (refs[slot]?.id === id) retireSlot(refs, slot, refs[slot].model);
  const transportMeta = { ...metaOf(session), [LOST_CONVERSATION_META_KEY]: engine } as UpdateSessionFields['transportMeta'];
  return { engineSessions: refs, transportMeta, ...(session.engine === engine && session.engineSessionId === id ? { engineSessionId: null } : {}) };
}

/** The slots after the switch: the left conversation parked or retired, and the target's own ref (with its model/effort) in place. */
function targetRefs(session: Session, opts: SwitchSessionTargetOptions, nextDir: string | null) {
  const refs = cleanEngineSessionRefs(session.engineSessions) ?? {};
  const was = withoutAccountOverride(session);
  const retiring = opts.leftConversation === 'retire';
  // A retired conversation may be the legacy `claude` slot: file it under its account so it goes with the retirement. Done
  // before the delete, because once the left slot is gone a lone `claude` slot would read as the legacy one and be misfiled.
  if (retiring) rekeyLegacyClaudeSlot(was, refs);
  const leftSlot = session.engine ? threadSlot(session, session.engine) : undefined;
  if (session.engine && leftSlot) {
    const currentRef = getEngineSessionRef(session, session.engine);
    const current = cleanEngineSessionRef({
      ...currentRef,
      // A mirror naming another Claude account's thread is that account's, already in its slot: not parked under this one.
      id: claudeThreadOnAnotherAccount(session) ? currentRef.id : session.engineSessionId ?? currentRef.id,
      model: session.model ?? currentRef.model,
      effortLevel: session.effortLevel ?? currentRef.effortLevel,
    });
    if (retiring) retireSlot(refs, leftSlot, current.model);
    // Parked under the account it ran on; the switch drops any override, so the target reads the session's own account.
    else if (Object.keys(current).length > 0) refs[leftSlot] = current;
  }
  // The target reads the account the switch leaves the row on: the profile it names and the remote pin it writes.
  const own = { ...was, claudeConfigDir: nextDir, transportMeta: metaWithRemoteAccountPin(metaOf(was) as JsonObject, opts.remoteAccountPin) ?? null };
  const targetSlot = threadSlot(own, opts.engine);
  // A pre-account row keeps its own account's thread under `claude`. Another account never inherits it: it is re-keyed to
  // the account it belongs to, and only a target on that same account reads it by the old spelling.
  const sameAccount = threadSlot(own, 'claude') === threadSlot(was, 'claude');
  if (!sameAccount && !retiring) rekeyLegacyClaudeSlot(was, refs);
  let target = cleanEngineSessionRef(refs[targetSlot] ?? (sameAccount ? legacyThreadRef({ ...own, engineSessions: refs }, opts.engine) : undefined) ?? {});
  const requestedModel = typeof opts.model === 'string' && opts.model.trim() ? opts.model : undefined;
  if (opts.freshTarget && target.id) {
    target = cleanEngineSessionRef({ ...target, id: undefined, lastSyncedAt: undefined, platformContextFingerprint: undefined });
  }
  if (opts.engine === 'grok' && target.id && requestedModel && target.model !== requestedModel) {
    target = cleanEngineSessionRef({
      ...target,
      id: undefined,
      lastSyncedAt: undefined,
      platformContextFingerprint: undefined,
      model: requestedModel,
    });
  }
  const model = opts.model !== undefined ? opts.model : target.model ?? null;
  const effortLevel = opts.effortLevel !== undefined ? opts.effortLevel : target.effortLevel ?? null;
  const nextTarget = cleanEngineSessionRef({ ...target, model: model ?? undefined, effortLevel: effortLevel ?? undefined });
  if (Object.keys(nextTarget).length > 0) refs[targetSlot] = nextTarget;
  // The account-keyed slot is what tells this row from a pre-account one (whose thread sits under `claude`); an empty one is dropped.
  else if (!sameAccount && opts.engine === 'claude' && targetSlot !== 'claude') throw new Error('switchSessionTarget: a move to another Claude account needs a model to record its slot under');
  const targetRefsMoved = sameAccount ? withLegacySlotMoved({ ...own, engineSessions: session.engineSessions }, opts.engine, refs) : refs;
  const movedRefs = withLegacySlotMoved(session, session.engine, targetRefsMoved);
  return { movedRefs, target, model, effortLevel, moved: targetSlot !== leftSlot };
}

/** The transport meta after the switch: every catch-up marker that could pre-empt or redirect the new slot's first prompt cleared, then its own set. */
function switchedMeta(session: Session, opts: SwitchSessionTargetOptions, target: { lastSyncedAt?: string }, moved: boolean): JsonObject {
  const meta = withoutCatchUpMarkers(metaOf(session));
  delete meta.engineOverride;
  delete meta.fallbackRun; // a switch is the session leaving the run; the hops stay
  delete meta.pendingSwitch; // whichever switch was waiting is overtaken by this one
  if (moved && opts.sync !== 'none') {
    meta.engineSyncTarget = opts.engine;
    meta.engineSyncSince = target.lastSyncedAt ?? session.createdAt;
    meta.engineSyncMode = 'pointer';
  }
  if (opts.lastSwitch) meta.lastSwitch = opts.lastSwitch;
  if (opts.accountPick) meta.accountPick = opts.accountPick as unknown as JsonObject;
  else if (opts.accountPick === null) delete meta.accountPick;
  // A pick says the balancer chose; the marker says the operator did. A write never leaves both.
  if (opts.ownLogin === true && !opts.accountPick) meta.ownLogin = true;
  else if (opts.ownLogin === false || opts.accountPick) delete meta.ownLogin;
  return (metaWithRemoteAccountPin(meta as JsonObject, opts.remoteAccountPin) ?? meta) as JsonObject;
}

function switchFields(session: Session, opts: SwitchSessionTargetOptions, fenced: boolean): { fields: UpdateSessionFields; claudeConfigDir: string | null } {
  const claudeConfigDir = opts.claudeConfigDir !== undefined ? opts.claudeConfigDir : session.claudeConfigDir;
  const { movedRefs, target, model, effortLevel, moved } = targetRefs(session, opts, claudeConfigDir);
  return {
    claudeConfigDir,
    fields: {
      engine: opts.engine,
      engineSessionId: target.id ?? null,
      engineSessions: movedRefs,
      model,
      effortLevel,
      lastContextTokens: null,
      transportMeta: switchedMeta(session, opts, target, moved),
      // Unfenced the session is idle between turns; fenced it is running the turn that asked, and its settle needs `running` left alone.
      ...(fenced ? {} : { status: 'idle' as const, lastError: null }),
    },
  };
}

/**
 * The one write behind every switch of a session's engine, Claude profile, model
 * or effort. Parks (or retires) the left conversation, writes the target, clears the
 * override, the fallback run and every catch-up marker that could pre-empt the new
 * conversation's first prompt, then owes it a history pointer unless `sync` is `none`.
 *
 * Unfenced (the operator's switch of an idle session) it leaves the session idle with
 * no error. Fenced (a switch applied inside the turn that asked) it writes through
 * `updateSessionForAttempt` while the session is `running` and touches neither status
 * nor `lastError`, so that turn's settle (`completeSessionAttempt`) still lands; a stale
 * attempt writes nothing and returns undefined. The profile column is written only here.
 */
export function switchSessionTarget(
  sessionId: string,
  opts: SwitchSessionTargetOptions,
  fence?: SwitchSessionTargetFence,
): Session | undefined {
  if (!opts.engine) return getSession(sessionId);
  const database = initDb();
  const write = (session: Session, fenced: boolean): UpdateSessionFields => {
    const { fields, claudeConfigDir } = switchFields(session, opts, fenced);
    database.prepare('UPDATE sessions SET claude_config_dir = ? WHERE id = ?').run(claudeConfigDir, sessionId);
    return fields;
  };
  // The fence's producer runs inside its transaction, so a rejected attempt writes nothing, the profile column included.
  if (fence) return updateSessionForAttempt(sessionId, fence.attemptToken, (current) => write(current, true));
  return database.transaction(() => {
    const session = getSession(sessionId);
    return session ? updateSession(sessionId, write(session, false)) : undefined;
  })();
}

export function clearEngineSessionRefs(sessionId: string, engine?: string): Session | undefined {
  const session = getSession(sessionId);
  if (!session) return undefined;
  if (!engine) {
    return updateSession(sessionId, { engineSessionId: null, engineSessions: null });
  }
  // The thread a turn on `engine` resumes is the current account's slot, or a pre-account row's `claude` slot:
  // clear the one it was read from. Another account's thread is still good on that account.
  const refs = cleanEngineSessionRefs(session.engineSessions) ?? {};
  if (legacyThreadRef({ ...session, engineSessions: refs }, engine)) delete refs.claude;
  const slot = threadSlot(session, engine);
  retireSlot(refs, slot, refs[slot]?.model ?? session.model ?? undefined);
  return updateSession(sessionId, {
    engineSessionId: session.engine === engine ? null : session.engineSessionId,
    engineSessions: refs,
  });
}

export interface ListSessionsFilter {
  /** Sessions to leave out: those a private board hides from the caller. */
  excludeIds?: readonly string[];
  status?: Session['status'];
  source?: string;
  engine?: string;
  /** Only sessions bound to this department (FR-008). */
  scopeDepartment?: string;
  /** Archived chats too. Archiving only declutters the lists, so a reader that resolves a session by id
   *  (a Todo's links to the sessions that worked it) must not mistake an archived one for a missing one. */
  includeArchived?: boolean;
}

export function listSessions(filter?: ListSessionsFilter): Session[] {
  const db = initDb();
  const conditions: string[] = ['workflow_kind IS NULL'];
  if (!filter?.includeArchived) conditions.unshift('archived_at IS NULL');
  const values: unknown[] = [];
  const equalities = [['status', filter?.status], ['source', filter?.source], ['engine', filter?.engine], ['scope_department', filter?.scopeDepartment]] as const;
  for (const [column, value] of equalities) {
    if (value) { conditions.push(`${column} = ?`); values.push(value); }
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const left = leftOut(filter?.excludeIds);
  const rows = db.prepare(`SELECT * FROM sessions ${where}${left.sql} ORDER BY last_activity DESC`).all(...values, ...left.params) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/**
 * Sessions created at or after `sinceIso`, newest first — archived ones
 * included, since an archived session was still started. What the Auto-Dispatch
 * page and the board walk's capacity snapshot count as "started on this engine".
 */
export function listSessionsCreatedSince(sinceIso: string, opts: { engine?: string; limit?: number } = {}): Session[] {
  const conditions = ['created_at >= ?', 'workflow_kind IS NULL'];
  const values: unknown[] = [sinceIso];
  if (opts.engine) {
    conditions.push('engine = ?');
    values.push(opts.engine);
  }
  const limit = Math.max(1, Math.floor(opts.limit ?? 1000));
  const rows = initDb()
    .prepare(`SELECT * FROM sessions WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
    .all(...values, limit) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/**
 * Every session id in the registry — archived and workflow-phase rows included.
 * Retention sweeps over per-session on-disk state must use this rather than
 * `listSessions`, whose `archived_at IS NULL AND workflow_kind IS NULL` filter is
 * a display concern: to a sweep an absent id means "delete that session's data",
 * and both of those kinds still resume.
 */
export function listAllSessionIds(): string[] {
  const rows = initDb().prepare('SELECT id FROM sessions').all() as { id: string }[];
  return rows.map((row) => row.id);
}

export interface ChatPin {
  key: string;
  kind: 'session' | 'employee';
  pinnedAt: string;
}

export function listChatPins(): ChatPin[] {
  const rows = initDb()
    .prepare(`
      SELECT chat_pins.pin_key, chat_pins.pinned_at
      FROM chat_pins
      LEFT JOIN sessions ON sessions.id = chat_pins.pin_key
      WHERE chat_pins.pin_key LIKE 'emp:%' OR sessions.id IS NOT NULL
    `)
    .all() as Array<{ pin_key: string; pinned_at: string }>;
  return rows.map((row) => ({
    key: row.pin_key,
    kind: row.pin_key.startsWith('emp:') ? 'employee' : 'session',
    pinnedAt: row.pinned_at,
  }));
}

export function pinChat(key: string): void {
  initDb()
    .prepare('INSERT INTO chat_pins (pin_key, pinned_at) VALUES (?, ?) ON CONFLICT(pin_key) DO NOTHING')
    .run(key, new Date().toISOString());
}

export function unpinChat(key: string): void {
  initDb().prepare('DELETE FROM chat_pins WHERE pin_key = ?').run(key);
}

export function listPinnedSessions(excludeIds?: readonly string[]): Session[] {
  const left = leftOut(excludeIds, 'sessions.id');
  const rows = initDb()
    .prepare(`
      SELECT sessions.*
      FROM sessions
      INNER JOIN chat_pins ON chat_pins.pin_key = sessions.id
      WHERE sessions.archived_at IS NULL AND sessions.workflow_kind IS NULL${left.sql}
      ORDER BY sessions.last_activity DESC
    `)
    .all(...left.params) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/**
 * The N most-recently-active sessions, newest first — a bounded window for
 * polled endpoints that only ever surface the recent tail.
 * `offset` pages deeper (newest-first) when the first window is all non-emitting
 * rows. Backed by idx_sessions_last_activity; avoids hydrating every row.
 */
export function listRecentSessions(limit: number, offset = 0): Session[] {
  const db = initDb();
  const rows = db
    .prepare('SELECT * FROM sessions WHERE archived_at IS NULL ORDER BY last_activity DESC LIMIT ? OFFSET ?')
    .all(Math.max(0, Math.floor(limit)), Math.max(0, Math.floor(offset))) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/**
 * Total session count. A pure `COUNT(*)` — no row hydration or JSON parse —
 * for endpoints (e.g. /api/onboarding) that only need the number, not the rows.
 */
export function countSessions(): number {
  const db = initDb();
  const row = db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number };
  return row.n;
}

// Sidebar groups sessions into cron, "direct" (no employee), and per-employee
// buckets. These sentinels mirror that grouping so the server can paginate and
// count per group without the client having to load every row. Keep this SQL in
// sync with isCronSession/isDirectSession in the web chat-sidebar.
export const CRON_GROUP = '__cron__';
export const DIRECT_GROUP = '__direct__';
/** Operator terminals, source literal from terminals/session.ts. */
export const TERMINAL_GROUP = '__terminal__';
const IS_CRON_SQL = `(source = 'cron' OR source_ref LIKE 'cron:%')`;
// Same test as isTerminalSession (terminals/session.ts): either field marks it.
const IS_TERMINAL_SQL = `(source = 'terminal' OR engine = 'terminal')`;

/**
 * A session whose `employee` equals the portal name (case-insensitively) is a
 * direct/COO session that happened to be tagged with the portal slug — there is
 * no org employee by that name. Collapse it to `null` so it buckets into the
 * direct group instead of spawning a phantom pseudo-employee group that renders
 * with the same title as the portal. Real org employees are unaffected.
 */
export function coercePortalEmployee(
  employee: string | null | undefined,
  portalName: string | null | undefined,
): string | null {
  const emp = employee?.trim();
  if (!emp) return null;
  const slug = portalName?.trim().toLowerCase();
  if (slug && emp.toLowerCase() === slug) return null;
  return emp;
}

/**
 * True for the gateway's own top-level agent session — the portal COO the
 * operator talks to, which by design has no employee identity of its own.
 *
 * Having no employee is NOT on its own the test: an employee can spawn a plain
 * session, and that child is employee-less too. What no session can produce is
 * a PARENTLESS one — every spawn and delegation route records a session caller
 * as the child's parent, whatever the request body asks for. So the shape below is
 * reachable only from a surface the operator drives — web console, connector
 * chat, operator cron, the gateway — except a remote MCP anchor (FR-012).
 */
export function isPortalAgentSession(session: Session): boolean {
  return !session.employee && isOperatorRootShape(session);
}

/** A parentless session on a surface the operator drives: not a remote MCP
 *  anchor, a legacy workflow phase or a terminal. */
function isOperatorRootShape(session: Session): boolean {
  return !session.parentSessionId
    && session.source !== "remote-mcp" && !isLegacyWorkflowPhaseSession(session)
    && session.source !== "terminal" && session.engine !== "terminal";
}

/** The surfaces the operator talks to the coordinator through: the web
 *  console and the chat connectors. `talk` is for stored rows: sessions the retired voice
 *  assistant opened keep that source and still count as the operator's own chats. */
const COORDINATOR_SOURCES: ReadonlySet<string> = new Set(["web", "talk", "slack", "telegram", "discord", "whatsapp"]);

/** True when the operator opened this chat on one of {@link COORDINATOR_SOURCES}
 *  itself: not a cron run, an engine-only delegation (`delegation:` key) nor a
 *  root session the gateway started on a Todo for an `@mention` (`todo:` key).
 *  Those are work the operator scheduled, handed off or tagged, not the operator
 *  talking — and a Todo's thread, where employees write, keeps reaching the root
 *  session afterwards. */
function isOperatorOpenedChat(session: Session): boolean {
  if (!COORDINATOR_SOURCES.has(session.source)) return false;
  const keys = [session.sourceRef, session.sessionKey];
  return !keys.some((key) => key !== undefined && key !== null && GATEWAY_STARTED_KEY_PREFIXES.has(key.split(":", 1)[0]));
}

/** The leading segment of the session keys the gateway mints for work it starts
 *  itself — a schedule, a delegation (plain or idempotent), a Todo mention, the
 *  dispatcher, a hook — as opposed to a chat the operator opens.
 *  Matched on the whole segment before the first `:`, so a longer sibling such
 *  as `delegation-idempotency:` cannot slip past a bare `delegation:` check. */
const GATEWAY_STARTED_KEY_PREFIXES: ReadonlySet<string> = new Set([
  "cron", "delegation", "delegation-idempotency",
  // `talk-handoff` is for stored rows: the retired voice assistant's handoff sessions keep their key.
  "todo", "todo-dispatcher", "hook", "talk-handoff", "archived",
]);

/**
 * True only for a coordinator chat the operator started: portal-shaped and
 * opened by the operator ({@link isOperatorOpenedChat}). Narrower than
 * {@link isPortalAgentSession}, which still answers for root standing; this
 * answers for acting AS the operator.
 */
export function isCoordinatorSession(session: Session): boolean {
  return isPortalAgentSession(session) && isOperatorOpenedChat(session);
}

/**
 * True only while the operator is talking to the coordinator: a coordinator
 * chat ({@link isCoordinatorSession}) running a turn the operator's own message
 * started ({@link Session.attemptOperatorTurn}). The chat alone is not enough,
 * for the reason {@link isOperatorEmployeeTurn} gives: a send from another
 * session, a delegation brief and a sub-task's report all run in the same chat
 * as notifications, and none of them is the operator. The stamp is the allow
 * rule, so a path that starts a turn without setting it (a key shape the
 * deny-list in {@link isOperatorOpenedChat} has not heard of yet) fails closed.
 */
export function isOperatorCoordinatorTurn(session: Session): boolean {
  return isCoordinatorSession(session) && session.status === "running" && session.attemptOperatorTurn === true;
}

/**
 * True only while the operator is talking to an employee in a web chat they
 * opened with it: a parentless, operator-opened `web` session with an employee
 * identity, running a turn the operator's own message started
 * ({@link Session.attemptOperatorTurn}). The session alone is not enough: a
 * delegation brief reused into the chat, a send from another session and a
 * child's callback all run there too, as notifications, and none of them is the
 * operator. Chat connectors are left out because a bot may hear from people
 * other than the operator.
 */
export function isOperatorEmployeeTurn(session: Session): boolean {
  return !!session.employee && session.source === "web" && isOperatorRootShape(session)
    && isOperatorOpenedChat(session)
    && session.status === "running" && session.attemptOperatorTurn === true;
}

// Build the CASE that maps a row to its sidebar group. When a portalSlug is
// supplied, portal-slug-tagged rows fold into the direct group (defensive +
// retroactive for any rows that predate coercePortalEmployee). Returns the SQL
// plus the bound params it references so callers can splice them in order.
function groupKeySql(portalSlug?: string | null): { sql: string; params: unknown[] } {
  const slug = portalSlug?.trim().toLowerCase();
  const directExtra = slug ? ` OR LOWER(employee) = ?` : '';
  const sql = `CASE
  WHEN ${IS_CRON_SQL} THEN '${CRON_GROUP}'
  WHEN ${IS_TERMINAL_SQL} THEN '${TERMINAL_GROUP}'
  WHEN employee IS NULL OR employee = ''${directExtra} THEN '${DIRECT_GROUP}'
  ELSE employee
END`;
  return { sql, params: slug ? [slug] : [] };
}

function groupFilter(group: string, portalSlug?: string | null): { clause: string; params: unknown[] } {
  const slug = portalSlug?.trim().toLowerCase();
  if (group === CRON_GROUP) return { clause: IS_CRON_SQL, params: [] };
  if (group === TERMINAL_GROUP) return { clause: `NOT ${IS_CRON_SQL} AND ${IS_TERMINAL_SQL}`, params: [] };
  if (group === DIRECT_GROUP) {
    const directExtra = slug ? ` OR LOWER(employee) = ?` : '';
    return {
      clause: `NOT ${IS_CRON_SQL} AND NOT ${IS_TERMINAL_SQL} AND (employee IS NULL OR employee = ''${directExtra})`,
      params: slug ? [slug] : [],
    };
  }
  // A per-employee page never leaks portal-slug rows (they live in direct); asking for the slug itself yields nothing.
  const slugExclude = slug ? ` AND LOWER(employee) <> ?` : '';
  return {
    clause: `NOT ${IS_CRON_SQL} AND employee = ?${slugExclude}`,
    params: slug ? [group, slug] : [group],
  };
}

/** Most-recent `perGroup` sessions for each group — the bounded default payload. */
export function listRecentPerGroup(perGroup: number, portalSlug?: string | null, excludeIds?: readonly string[]): Session[] {
  const db = initDb();
  const { sql: keySql, params } = groupKeySql(portalSlug);
  const left = leftOut(excludeIds);
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY ${keySql} ORDER BY last_activity DESC) AS __rn
         FROM sessions
         WHERE archived_at IS NULL${left.sql}
       ) WHERE __rn <= ? ORDER BY last_activity DESC`,
    )
    .all(...params, ...left.params, perGroup) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/** One group's sessions, newest first — used by the sidebar "load more" button. */
export function listSessionsForGroup(
  group: string,
  limit: number,
  offset: number,
  portalSlug?: string | null,
  excludeIds?: readonly string[],
): Session[] {
  const db = initDb();
  const { clause, params } = groupFilter(group, portalSlug);
  const left = leftOut(excludeIds);
  const rows = db
    .prepare(
      `SELECT * FROM sessions WHERE archived_at IS NULL AND (${clause})${left.sql} ORDER BY last_activity DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, ...left.params, limit, offset) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/** Search across ALL sessions by identity, title, or settled message text. */
export function searchSessions(query: string, limit = 100, scopeDepartment?: string, excludeIds?: readonly string[]): Session[] {
  const db = initDb();
  const left = leftOut(excludeIds);
  const like = `%${query.replace(/[%_]/g, (m) => `\\${m}`)}%`;
  const rows = db
    .prepare(
      `SELECT * FROM sessions
       WHERE (title LIKE ? ESCAPE '\\' OR employee LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM messages WHERE messages.session_id = sessions.id AND messages.role != 'thinking' AND messages.content LIKE ? ESCAPE '\\'))
         AND (? IS NULL OR scope_department = ?)${left.sql}
       ORDER BY last_activity DESC LIMIT ?`,
    )
    .all(like, like, like, like, scopeDepartment ?? null, scopeDepartment ?? null, ...left.params, limit) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/** Deterministic AND-composed session search (GRS-020a). At least one filter is
 *  required — an empty filter would be an unbounded alias of listSessions. */
export interface SearchSessionsFilter {
  /** Sessions to leave out: those a private board hides from the caller. */
  excludeIds?: readonly string[];
  /** Escaped-LIKE substring over title + prompt_excerpt + id (%/_ are literal). */
  text?: string;
  /** Case-insensitive equality. */
  employee?: string;
  /** Case-insensitive equality. */
  engine?: string;
  status?: Session['status'];
  source?: string;
  parentSessionId?: string;
  /** Inclusive ISO-8601 bounds on last_activity (ISO strings compare lexicographically). */
  activeSince?: string;
  activeBefore?: string;
  /** Deterministic derivation: status IN ('error','interrupted'). `waiting` is
   *  deliberately excluded (operator ruling — usage-limit pauses self-resolve). */
  needsAttention?: boolean;
  /** Only sessions bound to this department (FR-008). */
  scopeDepartment?: string;
}

/** `offset` pages through matches, and then orders ties by id so no row is seen twice. */
export function searchSessionsFiltered(filter: SearchSessionsFilter, limit = 20, offset?: number): Session[] {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (filter.text) {
    // The ESCAPE character itself must be escaped too, so a literal backslash
    // in the query matches literally (GRS-020a-fix finding 4 — unescaped, `\b`
    // under ESCAPE '\' matches plain `b`). The character class handles all
    // three in one pass, so `\` never double-escapes the added prefixes.
    const like = `%${filter.text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    conditions.push("(title LIKE ? ESCAPE '\\' OR prompt_excerpt LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\')");
    values.push(like, like, like);
  }
  if (filter.employee) {
    conditions.push('LOWER(employee) = ?');
    values.push(filter.employee.toLowerCase());
  }
  if (filter.engine) {
    conditions.push('LOWER(engine) = ?');
    values.push(filter.engine.toLowerCase());
  }
  if (filter.status) {
    conditions.push('status = ?');
    values.push(filter.status);
  }
  if (filter.source) {
    conditions.push('source = ?');
    values.push(filter.source);
  }
  if (filter.parentSessionId) {
    // A terminal's parent is the chat it was opened from, not a delegator: it is no session's child.
    conditions.push(`parent_session_id = ? AND ${NOT_TERMINAL_SQL}`);
    values.push(filter.parentSessionId);
  }
  if (filter.scopeDepartment) { conditions.push('scope_department = ?'); values.push(filter.scopeDepartment); }
  if (filter.activeSince) {
    conditions.push('last_activity >= ?');
    values.push(filter.activeSince);
  }
  if (filter.activeBefore) {
    conditions.push('last_activity <= ?');
    values.push(filter.activeBefore);
  }
  if (filter.needsAttention) {
    conditions.push("status IN ('error','interrupted')");
  }
  if (conditions.length === 0) {
    throw new Error('searchSessionsFiltered requires at least one filter');
  }
  if (filter.excludeIds?.length) { conditions.push(notAmong('id')); values.push(JSON.stringify(filter.excludeIds)); }
  const cap = Math.max(1, Math.min(Math.floor(limit) || 20, 50));
  const db = initDb();
  const rows = db
    .prepare(`SELECT * FROM sessions WHERE ${conditions.join(' AND ')} ORDER BY last_activity DESC${offset === undefined ? '' : ', id'} LIMIT ? OFFSET ?`)
    .all(...values, cap, offset ?? 0) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/** Child sessions of a parent — backed by idx_sessions_parent. A terminal opened from the parent is not one
 *  (terminals/session.ts NOT_TERMINAL_SQL). */
export function listChildSessions(parentSessionId: string): Session[] {
  const db = initDb();
  const rows = db
    .prepare(`SELECT * FROM sessions WHERE parent_session_id = ? AND ${NOT_TERMINAL_SQL} ORDER BY last_activity DESC`)
    .all(parentSessionId) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/**
 * Execution attempts (sessions) linked to a work item — backed by
 * idx_sessions_work_item. The read-back half of the work-item slice
 * (cron mints+links an item; this reads its sessions). Newest first.
 */
export function listSessionsByWorkItem(workItemId: string): Session[] {
  const db = initDb();
  const todoId = parseTodoId(workItemId);
  const rows = db
    .prepare(`SELECT * FROM sessions WHERE work_item_id = ? ORDER BY last_activity DESC`)
    .all(todoId) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/**
 * The sessions whose `column` holds one of `values`, archived ones included and workflow phases left out, newest first.
 * Each of these columns has an index, and the cross join has SQLite look each value up in it: left to itself it may read
 * the whole table in date order instead. So the read costs what it finds and not what the registry holds.
 */
export function listSessionsIn(column: 'id' | 'parent_session_id' | 'work_item_id' | 'status', values: readonly string[]): Session[] {
  if (values.length === 0) return [];
  const rows = initDb()
    .prepare(`SELECT sessions.* FROM (SELECT DISTINCT value FROM json_each(?)) AS wanted CROSS JOIN sessions ON sessions.${column} = wanted.value
      WHERE sessions.workflow_kind IS NULL ORDER BY sessions.last_activity DESC`)
    .all(JSON.stringify(values)) as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/** Total session count per group, so the UI can show accurate "+N more". */
export function getSessionGroupCounts(portalSlug?: string | null, excludeIds?: readonly string[]): Record<string, number> {
  const db = initDb();
  const { sql: keySql, params } = groupKeySql(portalSlug);
  const left = leftOut(excludeIds);
  const rows = db
    .prepare(`SELECT ${keySql} AS grp, COUNT(*) AS n FROM sessions WHERE archived_at IS NULL${left.sql} GROUP BY grp`)
    .all(...params, ...left.params) as Array<{ grp: string; n: number }>;
  const out: Record<string, number> = {};
  for (const r of rows) out[r.grp] = r.n;
  return out;
}

/**
 * Every session row `running` — archived and workflow-phase rows included, which
 * `listSessions` hides. Read by the gateway on its way out and on its way in:
 * the restart record must name every kind, and at boot nothing can legitimately
 * be running because the process that ran it is gone.
 */
export function listAllRunningSessions(opts: { includeWaiting?: boolean } = {}): RunningSessionRow[] {
  const statuses = opts.includeWaiting ? "('running', 'waiting')" : "('running')";
  const rows = initDb()
    .prepare(`SELECT * FROM sessions WHERE status IN ${statuses} ORDER BY last_activity DESC`)
    .all() as Record<string, unknown>[];
  return rows.map((row) => ({ session: rowToSession(row), workflowAttempt: isLegacyWorkflowPhaseRow(row) }));
}

/** `workflowAttempt` marks a phase row left by the removed Workflow runtime
 *  (sessions/legacy-workflow-phase.ts). */
export interface RunningSessionRow {
  session: Session;
  workflowAttempt: boolean;
}

/** Mark any sessions stuck in "running" status as "interrupted". Called on gateway startup — if the
 * gateway is starting, no sessions can actually be running. Sessions with an engine_session_id can be
 * resumed via the Claude --resume flag, so each one is stamped for the restart resume nudge as well.
 *
 * A `waiting` row is a turn paused on a usage limit (or a host wake) whose wait-and-retry loop lived in
 * the previous process: nothing in this one would ever retry it, so it is recovered the same way. A web
 * turn's queue row is replayed at boot and runs it again; any other session gets the resume nudge. Either
 * way the engine is asked afresh, and a limit that still holds parks the turn again on its reported reset.
 */
export function recoverStaleSessions(): number {
  const db = initDb();
  const now = new Date().toISOString();
  return db.prepare(
    `UPDATE sessions SET status = 'interrupted', attempt_outcome = 'interrupted', attempt_terminal_version = attempt_terminal_version + 1, last_activity = ?, transport_meta = json_set(${pausedAtMetaSql()}, '$.${RESTART_RESUME_META_KEY}', ?), last_error = CASE status WHEN 'waiting' THEN 'Interrupted: gateway restarted while session was waiting to retry' ELSE 'Interrupted: gateway restarted while session was running' END WHERE status IN ('running', 'waiting') AND workflow_kind IS NULL`,
  ).run(now, pausedAtParam("restart"), now).changes;
}

/**
 * Settle session rows a removed Workflow runtime left running. Nothing runs a
 * phase any more, so a phase row still marked running or waiting would sit in
 * every running-session list forever. They are interrupted without a resume
 * stamp (only `recoverStaleSessions` stamps one) and their queued turns are
 * cancelled. Idempotent: a second boot finds nothing to change.
 */
export function settleLegacyWorkflowPhaseSessions(): number {
  const database = initDb();
  const now = new Date().toISOString();
  return database.transaction(() => {
    database.prepare(`
      UPDATE queue_items
      SET status = 'cancelled'
      WHERE status IN ('pending', 'running')
        AND EXISTS (
          SELECT 1
          FROM sessions
          WHERE sessions.id = queue_items.session_id
            AND sessions.${LEGACY_WORKFLOW_PHASE_SQL}
        )
    `).run();
    // Their runs on a Todo were closed by the runtime that ran them; nothing else
    // would, and an open run reads as an attempt still going forever.
    database.prepare(`
      UPDATE work_item_runs
      SET ended_at = ?, outcome = 'abandoned',
        error = COALESCE(error, 'Workflows were removed while this phase was running')
      WHERE ended_at IS NULL
        AND session_id IN (SELECT id FROM sessions WHERE ${LEGACY_WORKFLOW_PHASE_SQL})
    `).run(now);
    return database.prepare(`
      UPDATE sessions
      SET status = 'interrupted',
        attempt_outcome = COALESCE(attempt_outcome, 'interrupted'),
        last_activity = ?,
        last_error = 'Interrupted: Workflows were removed while this phase was running'
      WHERE status IN ('running', 'waiting')
        AND ${LEGACY_WORKFLOW_PHASE_SQL}
    `).run(now).changes;
  }).immediate();
}

export type RestartAcknowledgementResume =
  /** Stamped for the restart resume nudge (sessions/restart-resume.ts). */
  | "nudge"
  /** It was already nudged back RESTART_REQUESTER_LOOP_GUARD_NUDGES times within RESTART_REQUESTER_LOOP_GUARD_MS. */
  | "loop-guard"
  /** Older than RESTART_REQUESTER_MAX_AGE_MS: the restart it asked for is not the one that just happened. */
  | "stale";

export interface RestartAcknowledgement {
  sessionId: string;
  acknowledgedAt: string;
  resume: RestartAcknowledgementResume;
}

/**
 * Turn restart requests recorded by the old gateway into durable chat notices
 * after the replacement gateway is listening, and stamp each requester for the
 * restart resume nudge. The notice alone is passive: a session that asked for
 * the restart and then ended its turn to wait for the result (a background poll,
 * a detached deploy script) has nothing left running to read it, and would sit
 * idle until someone opened it. Message insertion, the resume stamp and
 * marker removal share one transaction, so a crash can neither lose nor
 * duplicate the acknowledgement on the next boot.
 */
export function consumeRestartAcknowledgements(now = Date.now()): RestartAcknowledgement[] {
  const database = initDb();
  const jsonPath = `$.${RESTART_ACK_META_KEY}`;
  const select = database.prepare(
    "SELECT id, transport_meta FROM sessions WHERE json_type(transport_meta, ?) = 'text' AND workflow_kind IS NULL",
  );
  const insert = database.prepare(
    "INSERT INTO messages (id, session_id, role, content, timestamp) VALUES (?, ?, 'notification', ?, ?)",
  );
  const clear = database.prepare(
    "UPDATE sessions SET transport_meta = NULLIF(json_remove(transport_meta, ?), '{}') WHERE id = ?",
  );
  const stamp = database.prepare(
    `UPDATE sessions SET transport_meta = json_set(json_remove(transport_meta, ?), '$.${RESTART_RESUME_META_KEY}', ?, '$.${RESTART_RESUME_REASON_META_KEY}', 'requested') WHERE id = ?`,
  );
  const commit = database.transaction(() => {
    const acknowledged: RestartAcknowledgement[] = [];
    for (const row of select.all(jsonPath) as Array<{ id: string; transport_meta: string }>) {
      const meta = parseJsonObject(row.transport_meta) ?? {};
      const acknowledgedAt = String(meta[RESTART_ACK_META_KEY]);
      const resume = requesterResume(acknowledgedAt, meta[RESTART_REQUESTER_NUDGES_META_KEY], now);
      insert.run(uuidv4(), row.id, GATEWAY_RESTARTED_MESSAGE, now);
      if (resume === "nudge") stamp.run(jsonPath, acknowledgedAt, row.id);
      else clear.run(jsonPath, row.id);
      acknowledged.push({ sessionId: row.id, acknowledgedAt, resume });
    }
    return acknowledged;
  });
  return commit.immediate();
}

function requesterResume(acknowledgedAt: string, nudges: unknown, now: number): RestartAcknowledgementResume {
  const asked = Date.parse(acknowledgedAt);
  if (isStaleRestartAcknowledgement(acknowledgedAt, now)) return "stale";
  const recent = recentRequesterNudges(nudges, asked).filter((at) => at <= asked);
  return recent.length >= RESTART_REQUESTER_LOOP_GUARD_NUDGES ? "loop-guard" : "nudge";
}

/** True when an acknowledgement is too old to belong to the restart now happening, so it is
 *  treated as absent: its restart helper never ran, and some later restart merely found it. */
export function isStaleRestartAcknowledgement(acknowledgedAt: unknown, now = Date.now()): boolean {
  const asked = typeof acknowledgedAt === "string" ? Date.parse(acknowledgedAt) : Number.NaN;
  return Number.isNaN(asked) || now - asked > RESTART_REQUESTER_MAX_AGE_MS;
}

/** Requester nudge times (epoch ms) inside the loop-guard window ending at `now`. */
function recentRequesterNudges(value: unknown, now: number): number[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((at) => (typeof at === "string" ? Date.parse(at) : Number.NaN))
    .filter((at) => !Number.isNaN(at) && now - at < RESTART_REQUESTER_LOOP_GUARD_MS);
}

/** Record that a restart-requesting session was nudged back, for the restart-loop guard. */
export function stampRestartRequesterNudged(id: string, at: string): void {
  const database = initDb();
  const read = database.prepare("SELECT transport_meta FROM sessions WHERE id = ?");
  const write = database.prepare(
    `UPDATE sessions SET transport_meta = json_set(COALESCE(transport_meta, '{}'), '$.${RESTART_REQUESTER_NUDGES_META_KEY}', json(?)) WHERE id = ?`,
  );
  database.transaction(() => {
    const row = read.get(id) as { transport_meta: string | null } | undefined;
    if (!row) return;
    const now = Date.parse(at);
    const kept = recentRequesterNudges(parseJsonObject(row.transport_meta)?.[RESTART_REQUESTER_NUDGES_META_KEY], now)
      .map((ms) => new Date(ms).toISOString());
    write.run(JSON.stringify([...kept, at]), id);
  }).immediate();
}

/** Conversational sessions that asked for the restart now under way but are not `running`:
 *  the shutdown sweep of running rows never sees them, so it records them from here. A stale
 *  acknowledgement is not a request for this restart, so its session is left out. */
export function listIdleRestartRequesters(now = Date.now()): Session[] {
  const rows = initDb().prepare(
    `SELECT * FROM sessions WHERE json_type(transport_meta, '$.${RESTART_ACK_META_KEY}') = 'text' AND status != 'running' AND workflow_kind IS NULL`,
  ).all() as Record<string, unknown>[];
  return rows.map(rowToSession).filter((session) => !isStaleRestartAcknowledgement(session.transportMeta?.[RESTART_ACK_META_KEY], now));
}

/**
 * Get sessions that were interrupted by a gateway restart and can be resumed.
 * A session is resumable if it has an engine_session_id (Claude's internal session ID).
 */
export function getInterruptedSessions(): Session[] {
  const db = initDb();
  const rows = db.prepare(
    "SELECT * FROM sessions WHERE status = 'interrupted' AND engine_session_id IS NOT NULL AND workflow_kind IS NULL ORDER BY last_activity DESC",
  ).all() as Record<string, unknown>[];
  return rows.map(rowToSession);
}

/** One turn's cost and turn delta, as an EngineResult reports them, and what it ran on. `engine` is the session's unless given. */
export type TurnAccounting = Pick<EngineResult, "cost" | "numTurns" | "unpricedTurns" | "costMark" | "usage"> & {
  model?: string;
  engine?: string;
  /** How long the engine's `run()` took. Absent for work recorded between turns. */
  durationMs?: number;
  /** The login the work ran on, from the run's own options. Absent: not known, and the ledger keeps no account. */
  login?: import('./run-account.js').RunAccount;
};

/**
 * Record one completed turn's cost and turn count against a session.
 *
 * A turn's receipt records it in exactly one place: settleTurn, in
 * sessions/turn/completion.ts. Beside that, only work that writes no receipt of
 * its own records here: a compaction run ahead of a turn (auto-compact.ts),
 * what a turn spent before a usage limit cut it off (runner.ts), and what a
 * Claude session spent with no turn running (claude-between-turns.ts).
 * It exists because two session runners once kept their own copies of the
 * completion sequence and drifted — the web runner had three completion sites
 * and none accumulated, so every web-sourced session recorded
 * total_turns = 0 and total_cost = 0, silently disabling the employee budget
 * caps enforced from SUM(total_cost). Both runners now settle through
 * settleTurn; a receipt recorded anywhere else is the second copy that opened the hole.
 *
 * `result.cost` MUST be a per-turn delta, not a session-to-date total — see the
 * note on turnSpend in claude-turn-cost.ts.
 *
 * A turn without a cost adds nothing to total_cost, so it is counted in
 * unpriced_turns: unknown has to stay distinguishable from free.
 *
 * The usage ledger (usage-ledger.ts) is written in the same transaction: its tokens
 * cover the requests `cost` covers, so a cost that is refused records no tokens either.
 * It counts one turn for the receipt (`receipt`) whatever `numTurns` says, and none for
 * anything else recorded: spend before a usage limit cut a turn off, a compaction run
 * ahead of a turn, what a session spent between turns.
 *
 * Returns false, and records nothing of the cost, when the requests it covers have been
 * counted since it was worked out (CostMarkUpdate). A receipt still counts its turn and
 * its engine time in the usage ledger, with no tokens or cost: the record that counted
 * the requests holds those.
 */
export function recordTurnAccounting(
  sessionId: string,
  result: TurnAccounting,
  /** `receipt`: this is the turn's own receipt (`settleTurn`), the one record that counts a turn in the usage ledger. */
  { receipt = false }: { receipt?: boolean } = {},
): boolean {
  const db = initDb();
  const turns = result.numTurns ?? 1;
  const unpricedTurns = result.unpricedTurns ?? (result.cost === undefined ? turns : 0);
  // One transaction, so the session's running total and the timestamped ledger
  // the windowed meters read can never disagree about a turn.
  return db.transaction(() => {
    if (result.costMark && !isCurrentCostMark(db, sessionId, result.costMark)) {
      // Its requests were counted by another record, which holds their tokens and cost. The turn and its time are this one's.
      if (receipt) recordTurnUsage(db, sessionId, Date.now(), result, { turns: 1, durationMs: result.durationMs });
      return false;
    }
    accumulateSessionCost(sessionId, result.cost ?? 0, turns, unpricedTurns);
    const now = Date.now();
    recordEngineSpend(db, sessionId, result.cost ?? 0, now, result);
    recordTurnUsage(db, sessionId, now, result, { turns: receipt ? 1 : 0, cost: result.cost, unpricedTurns, durationMs: result.durationMs, usage: result.usage });
    recordCostMark(db, sessionId, result.costMark, turns);
    return true;
  })();
}

/**
 * Accumulate cost and turns for a session (called after each engine run).
 */
export function accumulateSessionCost(id: string, cost: number, turns: number, unpricedTurns = 0): void {
  const db = initDb();
  db.prepare(
    'UPDATE sessions SET total_cost = total_cost + ?, total_turns = total_turns + ?, unpriced_turns = unpriced_turns + ? WHERE id = ?',
  ).run(cost, turns, unpricedTurns, id);
}

export function getSessionSpend(sessionIds: string[]): number {
  if (sessionIds.length === 0) return 0;
  const placeholders = sessionIds.map(() => "?").join(", ");
  const row = initDb()
    .prepare(`SELECT COALESCE(SUM(total_cost), 0) AS spend FROM sessions WHERE id IN (${placeholders})`)
    .get(...sessionIds) as { spend: number };
  return row.spend;
}

export interface CostReportFilter {
  groupBy?: 'employee' | 'day';
  since?: string;
  until?: string;
  employee?: string;
  limit?: number;
}

export interface CostReportRow {
  key: string;
  cost: number;
  turns: number;
  /** Of `turns`, those whose cost is unknown and so missing from `cost`. */
  unpricedTurns: number;
  sessions: number;
}

export interface CostReport {
  range: { since: string | null; until: string | null };
  groupBy: 'employee' | 'day';
  rows: CostReportRow[];
  total: Omit<CostReportRow, 'key'>;
}

/**
 * Deterministic cost/spend report over existing session accounting only.
 * No budgets, no work-item joins, no judgment: this wraps sessions.total_cost,
 * total_turns and unpriced_turns exactly as recordTurnAccounting wrote them.
 */
export function getCostReport(filter: CostReportFilter = {}): CostReport {
  const db = initDb();
  const groupBy = filter.groupBy ?? 'employee';
  if (groupBy !== 'employee' && groupBy !== 'day') throw new Error('groupBy must be "employee" or "day"');
  const limit = Math.max(1, Math.min(Math.floor(filter.limit ?? 100), 100));
  const where: string[] = [];
  const values: unknown[] = [];
  if (filter.since) {
    where.push('created_at >= ?');
    values.push(filter.since);
  }
  if (filter.until) {
    where.push('created_at <= ?');
    values.push(filter.until);
  }
  if (filter.employee) {
    where.push('LOWER(employee) = ?');
    values.push(filter.employee.toLowerCase());
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const keyExpr = groupBy === 'employee'
    ? "COALESCE(NULLIF(employee, ''), '__unassigned__')"
    : "substr(created_at, 1, 10)";
  const rows = db.prepare(
    `SELECT ${keyExpr} AS key,
            ROUND(COALESCE(SUM(total_cost), 0), 6) AS cost,
            COALESCE(SUM(total_turns), 0) AS turns,
            COALESCE(SUM(unpriced_turns), 0) AS unpricedTurns,
            COUNT(*) AS sessions
     FROM sessions
     ${whereSql}
     GROUP BY key
     ORDER BY cost DESC, key ASC
     LIMIT ?`,
  ).all(...values, limit) as Array<{ key: string | null; cost: number | null; turns: number | null; unpricedTurns: number | null; sessions: number }>;

  const total = db.prepare(
    `SELECT ROUND(COALESCE(SUM(total_cost), 0), 6) AS cost,
            COALESCE(SUM(total_turns), 0) AS turns,
            COALESCE(SUM(unpriced_turns), 0) AS unpricedTurns,
            COUNT(*) AS sessions
     FROM sessions
     ${whereSql}`,
  ).get(...values) as { cost: number | null; turns: number | null; unpricedTurns: number | null; sessions: number };

  return {
    range: { since: filter.since ?? null, until: filter.until ?? null },
    groupBy,
    rows: rows.map((r) => ({
      key: r.key ?? '__unassigned__',
      cost: Number(r.cost ?? 0),
      turns: Number(r.turns ?? 0),
      unpricedTurns: Number(r.unpricedTurns ?? 0),
      sessions: Number(r.sessions ?? 0),
    })),
    total: {
      cost: Number(total.cost ?? 0),
      turns: Number(total.turns ?? 0),
      unpricedTurns: Number(total.unpricedTurns ?? 0),
      sessions: Number(total.sessions ?? 0),
    },
  };
}

/** A session's `transportMeta` as a copy of it starts: without the budget hold,
 *  which describes a compaction the copy never had, and without the app waiting
 *  on it, whose answer comes from the source alone. */
function copiedTransportMeta(meta: JsonObject | null): string | null {
  if (!meta) return null;
  const { [AUTO_COMPACT_BUDGET_HOLD_KEY]: _hold, ...rest } = meta;
  return JSON.stringify(withoutSideSessionMeta(rest));
}

/**
 * Duplicate a session and all its messages, returning a new session with a fresh ID.
 * Does NOT fork the engine session — the caller handles that separately. The copy is attributed to whoever asked
 * for it (`userId`), or to nobody; never to the source's owner, who did not start it.
 */
export function duplicateSession(sourceId: string, newTitle?: string, userId?: string): { session: Session; messageCount: number } {
  const db = initDb();
  const source = getSession(sourceId);
  if (!source) throw new Error(`Session ${sourceId} not found`);
  if (!source.engineSessionId) throw new Error(`Session ${sourceId} has no engine session ID — cannot duplicate`);
  // A copy is a session of its own, and whether it is held is settled as one is made: a held chat, or a chat of a member's
  // employee, is not copied (a lookup that fails throws, and nothing is made).
  if (isHeldSession(sourceId) || heldGrantForEmployee(db, source.employee)) throw new Error("a held chat is not copied");

  const now = new Date().toISOString();
  const newId = uuidv4();
  const title = newTitle ?? `Copy of ${source.title || sourceId.slice(0, 8)}`;
  const newSessionKey = `web:${Date.now()}`;

  // Copy session + messages in a single transaction for consistency
  const messages = db.prepare(
    'SELECT role, content, timestamp, media, blocks, meta, seq, tool_call FROM messages WHERE session_id = ? ORDER BY timestamp ASC',
  ).all(sourceId) as Array<{ role: string; content: string; timestamp: number; media: string | null; blocks: string | null; meta: string | null; seq: number | null; tool_call: string | null }>;

  const txn = db.transaction(() => {
    db.prepare(`
      INSERT INTO sessions (
        id, engine, engine_session_id, source, source_ref, connector, session_key,
        reply_context, message_id, transport_meta,
        employee, model, title, parent_session_id, user_id, effort_level, fallback_mode, fallback_target, claude_config_dir, status,
        total_cost, total_turns, created_at, last_activity, scope_department
      )
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'idle', 0, 0, ?, ?, ?)
    `).run(
      newId,
      source.engine,
      source.source,
      source.sourceRef,
      source.connector,
      newSessionKey,
      source.replyContext ? JSON.stringify(source.replyContext) : null,
      source.messageId,
      copiedTransportMeta(source.transportMeta),
      source.employee,
      source.model,
      title,
      userId ?? null,
      source.effortLevel,
      source.fallbackMode,
      source.fallbackTarget ? JSON.stringify(source.fallbackTarget) : null,
      source.claudeConfigDir,
      now,
      now,
      scopedDepartmentOf(source.employee),
    );

    // `seq` and `tool_call` are what tell progress text and tool calls from a reply.
    const insertMsg = db.prepare(
      'INSERT INTO messages (id, session_id, role, content, timestamp, media, blocks, meta, seq, tool_call) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const msg of messages) {
      insertMsg.run(uuidv4(), newId, msg.role, msg.content, msg.timestamp, msg.media ?? null, msg.blocks ?? null, msg.meta ?? null, msg.seq ?? null, msg.tool_call ?? null);
    }
    copyFileChats(db, sourceId, newId);
  });
  txn();

  const newSession = getSession(newId)!;
  return { session: newSession, messageCount: messages.length };
}

export function deleteSession(id: string): boolean {
  const db = initDb();
  const txn = db.transaction(() => {
    const session = db.prepare('SELECT work_item_id FROM sessions WHERE id = ?').get(id) as { work_item_id: string | null } | undefined;
    if (!session || session.work_item_id) return false;
    // A detachment is the link of record for spend and history: a session that has one is not deletable.
    if (db.prepare('SELECT 1 FROM work_item_session_detachments WHERE session_id = ? LIMIT 1').get(id)) return false;
    db.prepare('DELETE FROM messages WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM tool_details WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM queue_items WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM login_stops WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM session_cost_marks WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM meta WHERE key = ?').run(stoppedMarkerKey(id));
    db.prepare('DELETE FROM session_detachments WHERE parent_session_id = ? OR child_session_id = ?').run(id, id);
    db.prepare('DELETE FROM chat_pins WHERE pin_key = ?').run(id);
    // The hold stays, closed: a turn still waiting for this session finds it held and refused, never an ordinary session.
    closeHoldsOf(db, [id], 'deleted');
    return db.prepare('DELETE FROM sessions WHERE id = ? AND work_item_id IS NULL').run(id).changes > 0;
  });
  const deleted = txn();
  if (deleted) {
    ptySnapshotStore.deleteSync(id);
    // A held session's own folders go with it, whoever it was made for.
    removeHeldFolders(id);
  }
  return deleted;
}

export function deleteSessions(ids: string[]): number {
  if (ids.length === 0) return 0;
  const db = initDb();
  const txn = db.transaction((): { changes: number; deletedIds: string[] } => {
    const requestedPlaceholders = ids.map(() => '?').join(',');
    const deletable = (db.prepare(
      `SELECT id FROM sessions WHERE id IN (${requestedPlaceholders}) AND work_item_id IS NULL
         AND id NOT IN (SELECT session_id FROM work_item_session_detachments)`,
    ).all(...ids) as Array<{ id: string }>).map((row) => row.id);
    if (deletable.length === 0) return { changes: 0, deletedIds: [] };
    const placeholders = deletable.map(() => '?').join(',');
    db.prepare(`DELETE FROM messages WHERE session_id IN (${placeholders})`).run(...deletable);
    db.prepare(`DELETE FROM tool_details WHERE session_id IN (${placeholders})`).run(...deletable);
    db.prepare(`DELETE FROM queue_items WHERE session_id IN (${placeholders})`).run(...deletable);
    db.prepare(`DELETE FROM login_stops WHERE session_id IN (${placeholders})`).run(...deletable);
    db.prepare(`DELETE FROM session_cost_marks WHERE session_id IN (${placeholders})`).run(...deletable);
    db.prepare(`DELETE FROM meta WHERE key IN (${placeholders})`).run(...deletable.map(stoppedMarkerKey));
    // Two statements, one list each: a single OR over both columns would bind the ids twice
    // and hit SQLite's variable limit at half the batch size.
    db.prepare(`DELETE FROM session_detachments WHERE parent_session_id IN (${placeholders})`).run(...deletable);
    db.prepare(`DELETE FROM session_detachments WHERE child_session_id IN (${placeholders})`).run(...deletable);
    db.prepare(`DELETE FROM chat_pins WHERE pin_key IN (${placeholders})`).run(...deletable);
    closeHoldsOf(db, deletable, 'deleted');
    const result = db.prepare(`DELETE FROM sessions WHERE id IN (${placeholders}) AND work_item_id IS NULL`).run(...deletable);
    return { changes: result.changes, deletedIds: deletable };
  });
  const result = txn();
  for (const id of result.deletedIds) {
    ptySnapshotStore.deleteSync(id);
    removeHeldFolders(id);
  }
  return result.changes;
}

function normalizeMessagePageLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit) || !limit || limit < 1) return 100;
  return Math.min(500, Math.max(1, Math.floor(limit)));
}

function blockFallbackCandidates(block: ChatBlock, fallbackText?: string): string[] {
  return [
    fallbackText,
    blockFallbackText(block),
    block.title,
    block.summary,
    block.type,
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
}

function isSyntheticBlockContent(content: string, block: ChatBlock | undefined, fallbackText?: string): boolean {
  if (!block) return false;
  const trimmed = content.trim();
  return blockFallbackCandidates(block, fallbackText).some((candidate) => candidate.trim() === trimmed);
}

function isSyntheticBlockRow(rowId: string, content: string, block: ChatBlock | undefined, fallbackText?: string): boolean {
  if (!block) return false;
  if (rowId.startsWith(`block-${block.id}-`)) return true;
  return isSyntheticBlockContent(content, block, fallbackText);
}

export function insertMessage(
  sessionId: string,
  role: string,
  content: string,
  media?: MessageMedia[],
  blocks?: ChatBlock[],
  presetId?: string,
  meta?: JsonObject,
): string {
  const db = initDb();
  // presetId (GRS-016e-fix2): workflow follow-up turns pre-mint the row id and
  // persist it as the receipt's settle anchor BEFORE this insert — the row must
  // carry exactly that id so crash recovery disambiguates by identity. Only ever
  // used for a row that does not exist yet (the id was never used on a re-post).
  const id = presetId ?? uuidv4();
  const mediaJson = media && media.length > 0 ? JSON.stringify(media) : null;
  const blocksJson = blocks && blocks.length > 0 ? JSON.stringify(blocks) : null;
  const metaJson = meta ? JSON.stringify(meta) : null;
  db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, media, blocks, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, sessionId, role, content, Date.now(), mediaJson, blocksJson, metaJson,
  );
  return id;
}

/** Insert a canonical row strictly after streamed evidence, even when settlement
 * and the last delta share a millisecond. This keeps tail pagination and reload
 * order aligned with the live event order without rewriting evidence timestamps. */
export function insertMessageAfter(
  sessionId: string,
  role: string,
  content: string,
  afterTimestamp: number,
  media?: MessageMedia[],
  blocks?: ChatBlock[],
  meta?: JsonObject,
): string {
  const db = initDb();
  const id = uuidv4();
  const mediaJson = media && media.length > 0 ? JSON.stringify(media) : null;
  const blocksJson = blocks && blocks.length > 0 ? JSON.stringify(blocks) : null;
  const timestamp = Math.max(Date.now(), Math.floor(afterTimestamp) + 1);
  db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, media, blocks, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, sessionId, role, content, timestamp, mediaJson, blocksJson, meta ? JSON.stringify(meta) : null,
  );
  return id;
}

/**
 * Merge `patch` into a stored message's `meta`, keeping every key it does not
 * name. One statement (RFC 7396 merge patch), so two writers of different keys
 * never lose each other's update. Objects merge recursively, so `{voice: {a}}`
 * leaves a stored `voice.b` alone; a `null` value removes its key. Creates the
 * meta when the row has none. An unknown id changes nothing. Returns whether a
 * row was updated.
 */
export function mergeMessageMeta(messageId: string, patch: JsonObject): boolean {
  const db = initDb();
  const result = db.prepare(
    "UPDATE messages SET meta = json_patch(COALESCE(meta, '{}'), ?) WHERE id = ?",
  ).run(JSON.stringify(patch), messageId);
  return result.changes > 0;
}

/**
 * The newest assistant text row of a session written at or after `sinceMs`:
 * the stored message a reply that just finished became. Tool-call rows are not
 * replies. Undefined when none exists yet.
 */
export function latestAssistantMessageId(sessionId: string, sinceMs: number): string | undefined {
  const db = initDb();
  const row = db.prepare(
    `SELECT id FROM messages
     WHERE session_id = ? AND role = 'assistant' AND tool_call IS NULL AND timestamp >= ?
     ORDER BY timestamp DESC, rowid DESC LIMIT 1`,
  ).get(sessionId, sinceMs) as { id: string } | undefined;
  return row?.id;
}

/** Stamped on assistant text the transcript sync stored for a reply the engine wrote on its own (no gateway turn streamed it). */
export const EXTERNAL_TURN_META_KEY = "externalTurn";

/** What a voice attachment reads of such a reply. */
export interface ExternalReplyRow {
  id: string;
  content: string;
}

/**
 * Assistant text the transcript sync stored for the engine's own replies since `sinceMs`, in insertion order. Only
 * rows the sync stamped: a gateway turn's rows (streamed, settled, error notices) are never among them, and a
 * timestamp bound needs no cursor that deleted rows could invalidate.
 */
export function externalRepliesSince(sessionId: string, sinceMs: number): ExternalReplyRow[] {
  return initDb().prepare(
    `SELECT id, content FROM messages
     WHERE session_id = ? AND role = 'assistant' AND timestamp > ? AND COALESCE(partial, 0) = 0 AND tool_call IS NULL
       AND json_extract(meta, '$.${EXTERNAL_TURN_META_KEY}') = 1
     ORDER BY rowid ASC`,
  ).all(sessionId, sinceMs) as ExternalReplyRow[];
}

export function getMessages(sessionId: string): SessionMessage[] {
  const db = initDb();
  const rows = db
    .prepare('SELECT rowid, id, role, content, timestamp, media, partial, seq, tool_call, tool_id, blocks, meta FROM messages WHERE session_id = ? ORDER BY timestamp ASC, COALESCE(seq, 0) ASC, rowid ASC')
    .all(sessionId) as MessageRow[];
  return rows.map(rowToMessage);
}

/**
 * Just the live mid-turn (`partial=1`) blocks for a session, in stream order.
 * Backed by idx_messages_partial_order so turn-settle reads only the handful of live
 * rows instead of loading + parsing the whole transcript to filter them out
 * (the heaviest sessions were 600+ messages loaded on EVERY turn-settle).
 */
export function getPartialMessages(sessionId: string): SessionMessage[] {
  const db = initDb();
  const rows = db
    .prepare('SELECT rowid, id, role, content, timestamp, media, partial, seq, tool_call, tool_id, blocks, meta FROM messages WHERE session_id = ? AND partial = 1 ORDER BY timestamp ASC, COALESCE(seq, 0) ASC, rowid ASC')
    .all(sessionId) as MessageRow[];
  return rows.map(rowToMessage);
}

export function getMessagePage(sessionId: string, options: MessagePageOptions = {}): MessagePage {
  const db = initDb();
  const limit = normalizeMessagePageLimit(options.limit);
  const pageLimit = limit + 1;
  const visible = options.withoutThinking ? "AND role != 'thinking'" : '';
  let rows: MessageRow[];

  if (options.before) {
    const cursor = db
      .prepare('SELECT rowid, timestamp, COALESCE(seq, 0) AS seq_order FROM messages WHERE session_id = ? AND id = ?')
      .get(sessionId, options.before) as { rowid: number; timestamp: number; seq_order: number } | undefined;
    if (!cursor) return { messages: [], hasOlder: false };

    rows = db
      .prepare(`
        SELECT rowid, id, role, content, timestamp, media, partial, seq, tool_call, tool_id, blocks, meta
        FROM messages
        WHERE session_id = ? ${visible}
          AND (
            timestamp < ?
            OR (timestamp = ? AND COALESCE(seq, 0) < ?)
            OR (timestamp = ? AND COALESCE(seq, 0) = ? AND rowid < ?)
          )
        ORDER BY timestamp DESC, COALESCE(seq, 0) DESC, rowid DESC
        LIMIT ?
      `)
      .all(
        sessionId,
        cursor.timestamp,
        cursor.timestamp,
        cursor.seq_order,
        cursor.timestamp,
        cursor.seq_order,
        cursor.rowid,
        pageLimit,
      ) as MessageRow[];
  } else {
    rows = db
      .prepare(`
        SELECT rowid, id, role, content, timestamp, media, partial, seq, tool_call, tool_id, blocks, meta
        FROM messages
        WHERE session_id = ? ${visible}
        ORDER BY timestamp DESC, COALESCE(seq, 0) DESC, rowid DESC
        LIMIT ?
      `)
      .all(sessionId, pageLimit) as MessageRow[];
  }

  const hasOlder = rows.length > limit;
  const pageRows = (hasOlder ? rows.slice(0, limit) : rows).reverse();
  return { messages: pageRows.map(rowToMessage), hasOlder };
}

/** Max messages each side of the anchor. */
export const MESSAGE_CONTEXT_MAX_RADIUS = 100;

export interface MessageContextEntry {
  id: string;
  role: string;
  content: string;
  timestamp: number;
  isAnchor: boolean;
}

export interface MessageContext {
  sessionId: string;
  anchorMessageId: string;
  messages: MessageContextEntry[];
}

/**
 * GRS-020a — the ±radius window around a message anchor (a search_messages
 * hit), so a search result becomes readable in place without pulling a whole
 * transcript. The radius is clamped to {@link MESSAGE_CONTEXT_MAX_RADIUS};
 * selected message bodies are returned as stored, except that a notification
 * reads as the full body it carries rather than its short banner.
 * Returns undefined when the message doesn't exist IN THAT SESSION (an anchor
 * from another session must not leak across).
 */
export function getMessageContext(sessionId: string, messageId: string, radius = 3): MessageContext | undefined {
  const db = initDb();
  const r = Math.max(1, Math.min(Math.floor(radius) || 3, MESSAGE_CONTEXT_MAX_RADIUS));
  // GRS-020a-fix finding 6: O(radius), not O(session) — locate the anchor with
  // one bound lookup, then fetch its neighbors with two bounded LIMIT queries
  // walking the (session_id, timestamp) index. Ordering matches getMessages
  // (timestamp ASC, seq ASC) with rowid as a deterministic final tie-break;
  // seq is COALESCEd to -1 so NULL (the common final-message value) keeps its
  // sorts-before-numbers position explicitly.
  interface Row {
    id: string;
    role: string;
    content: string;
    timestamp: number;
    seq: number | null;
    rowid: number;
    meta: string | null;
  }
  const anchor = db
    .prepare('SELECT id, role, content, timestamp, seq, rowid, meta FROM messages WHERE session_id = ? AND id = ?')
    .get(sessionId, messageId) as Row | undefined;
  if (!anchor) return undefined;
  const aSeq = anchor.seq ?? -1;
  const before = db
    .prepare(
      `SELECT id, role, content, timestamp, seq, rowid, meta FROM messages
       WHERE session_id = ? AND role != 'thinking'
         AND (timestamp < ?
              OR (timestamp = ? AND COALESCE(seq, -1) < ?)
              OR (timestamp = ? AND COALESCE(seq, -1) = ? AND rowid < ?))
       ORDER BY timestamp DESC, COALESCE(seq, -1) DESC, rowid DESC
       LIMIT ?`,
    )
    .all(sessionId, anchor.timestamp, anchor.timestamp, aSeq, anchor.timestamp, aSeq, anchor.rowid, r) as Row[];
  const after = db
    .prepare(
      `SELECT id, role, content, timestamp, seq, rowid, meta FROM messages
       WHERE session_id = ? AND role != 'thinking'
         AND (timestamp > ?
              OR (timestamp = ? AND COALESCE(seq, -1) > ?)
              OR (timestamp = ? AND COALESCE(seq, -1) = ? AND rowid > ?))
       ORDER BY timestamp ASC, COALESCE(seq, -1) ASC, rowid ASC
       LIMIT ?`,
    )
    .all(sessionId, anchor.timestamp, anchor.timestamp, aSeq, anchor.timestamp, aSeq, anchor.rowid, r) as Row[];
  const messages: MessageContextEntry[] = [...before.reverse(), anchor, ...after].map((row) => ({
    id: row.id,
    role: row.role,
    // A notification's stored content is the web UI's banner; a reader gets the body it carries.
    content: agentReadableContent({ role: row.role, content: row.content, meta: parseJsonObject(row.meta) }),
    timestamp: row.timestamp,
    isAnchor: row.id === messageId,
  }));
  return { sessionId, anchorMessageId: messageId, messages };
}

export function applyBlockEnvelope(
  sessionId: string,
  input: ChatBlockEnvelope,
  fallbackText?: string,
  options?: { partial?: boolean; seq?: number },
): string | null {
  const result = validateBlockEnvelope(input);
  if (!result.ok) throw new Error(result.error);
  const envelope = result.envelope;
  const db = initDb();
  const partialOnly = options?.partial === true;
  const rows = db
    .prepare(`SELECT id, content, blocks FROM messages WHERE session_id = ? AND role = ?${partialOnly ? ' AND partial = 1' : ''} ORDER BY timestamp ASC, seq ASC`)
    .all(sessionId, 'assistant') as Array<{ id: string; content: string; blocks: string | null }>;
  const existing = rows
    .map((row) => ({ row, blocks: parseBlocksColumn(row.blocks) ?? [] }))
    .find((entry) => entry.blocks.some((block) => block.id === envelope.block.id));

  if (envelope.op === 'remove') {
    if (!existing) return null;
    const oldBlock = existing.blocks.find((block) => block.id === envelope.block.id);
    const remainingBlocks = existing.blocks.filter((block) => block.id !== envelope.block.id);
    if (remainingBlocks.length > 0) {
      db.prepare('UPDATE messages SET blocks = ? WHERE id = ?').run(JSON.stringify(remainingBlocks), existing.row.id);
    } else if (isSyntheticBlockRow(existing.row.id, existing.row.content, oldBlock, fallbackText)) {
      db.prepare('DELETE FROM messages WHERE id = ?').run(existing.row.id);
    } else {
      db.prepare('UPDATE messages SET blocks = NULL WHERE id = ?').run(existing.row.id);
    }
    return existing.row.id;
  }

  if (existing) {
    const oldBlock = existing.blocks.find((block) => block.id === envelope.block.id);
    if (oldBlock) {
      if (envelope.block.version < oldBlock.version) return existing.row.id;
      if (envelope.block.version === oldBlock.version
        && (oldBlock.type === 'todo-activity'
          || oldBlock.type === 'workflow-definition'
          || oldBlock.type === 'workflow-run')) {
        const oldOrder = oldBlock.activityOrder;
        const nextOrder = envelope.block.activityOrder;
        if (oldOrder === undefined && nextOrder === undefined) return existing.row.id;
        if (nextOrder === undefined) return existing.row.id;
        if (oldOrder !== undefined && nextOrder <= oldOrder) return existing.row.id;
      }
    }
    const nextBlocks = existing.blocks.map((block) =>
      block.id === envelope.block.id
        ? envelope.op === "patch" ? mergeBlock(block, envelope.block) : envelope.block
        : block,
    );
    const target = nextBlocks.find((block) => block.id === envelope.block.id) ?? envelope.block;
    const nextContent = isSyntheticBlockRow(existing.row.id, existing.row.content, oldBlock, fallbackText)
      ? fallbackText?.trim() || blockFallbackText(target)
      : existing.row.content;
    db.prepare('UPDATE messages SET content = ?, blocks = ? WHERE id = ?').run(
      nextContent,
      JSON.stringify(nextBlocks),
      existing.row.id,
    );
    return existing.row.id;
  }

  if (envelope.op === 'patch') return null;

  const id = `block-${envelope.block.id}-${uuidv4()}`;
  if (partialOnly) {
    db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, partial, seq, blocks) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(
      id,
      sessionId,
      'assistant',
      fallbackText?.trim() || blockFallbackText(envelope.block),
      Date.now(),
      options?.seq ?? 0,
      JSON.stringify([envelope.block]),
    );
  } else {
    db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, blocks) VALUES (?, ?, ?, ?, ?, ?)').run(
      id,
      sessionId,
      'assistant',
      fallbackText?.trim() || blockFallbackText(envelope.block),
      Date.now(),
      JSON.stringify([envelope.block]),
    );
  }
  return id;
}

/**
 * Insert a live mid-turn block (`partial=1`). `seq` orders blocks within the turn;
 * `toolCall` is set when the block is a tool call (renders as a tool card on reload).
 * `meta` carries safe structured UI metadata (e.g. a sub-agent tool's sidechain flag).
 * These rows are usually wiped by `deletePartialMessages` at turn end.
 */
export function insertPartialMessage(
  sessionId: string,
  role: string,
  content: string,
  seq: number,
  toolCall?: string,
  toolId?: string,
  meta?: JsonObject,
): string {
  const db = initDb();
  const id = uuidv4();
  db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, partial, seq, tool_call, tool_id, meta) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)').run(
    id, sessionId, role, content, Date.now(), seq, toolCall ?? null, toolId ?? null,
    meta && Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
  );
  return id;
}

/** Grow the current partial text block in place (debounced text streaming). */
export function updatePartialMessage(id: string, content: string): void {
  const db = initDb();
  db.prepare('UPDATE messages SET content = ? WHERE id = ? AND partial = 1').run(content, id);
}

/** Settle one exact partial tool row and attach its durable activity receipt, the
 *  sub-agent id an `Agent`/`Task` launch's result carries, and the call's detail
 *  (input, output, failure) for the card a reload draws. */
export function settlePartialToolMessage(id: string, content: string, activityReceiptId?: string, agentId?: string, toolDetail?: ToolDetail): void {
  const db = initDb();
  const row = db.prepare('SELECT meta FROM messages WHERE id = ? AND partial = 1').get(id) as { meta: string | null } | undefined;
  if (!row) return;
  const current = parseMetaColumn(row.meta) ?? {};
  const detail = mergeToolDetail(current.tool as ToolDetail | undefined, toolDetail);
  const meta = {
    ...current,
    ...(activityReceiptId ? { activityReceiptId } : {}),
    ...(agentId ? { agentId } : {}),
    ...(detail ? { tool: detail } : {}),
  };
  db.prepare('UPDATE messages SET content = ?, meta = ? WHERE id = ? AND partial = 1').run(
    content,
    Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
    id,
  );
}

/** Add the call's detail to a still-running partial tool row: the input the engine assembled after it announced the call. */
export function updatePartialToolDetail(id: string, toolDetail: ToolDetail): void {
  const db = initDb();
  const row = db.prepare('SELECT meta FROM messages WHERE id = ? AND partial = 1').get(id) as { meta: string | null } | undefined;
  if (!row) return;
  const current = parseMetaColumn(row.meta) ?? {};
  const detail = mergeToolDetail(current.tool as ToolDetail | undefined, toolDetail);
  if (!detail) return;
  db.prepare('UPDATE messages SET meta = ? WHERE id = ? AND partial = 1').run(JSON.stringify({ ...current, tool: detail }), id);
}

/** Replace a stored (non-partial) message's text in place. Used by external-turn
 *  sync to upgrade a truncated early-Stop assistant row to the complete transcript
 *  text instead of inserting a duplicate row. */
export function updateMessageContent(id: string, content: string): void {
  const db = initDb();
  db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, id);
}

/** Delete all live partial blocks for a session (called at turn end before the final insert). */
export function deletePartialMessages(sessionId: string): number {
  const db = initDb();
  const settle = db.transaction(() => {
    const deleted = db.prepare('DELETE FROM messages WHERE session_id = ? AND partial = 1').run(sessionId).changes;
    deleteOrphanedToolDetails(sessionId);
    return deleted;
  });
  return settle();
}

/** Keep streamed blocks as canonical history. Used by engines whose final
 * answer is already represented as interleaved text + tool rows. */
export function finalizePartialMessages(sessionId: string): number {
  const db = initDb();
  return db.prepare('UPDATE messages SET partial = NULL WHERE session_id = ? AND partial = 1').run(sessionId).changes;
}

/** Settle one completed stream atomically: selected rows become durable evidence
 * and every other partial row is discarded. Updating selected ids first lets the
 * indexed trailing DELETE remove transient/duplicate rows without a large IN list. */
export function settlePartialMessages(sessionId: string, preserveMessageIds: ReadonlySet<string>): number {
  const db = initDb();
  const settle = db.transaction(() => {
    let finalized = 0;
    const finalize = db.prepare(
      'UPDATE messages SET partial = NULL WHERE session_id = ? AND id = ? AND partial = 1',
    );
    for (const id of preserveMessageIds) {
      finalized += finalize.run(sessionId, id).changes;
    }
    const deleted = db.prepare('DELETE FROM messages WHERE session_id = ? AND partial = 1').run(sessionId).changes;
    // A call whose row was dropped has no card to load its detail.
    deleteOrphanedToolDetails(sessionId);
    return finalized + deleted;
  });
  return settle();
}

/** Boot sweep: drop any partial blocks stranded by a mid-turn gateway restart. */
export function clearAllPartialMessages(): number {
  const db = initDb();
  const sweep = db.transaction(() => {
    const swept = db.prepare('DELETE FROM messages WHERE partial = 1').run().changes;
    if (swept > 0) {
      db.prepare('DELETE FROM tool_details WHERE tool_id NOT IN (SELECT tool_id FROM messages WHERE tool_id IS NOT NULL AND session_id = tool_details.session_id)').run();
    }
    return swept;
  });
  return sweep();
}

export function getSessionDelivery(id: string): SessionDelivery | undefined {
  const row = initDb().prepare(`${CALLBACK_DELIVERY_SELECT} WHERE id = ?`).get(id) as SessionDeliveryRow | undefined;
  return row ? sessionDeliveryFromRow(row) : undefined;
}

export function getSessionDeliveryByQueueItemId(queueItemId: string): SessionDelivery | undefined {
  const row = initDb()
    .prepare(`${CALLBACK_DELIVERY_SELECT} WHERE queue_item_id = ?`)
    .get(queueItemId) as SessionDeliveryRow | undefined;
  return row ? sessionDeliveryFromRow(row) : undefined;
}

export function listPendingSessionDeliveries(): SessionDelivery[] {
  const database = initDb();
  const rows = database
    .prepare(`${CALLBACK_DELIVERY_SELECT} WHERE status = 'pending' ORDER BY created_at ASC, id ASC`)
    .all() as SessionDeliveryRow[];
  const deliveries: SessionDelivery[] = [];
  for (const row of rows) {
    try {
      deliveries.push(sessionDeliveryFromRow(row));
    } catch (error) {
      const diagnostic = error instanceof Error ? error.message : String(error);
      quarantineSessionDeliveryRow(database, row, diagnostic);
    }
  }
  return deliveries;
}

function quarantineSessionDeliveryRow(
  database: Database.Database,
  row: SessionDeliveryRow,
  diagnostic: string,
): void {
  const safeId = canonicalCallbackIdentityText(row.id) || randomUUID();
  database.prepare(`
    UPDATE callback_deliveries
    SET target_session_id = ?,
        source_kind = 'session',
        source_id = ?,
        source_attempt = ?,
        source_outcome = 'quarantined',
        source_version = 1,
        delivery_kind = 'quarantined',
        payload = ?,
        status = 'dead_letter',
        message_id = NULL,
        queue_item_id = NULL,
        attempt_count = 0,
        next_attempt_at = NULL,
        last_attempt_at = NULL,
        last_error = ?,
        dead_lettered_at = ?,
        created_at = ?,
        accepted_at = NULL
    WHERE id = ? AND status = 'pending'
  `).run(
    `quarantined-target:${safeId}`,
    `quarantined-source:${safeId}`,
    `quarantined-attempt:${safeId}`,
    JSON.stringify({ message: '', displayMessage: '' }),
    diagnostic,
    Date.now(),
    new Date().toISOString(),
    row.id,
  );
}

export function listDeadLetterSessionDeliveries(): import("../shared/types.js").SessionDeliveryDeadLetter[] {
  const rows = initDb()
    .prepare(`${CALLBACK_DELIVERY_SELECT} WHERE status = 'dead_letter' ORDER BY dead_lettered_at ASC, created_at ASC, id ASC`)
    .all() as SessionDeliveryRow[];
  return rows.map((row) => {
    try {
      return { ...sessionDeliveryFromRow(row), payloadError: null };
    } catch (error) {
      return {
        ...row,
        payload: null,
        payloadError: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

/** Atomically return one valid exhausted receipt to the live outbox. The
 * durable identity and id are retained; accepted rows are immutable. */
export function requeueDeadLetterSessionDelivery(deliveryId: string): SessionDelivery {
  const database = initDb();
  const requeue = database.transaction(() => {
    const row = database.prepare(`${CALLBACK_DELIVERY_SELECT} WHERE id = ?`).get(deliveryId) as SessionDeliveryRow | undefined;
    if (!row) throw new Error(`Callback delivery ${deliveryId} not found`);
    if (row.status !== 'dead_letter') {
      throw new Error(`Callback delivery ${deliveryId} is not dead-lettered`);
    }
    // Permanent poison must stay quarantined until its stored data is repaired.
    sessionDeliveryFromRow(row);
    const updated = database.prepare(`
      UPDATE callback_deliveries
      SET status = 'pending',
          attempt_count = 0,
          next_attempt_at = NULL,
          last_attempt_at = NULL,
          last_error = NULL,
          dead_lettered_at = NULL
      WHERE id = ? AND status = 'dead_letter'
    `).run(deliveryId);
    if (updated.changes !== 1) throw new Error(`Callback delivery ${deliveryId} lost its dead-letter claim`);
    return getSessionDelivery(deliveryId)!;
  });
  return requeue.immediate();
}

/** Whether `sessionId` has an open Todo detachment from the Todo `todoId` or any Todo above it. */
function isDetachedFromTodoOrAncestorRow(database: ReturnType<typeof initDb>, sessionId: string, todoId: string): boolean {
  return database.prepare(
    `${TODO_ANCESTRY_CTE_SQL}
     SELECT 1 FROM work_item_session_detachments d
      WHERE d.session_id = ? AND d.reattached_at IS NULL AND d.work_item_id IN (SELECT id FROM todo_ancestry) LIMIT 1`,
  ).get(todoId, sessionId) !== undefined;
}

/** A claim the Todo-detachment gate refused: its row was written dead-lettered, and nothing is to be delivered.
 *  Every caller that claims a `work-item` delivery treats this as not delivered. */
export function isTodoDetachedRefusal(delivery: SessionDelivery | undefined): boolean {
  return delivery?.status === 'dead_letter' && delivery.lastError === TODO_DETACHED_DELIVERY_REASON;
}

/** Persist the callback intent before any HTTP enqueue/send. The composite
 * unique index is the concurrency arbiter; losers reuse the winning outbox id.
 *
 * A `work-item` delivery to a session the operator detached from the Todo (or any Todo above it)
 * is refused here, the one place every Todo-sourced claim passes: the row is written already
 * dead-lettered `todo-detached`, so the once-only dedupe still holds, and the answer is
 * `claimed: false`. See {@link isTodoDetachedRefusal}. */
export function claimSessionDelivery(
  input: SessionDeliveryIdentity & { payload: SessionDeliveryPayload; behind?: readonly string[] },
): { delivery: SessionDelivery; claimed: boolean } {
  const identity = canonicalSessionDeliveryIdentity(input);
  validateSessionDeliveryIdentity(identity);
  if (typeof input.payload.message !== 'string' || typeof input.payload.displayMessage !== 'string') {
    throw new Error('callback delivery payload requires message and displayMessage');
  }
  const database = initDb();
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const refused = identity.sourceKind === 'work-item'
    && identity.deliveryKind !== TODO_SESSION_TAG_DELIVERY_KIND
    && isDetachedFromTodoOrAncestorRow(database, identity.targetSessionId, identity.sourceId);
  const nowMs = Date.now();
  // Everybody behind what it says is kept on the row too, so that it is judged again, by them, when it is carried out.
  const behind = peopleOfDelivery(database, identity, input.behind);
  // People and chats are kept apart here too: an older release judges a queued delivery by `behind` alone.
  const chats = behind.filter(isChatToken);
  const payload = { ...input.payload, behind: behind.filter((token) => !isChatToken(token)), ...(chats.length ? { chats } : {}) };
  // A claim and the mark it carries are one write: a delivery that could not be marked is not claimed.
  const claim = database.transaction(() => { const inserted = database.prepare(`
    INSERT INTO callback_deliveries (
      id,
      target_session_id,
      source_kind,
      source_id,
      source_attempt,
      source_outcome,
      source_version,
      delivery_kind,
      payload,
      status,
      created_at,
      attempt_count,
      last_attempt_at,
      last_error,
      dead_lettered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING
  `).run(
    id,
    identity.targetSessionId,
    identity.sourceKind,
    identity.sourceId,
    identity.sourceAttempt,
    identity.sourceOutcome,
    identity.sourceVersion,
    identity.deliveryKind,
    JSON.stringify(payload),
    refused ? 'dead_letter' : 'pending',
    createdAt,
    refused ? 1 : 0,
    refused ? nowMs : null,
    refused ? TODO_DETACHED_DELIVERY_REASON : null,
    refused ? nowMs : null,
  );
    if (inserted.changes === 1 && !refused) {
      markDelivery(database, identity);
      // Who is behind what it says goes with it, in the same write as the mark: a delivery that is not recorded is not claimed.
      recordWriters(database, identity.targetSessionId, behind);
    }
    return inserted;
  });
  const result = claim();
  const delivery = result.changes === 1
    ? getSessionDelivery(id)
    : sessionDeliveryFromRow(database.prepare(`
        ${CALLBACK_DELIVERY_SELECT}
        WHERE target_session_id = ?
          AND source_kind = ?
          AND source_id = ?
          AND source_attempt = ?
          AND source_outcome = ?
          AND source_version = ?
          AND delivery_kind = ?
      `).get(
        identity.targetSessionId,
        identity.sourceKind,
        identity.sourceId,
        identity.sourceAttempt,
        identity.sourceOutcome,
        identity.sourceVersion,
        identity.deliveryKind,
      ) as SessionDeliveryRow);
  if (!delivery) throw new Error('Callback delivery claim was not persisted');
  return { delivery, claimed: result.changes === 1 && !refused };
}

/**
 * Claim one source-bound delivery without letting that source exceed a durable
 * delivery budget. The source attempt is checked first without the target, so
 * retrying after a newer target appears reuses the original receipt.
 */
export function claimSessionDeliveryWithinSourceLimit(
  input: SessionDeliveryIdentity & { payload: SessionDeliveryPayload; behind?: readonly string[] },
  maxDeliveries: number,
): { delivery?: SessionDelivery; claimed: boolean; capped: boolean } {
  if (!Number.isInteger(maxDeliveries) || maxDeliveries < 1) {
    throw new Error('maxDeliveries must be a positive integer');
  }
  const identity = canonicalSessionDeliveryIdentity(input);
  validateSessionDeliveryIdentity(identity);
  if (typeof input.payload.message !== 'string' || typeof input.payload.displayMessage !== 'string') {
    throw new Error('callback delivery payload requires message and displayMessage');
  }
  const database = initDb();
  const claim = database.transaction(() => {
    const existing = database.prepare(`
      ${CALLBACK_DELIVERY_SELECT}
      WHERE source_kind = ?
        AND source_id = ?
        AND source_attempt = ?
        AND source_outcome = ?
        AND source_version = ?
        AND delivery_kind = ?
        AND NOT (status = 'dead_letter' AND last_error = '${TODO_DETACHED_DELIVERY_REASON}')
      ORDER BY created_at, id
      LIMIT 1
    `).get(
      identity.sourceKind,
      identity.sourceId,
      identity.sourceAttempt,
      identity.sourceOutcome,
      identity.sourceVersion,
      identity.deliveryKind,
    ) as SessionDeliveryRow | undefined;
    if (existing) {
      return { delivery: sessionDeliveryFromRow(existing), claimed: false, capped: false };
    }
    const count = Number(database.prepare(`
      SELECT COUNT(*)
      FROM callback_deliveries
      WHERE source_kind = ?
        AND source_id = ?
        AND source_outcome = ?
        AND delivery_kind = ?
        AND NOT (status = 'dead_letter' AND last_error = '${TODO_DETACHED_DELIVERY_REASON}')
    `).pluck().get(
      identity.sourceKind,
      identity.sourceId,
      identity.sourceOutcome,
      identity.deliveryKind,
    ));
    if (count >= maxDeliveries) return { claimed: false, capped: true };
    return { ...claimSessionDelivery(input), capped: false };
  });
  return claim.immediate();
}

/** Lease one due pending receipt before network I/O. The lease itself is stored
 * in next_attempt_at, so duplicate emitters and retry sweeps cannot concurrently
 * spend multiple retry attempts for the same durable identity. */
export function claimSessionDeliveryAttempt(
  deliveryId: string,
  now: number,
  leaseMs: number,
): SessionDelivery | undefined {
  const database = initDb();
  const result = database.prepare(`
    UPDATE callback_deliveries
    SET attempt_count = attempt_count + 1,
        last_attempt_at = ?,
        next_attempt_at = ?,
        last_error = NULL
    WHERE id = ?
      AND status = 'pending'
      AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
  `).run(now, now + Math.max(1, leaseMs), deliveryId, now);
  return result.changes === 1 ? getSessionDelivery(deliveryId) : undefined;
}

/** Give up on a pending delivery now, with `reason` kept on the dead-letter row
 *  for whoever reads the list. A target that will never take it must not be
 *  retried: a retry that lands after a later, deliberate start would wake it. */
export function deadLetterSessionDelivery(deliveryId: string, reason: string): boolean {
  return initDb().prepare(`
    UPDATE callback_deliveries
    SET status = 'dead_letter', next_attempt_at = NULL, last_error = ?, dead_lettered_at = ?,
        attempt_count = MAX(attempt_count, 1), last_attempt_at = COALESCE(last_attempt_at, ?)
    WHERE id = ? AND status = 'pending'
  `).run(reason, Date.now(), Date.now(), deliveryId).changes === 1;
}

export function recordSessionDeliveryFailure(
  deliveryId: string,
  error: string,
  options: { now: number; nextAttemptAt: number; maxAttempts: number },
): SessionDelivery | undefined {
  const database = initDb();
  const update = database.transaction(() => {
    const row = database.prepare(`${CALLBACK_DELIVERY_SELECT} WHERE id = ?`).get(deliveryId) as SessionDeliveryRow | undefined;
    if (!row) return undefined;
    if (row.status !== 'pending') return sessionDeliveryFromRow(row);
    if (row.attemptCount >= options.maxAttempts) {
      database.prepare(`
        UPDATE callback_deliveries
        SET status = 'dead_letter', next_attempt_at = NULL, last_error = ?, dead_lettered_at = ?
        WHERE id = ? AND status = 'pending'
      `).run(error, options.now, deliveryId);
    } else {
      database.prepare(`
        UPDATE callback_deliveries
        SET next_attempt_at = ?, last_error = ?
        WHERE id = ? AND status = 'pending'
      `).run(options.nextAttemptAt, error, deliveryId);
    }
    return getSessionDelivery(deliveryId);
  });
  return update();
}

/** Atomically turn one pending outbox row into the parent notification message
 * and its restart-safe internal queue intent. Accepted retries return the same
 * ids without inserting, emitting, or waking anything again. Completion
 * receipts may share a bounded pending row: this preserves every receipt and
 * banner while preventing a settled backlog from spawning one engine per row. */
export function acceptSessionDelivery(
  deliveryId: string,
  targetSessionId: string,
  sessionKey: string,
): { delivery: SessionDelivery; accepted: boolean; queueCreated: boolean } {
  const database = initDb();
  const accept = database.transaction(() => {
    const row = database.prepare(`${CALLBACK_DELIVERY_SELECT} WHERE id = ?`).get(deliveryId) as SessionDeliveryRow | undefined;
    if (!row) throw new Error(`Callback delivery ${deliveryId} not found`);
    if (row.targetSessionId !== targetSessionId) throw new Error('Session delivery target mismatch');
    if (row.status === 'accepted') return { delivery: sessionDeliveryFromRow(row), accepted: false, queueCreated: false };
    if (row.status === 'dead_letter') throw new Error(`Callback delivery ${deliveryId} is dead-lettered`);

    const delivery = sessionDeliveryFromRow(row);
    const batch = pendingCompletionBatch(database, delivery, targetSessionId, sessionKey);
    const queueItemId = batch?.queueItemId ?? randomUUID();
    const messageId = uuidv4();
    const now = new Date().toISOString();
    if (batch) {
      const updated = database.prepare(
        "UPDATE queue_items SET prompt = ? WHERE id = ? AND status = 'pending'",
      ).run(batch.prompt, batch.queueItemId);
      if (updated.changes !== 1) throw new Error(`Callback completion batch ${batch.queueItemId} lost its pending claim`);
    } else {
      const position = (database.prepare(
        "SELECT COALESCE(MAX(position), 0) + 1 AS pos FROM queue_items WHERE session_key = ? AND status = 'pending'",
      ).get(sessionKey) as { pos: number }).pos;
      database.prepare(`
        INSERT INTO queue_items (
          id, session_id, session_key, prompt, status, internal, position, created_at, dispatch_payload
        ) VALUES (?, ?, ?, ?, 'pending', 1, ?, ?, ?)
      `).run(queueItemId, targetSessionId, sessionKey, delivery.payload.message, position, now, filesDispatchPayload(delivery.payload.attachments));
    }
    database.prepare(`
      INSERT INTO messages (id, session_id, role, content, timestamp, meta, media)
      VALUES (?, ?, 'notification', ?, ?, ?, ?)
    `).run(
      messageId,
      targetSessionId,
      delivery.payload.displayMessage,
      Date.now(),
      delivery.payload.meta ? JSON.stringify(delivery.payload.meta) : null,
      delivery.payload.media?.length ? JSON.stringify(delivery.payload.media) : null,
    );
    if (delivery.payload.block) applyBlockEnvelope(targetSessionId, delivery.payload.block);
    const updated = database.prepare(`
      UPDATE callback_deliveries
      SET status = 'accepted', message_id = ?, queue_item_id = ?, accepted_at = ?,
          next_attempt_at = NULL, last_error = NULL
      WHERE id = ? AND status = 'pending'
    `).run(messageId, queueItemId, now, deliveryId);
    if (updated.changes !== 1) throw new Error(`Callback delivery ${deliveryId} lost its pending claim`);
    return { delivery: getSessionDelivery(deliveryId)!, accepted: true, queueCreated: !batch };
  });
  return accept();
}

// ── Queue items ──────────────────────────────────────────────────────
// Kept re-exported here so the many callers that reach for the turn queue
// through the registry keep working; the rows themselves live in
// queue-item-registry.ts.
export {
  enqueueQueueItem, markQueueItemRunning, markQueueItemCompleted, completePendingQueueItem, markRunningQueueItemsCompletedForSession,
  getQueueItem, cancelQueueItem, withdrawPendingQueueItem, getQueueItems, withdrawAllPendingQueueItems, recoverStaleQueueItems,
  listAllPendingQueueItems, listPendingQueueItemIdsForSession, editPendingQueueItem, promotePendingQueueItem, movePendingQueueItemToHead, type QueueItem,
} from './queue-item-registry.js';
// ── File management ──────────────────────────────────────────────────
// Kept re-exported here so the many callers that reach for a file through the
// registry keep working; the rows themselves live in file-registry.ts.
export { insertFile, getFile, listFiles, deleteFile, setFilePath, type FileMeta } from './file-registry.js';
