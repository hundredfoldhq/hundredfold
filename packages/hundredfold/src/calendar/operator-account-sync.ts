import type { Database as DatabaseType } from "better-sqlite3";
import { calendarOn } from "../shared/calendar-config.js";
import { logger } from "../shared/logger.js";
import { chooseOnlyOwner, onOperatorAccountChange, reconcile, standsForOperator, type Reconciler } from "./operator-account.js";
import { readOperatorAccount } from "./todo-schedule.js";
import type { CalendarConfigSource } from "./store.js";

export interface OperatorAccountSyncOptions {
  db: () => DatabaseType;
  repair: Reconciler;
  config: () => CalendarConfigSource;
  home?: string;
}

/**
 * Keeps the calendars matching which account is the operator's (call C60). It hands `scheduleOwnerOf` its reader, so
 * from here on the Todos of that account are on `@operator`'s calendar; makes a lone owner the operator's if nobody
 * chose; and makes the calendars match, at boot and whenever an account is created or changed.
 */
export function startOperatorAccountSync(options: OperatorAccountSyncOptions): () => void {
  readOperatorAccount((slot) => standsForOperator(options.db(), slot));
  const run = (): void => {
    try {
      const db = options.db();
      chooseOnlyOwner(db);
      if (calendarOn(options.config())) reconcile(db, options.repair, options.config(), options.home);
    } catch (error) {
      logger.warn(`[calendar] could not match the calendars to the operator's account: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  run();
  return onOperatorAccountChange(run);
}
