import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { changeVersion, type ChangeSet } from "./changes.js";
import { dropLiveWords, liveWords, setLiveWords, type Held, type WordPatch } from "./privacy/words.js";
import type { BlockSource, OverrideKind, PlacerRepeat } from "./placer/types.js";
import type { Weekly } from "./time.js";
import { prepared } from "./prepared.js";

/**
 * Reads and writes of busy time, day overrides, work blocks and schedules. Every write takes the change set it
 * belongs to and records itself there (FR-072), so nothing on a calendar changes without a row saying who did it.
 */

export const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

/* ── Busy time ──────────────────────────────────────────────────────────────── */

/** What a busy row is (plan call C68): `unavailable` is the plain one, and all-day rows of it are Days off. */
export type BusyKind = "unavailable" | "block" | "event";

export interface BusyBlock {
  id: string;
  owner: string;
  /** Null when it was given none: it reads as "Busy" wherever it is shown (plan call C44). */
  title: string | null;
  start: string;
  end: string;
  /** An all-day busy block is Days off. */
  allDay: boolean;
  repeat: PlacerRepeat | null;
  bufferBeforeMin: number | null;
  bufferAfterMin: number | null;
  createdBy: string;
  kind: BusyKind;
  /** Whether the row's `reason` column is its note: false for a row from before kinds, whose reason is never a note. */
  noted: boolean;
  /** Why it is blocked, for the person: stored in the `reason` column, null when the row has none or is not `noted`. */
  note: string | null;
}

const BUSY_SELECT = `SELECT b.id, b.owner, b.title, b."start" AS start, b."end" AS "end", b.all_day AS allDay, b.repeat,
  b.buffer_before_min AS bufferBeforeMin, b.buffer_after_min AS bufferAfterMin, b.created_by AS createdBy, b.reason AS reason, k.kind AS kind
  FROM calendar_busy_blocks b LEFT JOIN calendar_busy_kinds k ON k.busy_id = b.id`;

type BusyRow = Omit<BusyBlock, "allDay" | "repeat" | "kind" | "noted" | "note"> & {
  allDay: number; repeat: string | null; kind: BusyKind | null; reason: string | null;
};

function busyOf({ reason, kind, ...row }: BusyRow): BusyBlock {
  return {
    ...row, allDay: row.allDay === 1, repeat: row.repeat === null ? null : (JSON.parse(row.repeat) as PlacerRepeat),
    kind: kind ?? "unavailable", noted: kind !== null, note: kind === null ? null : reason,
  };
}

export function listBusy(db: DatabaseType, owner: string): BusyBlock[] {
  return (db.prepare(`${BUSY_SELECT} WHERE b.owner = ? ORDER BY b."start", b.id`).all(owner) as BusyRow[]).map(busyOf);
}

export function readBusy(db: DatabaseType, id: string): BusyBlock | undefined {
  const row = db.prepare(`${BUSY_SELECT} WHERE b.id = ?`).get(id) as BusyRow | undefined;
  return row && busyOf(row);
}

/**
 * What a change record says of busy time. `kind` and `note` are in every image written now; a change from before them
 * has neither, and reads as Unavailable with the note left as it is (`isStill` looks only at what an image holds).
 */
const busyImage = ({ title, start, end, allDay, repeat, bufferBeforeMin, bufferAfterMin, kind, note }: BusyBlock) =>
  ({ title, start, end, allDay, repeat, bufferBeforeMin, bufferAfterMin, kind, note });

/** What a write left of a thing's private words, or nothing to keep when there were none before or after (C57). */
function heldBy(before: ReturnType<typeof liveWords>, after: ReturnType<typeof liveWords>): Held | undefined {
  return before.size > 0 || after.size > 0 ? { before, after } : undefined;
}

/**
 * Add a busy block, or write it over the one with its id. `words` is what the write does to the block's private words
 * (C56): the row holds null where they are, and a field it leaves out keeps the words it has. The `reason` column is
 * written only when the block is `noted`: an old row's reason is left as it was (C68).
 */
