import type { Database as DatabaseType } from "better-sqlite3";
import { parseChange, type CalendarChange } from "./changes.js";

/** Reading `calendar_changes` one change at a time. Its rows are in the order they were written. */

export const CHANGE_SELECT = `SELECT id, owner, at, actor, source, entity, entity_id AS entityId, before, after, reason FROM calendar_changes`;

const parsed = (row: unknown): CalendarChange | undefined => (row === undefined ? undefined : parseChange(row));

export const readChange = (db: DatabaseType, id: string): CalendarChange | undefined =>
  parsed(db.prepare(`${CHANGE_SELECT} WHERE id = ?`).get(id));

/** The latest change to a block, which taking back undoes. */
export const lastChangeOf = (db: DatabaseType, blockId: string): string =>
  db.prepare("SELECT id FROM calendar_changes WHERE entity = 'block' AND entity_id = ? ORDER BY rowid DESC LIMIT 1").pluck().get(blockId) as string;

const ROW_OF = "(SELECT rowid FROM calendar_changes WHERE id = ?)";

export const changeBefore = (db: DatabaseType, change: CalendarChange): CalendarChange | undefined =>
  parsed(db.prepare(`${CHANGE_SELECT} WHERE rowid < ${ROW_OF} ORDER BY rowid DESC LIMIT 1`).get(change.id));

export const changeAfter = (db: DatabaseType, change: CalendarChange): CalendarChange | undefined =>
  parsed(db.prepare(`${CHANGE_SELECT} WHERE rowid > ${ROW_OF} ORDER BY rowid LIMIT 1`).get(change.id));

/** Whether two changes were written together, as one change set. */
export const ofOneSet = (one: CalendarChange, other: CalendarChange): boolean =>
  one.owner === other.owner && one.at === other.at && one.actor === other.actor && one.source === other.source;

/** What was changed on the same thing since, for one reason. */
export const laterFor = (db: DatabaseType, { id, entity, entityId }: CalendarChange, reason: string): CalendarChange[] =>
  db.prepare(`${CHANGE_SELECT} WHERE entity = ? AND entity_id = ? AND reason = ? AND rowid > ${ROW_OF}`)
    .all(entity, entityId, reason, id).map(parseChange);

/** A change that says when a block is: it was added, or its start or end changed. */
export const SETS_TIME = `after IS NOT NULL AND (before IS NULL OR json_extract(before, '$.start') <> json_extract(after, '$.start')
  OR json_extract(before, '$.end') <> json_extract(after, '$.end'))`;
