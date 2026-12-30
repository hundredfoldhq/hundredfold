import crypto from "node:crypto";
import type { Database } from "better-sqlite3";
import type { StoreId } from "./types.js";

export const ACTIVITY_ACTIONS = [
  "write", "deposit", "edit", "move", "archive", "restore", "pin", "unpin", "adopt", "delete", "refused",
] as const;

export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export interface ActivityRecord {
  action: ActivityAction;
  entryId?: string | null;
  /** The entry's store, or for a refusal the caller's write store. Its readers see the row. */
  store?: StoreId | null;
  /** The other store of a move, or the one a refused request named. */
  target?: string | null;
  by: { kind: string; id?: string | null; sessionId?: string | null; todoId?: string | null };
  /** For a refusal its code; for a write the rule that chose the store. */
  rule?: string | null;
  /** Text before and after an edit, or what a refused request was. Never refused text. */
  detail?: Record<string, unknown>;
}

/** Append one line of Activity. It is append-only, and each entry's history. */
export function recordActivity(db: Database, record: ActivityRecord, now: Date): void {
  db.prepare(
    `INSERT INTO memory_activity (ref, at, action, entry_id, store, target, actor_kind, actor, session_id, todo_id, rule, detail)
     VALUES (@ref, @at, @action, @entryId, @store, @target, @actorKind, @actor, @sessionId, @todoId, @rule, @detail)`,
  ).run({
    // The id a reader is given. The row number would tell them how much goes on in stores they may not read.
    ref: `mac_${crypto.randomBytes(6).toString("hex")}`,
    at: now.toISOString(),
    action: record.action,
    entryId: record.entryId ?? null,
    store: record.store ?? null,
    target: record.target ?? null,
    actorKind: record.by.kind,
    actor: record.by.id ?? null,
    sessionId: record.by.sessionId ?? null,
    todoId: record.by.todoId ?? null,
    rule: record.rule ?? null,
    detail: record.detail ? JSON.stringify(record.detail) : null,
  });
}

/** What a refusal records of a request: who, what kind, where, and which rule. There is no place for its text. */
export interface Refusal {
  /** Which store's readers see it, as the caller decides: its write store, or another it names. */
  store: StoreId | null;
  by: ActivityRecord["by"];
  /** The refusal's code. */
  rule: string;
  /** The kind of request, such as `recall` or `write`, and its route. */
  request: { kind: string; route?: string };
  /** The store the request named, as it named it. */
  target?: string;
  entryId?: string;
}

/** A store name comes from the request, so only this much of it is kept. */
const MAX_TARGET_LENGTH = 128;

export function recordRefusal(db: Database, refusal: Refusal, now: Date): void {
  const { store, by, rule, request, target, entryId } = refusal;
  recordActivity(db, {
    action: "refused", store, by, rule, entryId,
    target: target?.slice(0, MAX_TARGET_LENGTH),
    detail: { kind: request.kind, ...(request.route ? { route: request.route } : {}) },
  }, now);
}

export interface ActivityRow {
  /** The order of the lines. It never leaves the gateway. */
  id: number;
  ref: string;
  at: string;
  action: ActivityAction;
  entry_id: string | null;
  store: StoreId | null;
  target: string | null;
  actor_kind: string | null;
  actor: string | null;
  session_id: string | null;
  todo_id: string | null;
  rule: string | null;
  detail: string | null;
}

/** An entry's history, oldest first: every change made to it. A refused request changed nothing and is no part of it. */
/**
 * 1 where the pin an entry of `memory_entries` has was made by a session, read from its last `pin` line. Anything else,
 * no line included, counts as a person's. `pinned_by` cannot say: an agent may be named as a person's slot reads.
 */
export const PINNED_BY_SESSION_SQL = `coalesce((SELECT actor_kind IN ('employee', 'session') FROM memory_activity
  WHERE memory_activity.entry_id = memory_entries.id AND action = 'pin' ORDER BY memory_activity.id DESC LIMIT 1), 0)`;

export function pinnedBySession(db: Database, entryId: string): boolean {
  return db.prepare(`SELECT ${PINNED_BY_SESSION_SQL} FROM memory_entries WHERE id = ?`).pluck().get(entryId) === 1;
}

export function entryHistory(db: Database, entryId: string): ActivityRow[] {
  return db.prepare("SELECT * FROM memory_activity WHERE entry_id = ? AND action <> 'refused' ORDER BY id").all(entryId) as ActivityRow[];
}