export function writeBusy(db: DatabaseType, set: ChangeSet, block: BusyBlock, words?: WordPatch): number {
  const before = readBusy(db, block.id);
  const wordsBefore = liveWords(db, "busy", block.id);
  db.prepare(
    `INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, repeat, buffer_before_min,
       buffer_after_min, created_by, reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, "start" = excluded."start", "end" = excluded."end",
       all_day = excluded.all_day, repeat = excluded.repeat, buffer_before_min = excluded.buffer_before_min,
       buffer_after_min = excluded.buffer_after_min, reason = CASE WHEN ? = 1 THEN excluded.reason ELSE calendar_busy_blocks.reason END,
       updated_at = excluded.updated_at`,
  ).run(block.id, block.owner, block.title, block.start, block.end, Number(block.allDay),
    block.repeat && JSON.stringify(block.repeat), block.bufferBeforeMin, block.bufferAfterMin, block.createdBy,
    block.noted ? block.note : null, set.at, set.at, Number(block.noted));
  if (block.noted) db.prepare("INSERT OR REPLACE INTO calendar_busy_kinds (busy_id, kind) VALUES (?, ?)").run(block.id, block.kind);
  if (words) setLiveWords(db, { owner: block.owner, entity: "busy", id: block.id }, words);
  return set.record("busy", block.id, before ? busyImage(before) : null, busyImage(block),
    { held: heldBy(wordsBefore, liveWords(db, "busy", block.id)) });
}

/** Deleting takes the block's private words off it; the change holds them for as long as it can be undone (C57.2). */
export function deleteBusy(db: DatabaseType, set: ChangeSet, block: BusyBlock): number {
  const wordsBefore = liveWords(db, "busy", block.id);
  db.prepare("DELETE FROM calendar_busy_blocks WHERE id = ?").run(block.id);
  db.prepare("DELETE FROM calendar_busy_kinds WHERE busy_id = ?").run(block.id);
  dropLiveWords(db, { owner: block.owner, entity: "busy", id: block.id });
  return set.record("busy", block.id, busyImage(block), null, { held: heldBy(wordsBefore, new Map()) });
}

/* ── Day overrides ──────────────────────────────────────────────────────────── */

export interface DayOverride {
  owner: string;
  /** A date in the owner's zone. */
  date: string;
  kind: OverrideKind;
  /** The parts of the day that stay open, for every schedule; empty closes the day. */
  ranges: Array<[string, string]>;
  reason: string | null;
  createdBy: string;
}

const OVERRIDE_SELECT = "SELECT owner, date, kind, ranges, reason, created_by AS createdBy FROM calendar_day_overrides";

type OverrideRow = Omit<DayOverride, "ranges"> & { ranges: string };

const overrideOf = (row: OverrideRow): DayOverride => ({ ...row, ranges: JSON.parse(row.ranges) as Array<[string, string]> });

export function listOverrides(db: DatabaseType, owner: string): DayOverride[] {
  return (db.prepare(`${OVERRIDE_SELECT} WHERE owner = ? ORDER BY date`).all(owner) as OverrideRow[]).map(overrideOf);
}

export function readOverride(db: DatabaseType, owner: string, date: string): DayOverride | undefined {
  const row = db.prepare(`${OVERRIDE_SELECT} WHERE owner = ? AND date = ?`).get(owner, date) as OverrideRow | undefined;
  return row && overrideOf(row);
}

export const overrideId = (owner: string, date: string): string => `${owner}/${date}`;
const overrideImage = ({ date, kind, ranges }: DayOverride) => ({ date, kind, ranges });

