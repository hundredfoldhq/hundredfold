import type { Database as DatabaseType } from "better-sqlite3";

/**
 * What Bring over leaves in the change log (call C80): one `config` change on `@operator`'s calendar, whose `after` names the
 * calendar the rows came from and lists their ids, with no words. Nothing else of the old calendar's record moves, so
 * what it says of a thing that has since moved is no longer true of where the thing is, and undoing it is refused.
 */

export const BRING_OVER_ENTITY_ID = "bring-over";

/** Why an earlier change, or run, of this calendar can no longer be taken back, or undefined. */
export const MOVED_AWAY = "Its rows were brought over to the Operator's calendar since, so there is nothing here to put back";

/** Whether rows of this calendar were brought over to another at or after `at`. */
export function movedAwaySince(db: DatabaseType, owner: string, at: string): boolean {
  return db.prepare(
    `SELECT 1 FROM calendar_changes WHERE entity = 'config' AND entity_id = ? AND at >= ? AND json_extract(after, '$.from') = ? LIMIT 1`,
  ).get(BRING_OVER_ENTITY_ID, at, owner) !== undefined;
}
