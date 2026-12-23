import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Rows the private-board tests write directly: the routes that make a board private are a later stream's, and the
 * reading rules take the tables as they find them.
 */

const AT = "2026-01-01T00:00:00.000Z";

export function makePrivate(db: DatabaseType, department: string, opts: { personalOwner?: string; changedBy?: string } = {}): void {
  db.prepare("INSERT OR REPLACE INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES (?, 1, ?, ?, ?)")
    .run(department, opts.personalOwner ?? null, opts.changedBy ?? "@operator", AT);
}

export function grantEmployee(db: DatabaseType, department: string, employee: string): void {
  db.prepare("INSERT OR REPLACE INTO board_employee_grants (department, employee, granted_by, granted_at) VALUES (?, ?, '@operator', ?)")
    .run(department, employee, AT);
}

export function markSession(db: DatabaseType, sessionId: string, department: string): void {
  db.prepare("INSERT OR IGNORE INTO session_private_marks (session_id, department, first_at, last_at) VALUES (?, ?, ?, ?)")
    .run(sessionId, department, AT, AT);
}

export function clearPrivacy(db: DatabaseType): void {
  for (const table of ["board_privacy", "board_employee_grants", "session_requesters", "session_private_marks"]) db.exec(`DELETE FROM ${table}`);
}

/** The same path segment with its first letter percent-encoded, which a route decodes to the same id. */
export const encodedId = (id: string): string => `%${id.charCodeAt(0).toString(16)}${id.slice(1)}`;

/** What the calendar writes by itself: neither somebody's title nor somebody's reason. */
const CALENDAR_OWN = new Set(["Busy", "Time off", "Days off", "Work hours", "Any time", "Placed by hand", "Moved by hand", "Quick fix", "Undone",
  "Run undone", "Re-planned from now", "Made room to undo a run", "Moved to a later day to lighten this one"]);
const isSomebodysWordsDefault = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && !CALENDAR_OWN.has(value) && !/^Skipped \d{4}-\d{2}-\d{2}$/.test(value);

interface Held {
  owner: string;
  entity: string;
  id: string;
  field: string;
  side: "live" | "before" | "after" | "reason";
  changeId: string | null;
  words: string;
}

type Words = (value: unknown) => value is string;
type Image = Record<string, unknown> | null;

const parse = (image: string | null): Image => (image === null ? null : JSON.parse(image) as Record<string, unknown>);

/** Writes one row of `calendar_private_words`, held to `boards`. */
function keep(db: DatabaseType, boards: readonly string[], held: Held): void {
  db.prepare(`INSERT INTO calendar_private_words (id, owner, entity, entity_id, field, side, change_id, words, boards, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(`pw_${randomUUID().replace(/-/g, "").slice(0, 12)}`, held.owner, held.entity, held.id, held.field, held.side, held.changeId, held.words, JSON.stringify(boards), AT);
}

/** The live rows: a busy block's title and note, and a day's reason, move into the table and are null on the row. */
function holdLive(db: DatabaseType, boards: readonly string[], isWords: Words): void {
  const noted = new Set(db.prepare("SELECT busy_id FROM calendar_busy_kinds").pluck().all() as string[]);
  const busy = db.prepare("SELECT id, owner, title, reason FROM calendar_busy_blocks").all() as Array<{ id: string; owner: string; title: string | null; reason: string | null }>;
  for (const row of busy) {
    const [title, note] = [isWords(row.title), noted.has(row.id) && isWords(row.reason)];
    if (title) keep(db, boards, { owner: row.owner, entity: "busy", id: row.id, field: "title", side: "live", changeId: null, words: row.title! });
    if (note) keep(db, boards, { owner: row.owner, entity: "busy", id: row.id, field: "note", side: "live", changeId: null, words: row.reason! });
    db.prepare("UPDATE calendar_busy_blocks SET title = CASE WHEN ? THEN NULL ELSE title END, reason = CASE WHEN ? THEN NULL ELSE reason END WHERE id = ?")
      .run(Number(title), Number(note), row.id);
  }
  const days = db.prepare("SELECT owner, date, reason FROM calendar_day_overrides").all() as Array<{ owner: string; date: string; reason: string | null }>;
  for (const row of days.filter((day) => isWords(day.reason))) {
    keep(db, boards, { owner: row.owner, entity: "override", id: `${row.owner}/${row.date}`, field: "reason", side: "live", changeId: null, words: row.reason! });
    db.prepare("UPDATE calendar_day_overrides SET reason = NULL WHERE owner = ? AND date = ?").run(row.owner, row.date);
  }
}

/** A busy image with the words it holds taken out. */
function emptied(image: Image, isWords: Words): void {
  for (const field of ["title", "note"]) if (image && isWords(image[field])) image[field] = null;
}

/** The words a change's after image says a thing has now: a busy block's title and note, or the reason a day was given. */
function wordsAfter(change: { entity: string; reason: string | null }, after: Image, isWords: Words): Record<string, string> {
  if (after === null) return {};
  if (change.entity === "override") return isWords(change.reason) ? { reason: change.reason } : {};
  if (change.entity !== "busy") return {};
  const found: Record<string, string> = {};
  for (const field of ["title", "note"]) {
    const value = after[field];
    if (isWords(value)) found[field] = value;
  }
  return found;
}

/** Each change: its own reason, and the words a thing had before and after it, with the images and the reason left null. */
function holdChanges(db: DatabaseType, boards: readonly string[], isWords: Words): void {
  const previous = new Map<string, Record<string, string>>();
  const changes = db.prepare("SELECT id, owner, entity, entity_id AS entityId, before, after, reason FROM calendar_changes ORDER BY rowid").all() as Array<{
    id: string; owner: string; entity: string; entityId: string; before: string | null; after: string | null; reason: string | null }>;
  for (const change of changes) {
    const [before, after] = [parse(change.before), parse(change.after)];
    const thing = { owner: change.owner, entity: change.entity, id: change.entityId, changeId: change.id };
    if (isWords(change.reason)) keep(db, boards, { ...thing, field: "reason", side: "reason", words: change.reason });
    const key = `${change.entity}/${change.entityId}`;
    const now = wordsAfter(change, after, isWords);
    for (const [field, words] of Object.entries(previous.get(key) ?? {})) keep(db, boards, { ...thing, field, side: "before", words });
    for (const [field, words] of Object.entries(now)) keep(db, boards, { ...thing, field, side: "after", words });
    previous.set(key, now);
    if (change.entity === "busy") for (const image of [before, after]) emptied(image, isWords);
    db.prepare("UPDATE calendar_changes SET before = ?, after = ?, reason = ? WHERE id = ?").run(
      before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after), isWords(change.reason) ? null : change.reason, change.id);
  }
}

/**
 * Turns the words on a calendar into private words held to `boards`, as the rows stood when the gateway still made them from
 * what a marked session wrote: the row, the change record and its images hold null, and `calendar_private_words` holds the words,
 * live and as each change's before, after and reason. No write makes private words any more, so a test of how existing ones read, undo
 * or are replaced writes ordinary words and then calls this. `isWords` says which texts are somebody's words; by default every
 * title, note and reason that the calendar did not write itself.
 */
export function holdWords(db: DatabaseType, boards: readonly string[], isWords: (value: string) => boolean = () => true): void {
  const words = (value: unknown): value is string => isSomebodysWordsDefault(value) && isWords(value);
  holdLive(db, boards, words);
  holdChanges(db, boards, words);
}
