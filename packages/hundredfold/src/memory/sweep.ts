import type { Database } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { recordActivity } from "./activity.js";
import { archiveRow, type EntryRow } from "./entries.js";
import { announce } from "./live.js";
import { ARCHIVE_FLOOR, STRENGTH_SQL } from "./strength.js";

const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Archive every live, unpinned entry that has faded below the floor. Answers how many. */
export function sweepFaded(db: Database, now: Date): number {
  const archived = db.transaction((): EntryRow[] => {
    const faded = db.prepare(
      `SELECT * FROM memory_entries WHERE archived_at IS NULL AND pinned_at IS NULL AND ${STRENGTH_SQL} < ${ARCHIVE_FLOOR}`,
    ).all({ now: now.toISOString() }) as EntryRow[];
    for (const row of faded) {
      archiveRow(db, row, "faded", now);
      recordActivity(db, { action: "archive", entryId: row.id, store: row.store, by: { kind: "gateway" }, rule: "faded" }, now);
    }
    return faded;
  }).immediate();
  for (const row of archived) announce("archived", row.id, row.store);
  return archived.length;
}

/**
 * The daily sweep: once at start and then every day, while `on` says memory is. `on` is asked each time, so turning
 * memory on or off needs no restart. Returns the stop.
 */
export function startMemorySweep(on: () => boolean, now: () => Date = () => new Date()): () => void {
  const run = (): void => {
    try {
      if (!on()) return;
      const archived = sweepFaded(initDb(), now());
      if (archived > 0) logger.info(`memory: archived ${archived} faded entries`);
    } catch (err) {
      logger.warn(`memory: the daily sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  run();
  const timer = setInterval(run, SWEEP_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
