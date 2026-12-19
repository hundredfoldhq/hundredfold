import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import type { HookActor } from "../board-hooks/types.js";
import { isHeldWriter } from "../sessions/held/author.js";
import { logger } from "../shared/logger.js";
import { keepSides, type Held } from "./privacy/words.js";

/**
 * Every write to a calendar is a change set (FR-072): the writes and their `calendar_changes` rows commit together,
 * and this is the one place a set commits, so what follows a change (repair, live updates) hears of it here.
 */

export type ChangeSource = "web" | "tool" | "api" | "sync" | "placer" | "run";
export type ChangeEntity = "block" | "busy" | "override" | "todo_schedule" | "schedule" | "series" | "config" | "event";

export interface ChangeAuthor {
  /** `user:<id>`, `@operator`, `employee:<slug>`, `session:<id>`, `placer`, `run:<id>` or `google`. */
  actor: string;
  source: ChangeSource;
  reason?: string | null;
  /** The session that made it, which `actor` does not say when it names the session's employee. */
  sessionId?: string;
}

export interface CalendarChange {
  id: string;
  owner: string;
  at: string;
  actor: string;
  source: ChangeSource;
  entity: ChangeEntity;
  entityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
}

export interface RecordNote {
  why?: string;
  held?: Held;
}

export interface ChangeSet {
  readonly owner: string;
  readonly actor: string;
  readonly sessionId?: string;
  readonly at: string;
  /**
   * Record one write; returns the new version of what it wrote, which counts its changes. `why` is this row's own
   * reason, recorded when whoever made the set gave none; with `held`, what the images leave out: the private words of
   * the thing before and after (C57).
   */
  record(entity: ChangeEntity, entityId: string, before: object | null, after: object | null, why?: string | RecordNote): number;
}

export interface CommittedSet {
  owner: string;
  source: ChangeSource;
  sessionId?: string;
  changes: CalendarChange[];
}

type Listener = (set: CommittedSet) => void;

const listeners = new Set<Listener>();

/** Hear each committed change set once, however many rows it wrote. Returns the way to stop. */
export function onCalendarChanges(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function announce(set: CommittedSet): void {
  for (const listener of listeners) {
    try {
      listener(set);
    } catch (error) {
      logger.warn(`[calendar] a change listener failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** A Todo whose place in the at-risk list (`at_risk`, `will_miss`) changed when its calendar was last placed. */
export interface DeadlineMove {
  todoId: string;
  from: "at_risk" | "will_miss" | null;
  to: "at_risk" | "will_miss" | null;
}

/** `causes` is whoever's changes the calendar was placed for; none when only time had passed. */
type DeadlineListener = (owner: string, moves: DeadlineMove[], causes: readonly HookActor[]) => void;

const deadlineListeners = new Set<DeadlineListener>();

/** Hear when the at-risk list of a calendar changed. Returns the way to stop. */
export function onDeadlineChanges(listener: DeadlineListener): () => void {
  deadlineListeners.add(listener);
  return () => void deadlineListeners.delete(listener);
}

/** Tell the listeners of the Todos that entered or left the at-risk list; once the write is committed, as change sets are. */
export function announceDeadlineChanges(db: DatabaseType, owner: string, moves: DeadlineMove[], causes: readonly HookActor[] = []): void {
  if (moves.length === 0) return;
  const tell = () => {
    for (const listener of deadlineListeners) {
      try {
        listener(owner, moves, causes);
      } catch (error) {
        logger.warn(`[calendar] a deadline listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  if (db.inTransaction) queueMicrotask(tell);
  else tell();
}

export function changeVersion(db: DatabaseType, entity: ChangeEntity, entityId: string): number {
  return db.prepare("SELECT COUNT(*) FROM calendar_changes WHERE entity = ? AND entity_id = ?").pluck().get(entity, entityId) as number;
}

function insertChange(db: DatabaseType, change: CalendarChange): void {
  const json = (value: Record<string, unknown> | null) => (value === null ? null : JSON.stringify(value));
  db.prepare(
    `INSERT INTO calendar_changes (id, owner, at, actor, source, entity, entity_id, before, after, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(change.id, change.owner, change.at, change.actor, change.source, change.entity, change.entityId,
    json(change.before), json(change.after), change.reason);
}

/** A board member's employee's change keeps its session beside it (`calendar_change_sessions`): `actor` names only the employee. */
function keepSession(db: DatabaseType, changeId: string, sessionId: string | undefined): void {
  if (sessionId && isHeldWriter(sessionId)) {
    db.prepare("INSERT OR REPLACE INTO calendar_change_sessions (change_id, session_id) VALUES (?, ?)").run(changeId, sessionId);
  }
}

function changeSetFor(db: DatabaseType, owner: string, author: ChangeAuthor, changes: CalendarChange[]): ChangeSet {
  const at = new Date().toISOString();
  return {
    owner,
    actor: author.actor,
    sessionId: author.sessionId,
    at,
    record(entity, entityId, before, after, note) {
      const { why, held } = typeof note === "string" ? { why: note, held: undefined } : note ?? {};
      const change: CalendarChange = {
        id: `chg_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        owner, at, actor: author.actor, source: author.source, entity, entityId,
        before: before as Record<string, unknown> | null,
        after: after as Record<string, unknown> | null,
        reason: (author.reason ?? why) ?? null,
      };
      insertChange(db, change);
      keepSession(db, change.id, author.sessionId);
      changes.push(change);
      if (held) keepSides(db, change, held);
      return changeVersion(db, entity, entityId);
    },
  };
}

/** Run `write` and its change rows in one transaction, then tell the listeners of what was written. */
export function commitChangeSet<T>(db: DatabaseType, owner: string, author: ChangeAuthor, write: (set: ChangeSet) => T): T {
  const nested = db.inTransaction;
  const changes: CalendarChange[] = [];
  const value = db.transaction(() => write(changeSetFor(db, owner, author, changes))).immediate();
  if (changes.length === 0) return value;
  const committed = { owner, source: author.source, sessionId: author.sessionId, changes };
  // Inside a caller's transaction the set is not committed yet; it is by the time the current task ends.
  if (nested) queueMicrotask(() => announce(committed));
  else announce(committed);
  return value;
}

interface ChangeRow extends Omit<CalendarChange, "entityId" | "before" | "after"> {
  entityId: string;
  before: string | null;
  after: string | null;
}

/** A change as the calendar keeps it, from a row that names its columns as `CalendarChange` does. */
export function parseChange(row: unknown): CalendarChange {
  const stored = row as ChangeRow;
  const parse = (text: string | null) => (text === null ? null : (JSON.parse(text) as Record<string, unknown>));
  return { ...stored, before: parse(stored.before), after: parse(stored.after) };
}

/** A calendar's block changes after `since`, oldest first. */
export function blockChangesSince(db: DatabaseType, owner: string, since: string | null): CalendarChange[] {
  const rows = db.prepare(
    `SELECT id, owner, at, actor, source, entity, entity_id AS entityId, before, after, reason FROM calendar_changes
      WHERE owner = ? AND entity = 'block' AND at > ? ORDER BY at, rowid`,
  ).all(owner, since ?? "");
  return rows.map(parseChange);
}
