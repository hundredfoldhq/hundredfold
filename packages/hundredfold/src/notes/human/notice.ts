import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";
import type { CronJob } from "../../shared/types.js";
import { noticeCronJobs, noticeHooks } from "./authors.js";

/**
 * A record of text kept in a file, which is written first: a record that cannot be written stops neither the save, the boot
 * nor the reload. Words left with no record read as unrecorded.
 */
export function keepRecord(write: () => void): void {
  try {
    write();
  } catch (err) {
    logger.warn(`Could not record who wrote the jobs or hooks: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The gateway has just read jobs or hooks from their file, at boot or because the file changed: keep note of words no route recorded (authors.ts). */
export function noticeFileTexts({ jobs, hooks }: { jobs?: readonly CronJob[]; hooks?: unknown }): void {
  keepRecord(() => {
    if (jobs) noticeCronJobs(initDb(), jobs);
    if (hooks) noticeHooks(initDb(), hooks);
  });
}
