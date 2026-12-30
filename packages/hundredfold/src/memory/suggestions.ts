/**
 * Suggestions (data-model.md, `memory_suggestions`): a proposed move, a flag on an entry that looks personal, or a pair of
 * duplicates. One is open per entry, kind and target. It goes stale when its entry is edited, moved or archived, and so
 * does a duplicate whose other entry is. It decides nothing itself, and asks nobody's rights: that is its callers'.
 */
import crypto from "node:crypto";
import type { Database } from "better-sqlite3";
import type { StoreId } from "./types.js";

export const SUGGESTION_KINDS = ["move", "personal", "duplicate"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];
export type SuggestionSource = "import" | "api" | "check";
export type SuggestionState = "open" | "accepted" | "changed" | "rejected" | "stale";

export const MAX_NOTE_LENGTH = 280;

export interface SuggestionRow {
  id: string;
  entry_id: string;
  kind: SuggestionKind;
  /** A store for a `move`, the older entry's id for a `duplicate`, null for a flag. */
  target: StoreId | string | null;
  source: SuggestionSource;
  note: string | null;
  state: SuggestionState;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
  text_hash: string;
}

export interface Raise {
  entry: { id: string; text: string };
  kind: SuggestionKind;
  target: string | null;
  source: SuggestionSource;
  note?: string | null;
}

const hashOf = (text: string): string => crypto.createHash("sha256").update(text).digest("hex").slice(0, 32);

/**
 * File a suggestion and answer its id. The same one again, open or rejected while the entry said what it says now,
 * answers that one and changes nothing. To a check, one that was accepted or changed is decided as much as one that was
 * rejected: it would otherwise return after every move or restore.
 */
export function raiseSuggestion(db: Database, raise: Raise, now: Date): string {
  const { entry, kind, target, source, note } = raise;
  const textHash = hashOf(entry.text);
  const same = db.prepare(
    // `+target` keeps this on the entry's index: a store's name is the target of thousands.
    `SELECT id FROM memory_suggestions WHERE entry_id = ? AND kind = ? AND +target IS ?
       AND (state = 'open' OR (text_hash = ? AND (state = 'rejected' OR (? = 'check' AND state IN ('accepted', 'changed')))))
     ORDER BY state = 'open' DESC LIMIT 1`,
  ).pluck().get(entry.id, kind, target, textHash, source) as string | undefined;
  if (same !== undefined) return same;
  const id = `mss_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare(
    `INSERT INTO memory_suggestions (id, entry_id, kind, target, source, note, state, created_at, text_hash)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
  ).run(id, entry.id, kind, target, source, note || null, now.toISOString(), textHash);
  return id;
}

export function findSuggestion(db: Database, id: string): SuggestionRow | undefined {
  return db.prepare("SELECT * FROM memory_suggestions WHERE id = ?").get(id) as SuggestionRow | undefined;
}

/**
 * What this entry says, or whether it is there, has changed, so the deposits once found to repeat it are compared again.
 * A change of their own makes them due without this.
 */
export function recheckDuplicatesOf(db: Database, entryId: string): void {
  db.prepare(
    `UPDATE memory_checks SET duplicate_due = 1, duplicate_waits = 0, duplicate_at = 0 WHERE entry_id IN
       (SELECT s.entry_id FROM memory_suggestions AS s JOIN memory_entries AS e ON e.id = s.entry_id
         WHERE s.target = ? AND s.kind = 'duplicate' AND e.archived_at IS NULL)`,
  ).run(entryId);
}

/** The entry was edited, moved or archived, so nothing open about it, or naming it as a duplicate, still stands. */
export function staleSuggestions(db: Database, entryId: string): void {
  recheckDuplicatesOf(db, entryId);
  // `+state` keeps this on the two entry indexes. By state it would read every open suggestion for each entry that moves.
  db.prepare(
    `UPDATE memory_suggestions SET state = 'stale'
      WHERE +state = 'open' AND (entry_id = @entryId OR (kind = 'duplicate' AND target = @entryId))`,
  ).run({ entryId });
}

/** The entry is deleted for good: nothing about it is kept, and no note that may quote it. */
export function forgetSuggestions(db: Database, entryId: string): void {
  db.prepare("DELETE FROM memory_suggestions WHERE entry_id = @entryId OR (kind = 'duplicate' AND target = @entryId)").run({ entryId });
}

/** `open` becomes what was decided. False when it is no longer open. */
export function closeSuggestion(
  db: Database,
  decision: { id: string; state: "accepted" | "changed" | "rejected"; by: string | null },
  now: Date,
): boolean {
  return db.prepare("UPDATE memory_suggestions SET state = ?, decided_by = ?, decided_at = ? WHERE id = ? AND state = 'open'")
    .run(decision.state, decision.by, now.toISOString(), decision.id).changes === 1;
}