export function writeOverride(db: DatabaseType, set: ChangeSet, override: DayOverride, words?: WordPatch): number {
  const before = readOverride(db, override.owner, override.date);
  const thing = { owner: override.owner, entity: "override", id: overrideId(override.owner, override.date) };
  const wordsBefore = liveWords(db, thing.entity, thing.id);
  db.prepare(
    `INSERT OR REPLACE INTO calendar_day_overrides (owner, date, kind, ranges, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(override.owner, override.date, override.kind, JSON.stringify(override.ranges), override.reason, override.createdBy, set.at);
  if (words) setLiveWords(db, thing, words);
  return set.record("override", thing.id, before ? overrideImage(before) : null, overrideImage(override),
    { held: heldBy(wordsBefore, liveWords(db, thing.entity, thing.id)) });
}

export function deleteOverride(db: DatabaseType, set: ChangeSet, override: DayOverride): number {
  const thing = { owner: override.owner, entity: "override", id: overrideId(override.owner, override.date) };
  const wordsBefore = liveWords(db, thing.entity, thing.id);
  db.prepare("DELETE FROM calendar_day_overrides WHERE owner = ? AND date = ?").run(override.owner, override.date);
  dropLiveWords(db, thing);
  return set.record("override", thing.id, overrideImage(override), null, { held: heldBy(wordsBefore, new Map()) });
}

/* ── Work blocks ────────────────────────────────────────────────────────────── */

export interface WorkBlock {
  id: string;
  todoId: string;
  owner: string;
  start: string;
  end: string;
  source: BlockSource;
  pinned: boolean;
  doneMin: number;
  runId: string | null;
  reason: string;
  version: number;
}

const BLOCK_SELECT = `SELECT id, todo_id AS todoId, owner, "start" AS start, "end" AS "end", source, pinned,
  done_min AS doneMin, run_id AS runId, reason, version FROM calendar_work_blocks`;

type BlockRow = Omit<WorkBlock, "pinned"> & { pinned: number };

const blockOf = (row: BlockRow): WorkBlock => ({ ...row, pinned: row.pinned === 1 });

export function listBlocks(db: DatabaseType, owner: string): WorkBlock[] {
  return (db.prepare(`${BLOCK_SELECT} WHERE owner = ? ORDER BY "start", id`).all(owner) as BlockRow[]).map(blockOf);
}

export function readBlock(db: DatabaseType, id: string): WorkBlock | undefined {
  const row = prepared(db, `${BLOCK_SELECT} WHERE id = ?`).get(id) as BlockRow | undefined;
  return row && blockOf(row);
}

/**
 * `runId` says whose words the reason is, so that a block put back is kept from the same readers. Whoever writes other
 * words over a run's clears it.
 */
const blockImage = ({ todoId, start, end, source, pinned, doneMin, reason, runId }: WorkBlock) =>
  ({ todoId, start, end, source, pinned, doneMin, reason, runId });

/** Add a block. One put back keeps its `id`, and takes a version it has not had. */
export function insertBlock(
  db: DatabaseType, set: ChangeSet, block: Omit<WorkBlock, "id" | "owner" | "version">, id = newId("blk"),
): WorkBlock {
  const row: WorkBlock = { ...block, id, owner: set.owner, version: changeVersion(db, "block", id) + 1 };
  prepared(
    db,
    `INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, pinned, done_min, run_id, reason,
       version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.todoId, row.owner, row.start, row.end, row.source, Number(row.pinned), row.doneMin, row.runId,
    row.reason, row.version, set.at, set.at);
  set.record("block", row.id, null, blockImage(row), row.reason);
  return row;
}

/** Write `after` over a block, moving its version on. `why` is the change's reason when it is not the block's. */
export function updateBlock(db: DatabaseType, set: ChangeSet, before: WorkBlock, after: WorkBlock, why?: string): WorkBlock {
  const row: WorkBlock = { ...after, version: before.version + 1 };
  prepared(
    db,
    `UPDATE calendar_work_blocks SET "start" = ?, "end" = ?, source = ?, pinned = ?, done_min = ?, run_id = ?, reason = ?,
       version = ?, updated_at = ? WHERE id = ?`,
  ).run(row.start, row.end, row.source, Number(row.pinned), row.doneMin, row.runId, row.reason, row.version, set.at, row.id);
  set.record("block", row.id, blockImage(before), blockImage(row), why);
  return row;
}

export function deleteBlock(db: DatabaseType, set: ChangeSet, block: WorkBlock, why?: string): void {
  prepared(db, "DELETE FROM calendar_work_blocks WHERE id = ?").run(block.id);
  set.record("block", block.id, blockImage(block), null, why);
}

/* ── Schedules ──────────────────────────────────────────────────────────────── */

export interface ScheduleRow {
  id: string;
  owner: string;
  name: string;
  timeZone: string | null;
  weekly: Weekly;
}

export function readScheduleRow(db: DatabaseType, id: string): ScheduleRow | undefined {
  const row = db.prepare("SELECT id, owner, name, time_zone AS timeZone, weekly FROM calendar_schedules WHERE id = ?").get(id) as
    (Omit<ScheduleRow, "weekly"> & { weekly: string }) | undefined;
  return row && { ...row, weekly: JSON.parse(row.weekly) as Weekly };
}

const scheduleImage = ({ name, timeZone, weekly }: ScheduleRow) => ({ name, timeZone, weekly });

export function writeScheduleRow(db: DatabaseType, set: ChangeSet, schedule: ScheduleRow): number {
  const before = readScheduleRow(db, schedule.id);
  db.prepare(
    `INSERT INTO calendar_schedules (id, owner, name, time_zone, weekly, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, time_zone = excluded.time_zone, weekly = excluded.weekly,
       updated_at = excluded.updated_at`,
  ).run(schedule.id, schedule.owner, schedule.name, schedule.timeZone, JSON.stringify(schedule.weekly), set.at, set.at);
  return set.record("schedule", schedule.id, before ? scheduleImage(before) : null, scheduleImage(schedule));
}

export function deleteScheduleRow(db: DatabaseType, set: ChangeSet, schedule: ScheduleRow): number {
  db.prepare("DELETE FROM calendar_schedules WHERE id = ?").run(schedule.id);
  return set.record("schedule", schedule.id, scheduleImage(schedule), null);
}
