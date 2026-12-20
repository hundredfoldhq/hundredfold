import type { Database as DatabaseType } from "better-sqlite3";
import { spendOfPerson } from "../../calendar/runs/spend.js";
import type { HundredfoldConfig } from "../../shared/types.js";
import { checkMemberTurn, holdForOwner, unknownSince, unknownTurnsOf } from "./allowance-check.js";
import { monthOfPerson } from "./allowance-month.js";
import { readAllowance } from "./member-allowance.js";

/**
 * What the month has cost a member so far, as the one count says it, and the day it starts again. `hold` is what stops their next turn
 * for money, if anything: the limit, or a turn whose cost is not known. The owners' page and the member's own read it from here, so the two
 * never show different figures; only the words of the hold differ, by who is reading.
 */
export function monthFigures(db: DatabaseType, config: HundredfoldConfig, person: string, now: number, reader: "owner" | "member"): Record<string, unknown> {
  const month = monthOfPerson(db, config, person, now);
  const spend = spendOfPerson(db, person, month.since);
  const from = unknownSince(readAllowance(db, person), month.since);
  const verdict = checkMemberTurn(db, config, { person, toolset: "calendar-run", engine: "" }, now);
  const message = verdict.ok ? "" : reader === "owner" ? holdForOwner(db, person, verdict) : verdict.message;
  return {
    hold: verdict.ok ? null : { reason: verdict.reason, message },
    since: month.since, startsAgain: month.startsAgain, timeZone: month.zone,
    costUsd: spend.costUsd, runsCostUsd: spend.runsCostUsd, chatsCostUsd: spend.chatsCostUsd, chats: spend.chats, runs: spend.runs,
    costUnknownTurns: unknownTurnsOf(db, person, from),
  };
}
