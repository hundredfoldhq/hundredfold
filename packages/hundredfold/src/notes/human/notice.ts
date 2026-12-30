import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";
import type { CronJob } from "../../shared/types.js";
import { noticeCronJobs, noticeHooks } from "./authors.js";

/**
 * The gateway has just read jobs or hooks from their file, at boot or because the file changed: keep note of words no route
 * recorded (authors.ts). A record that cannot be written stops neither the boot nor the reload.
 */
export function noticeFileTexts({ jobs, hooks }: { jobs?: readonly CronJob[]; hooks?: unknown }): void {
  try {
    if (jobs) noticeCronJobs(initDb(), jobs);
    if (hooks) noticeHooks(initDb(), hooks);
  } catch (err) {
    logger.warn(`Could not record who wrote the jobs or hooks: ${err instanceof Error ? err.message : String(err)}`);
  }
}
