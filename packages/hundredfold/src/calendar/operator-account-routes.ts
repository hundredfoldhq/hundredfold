import type { Database as DatabaseType } from "better-sqlite3";
import { calendarOn } from "../shared/calendar-config.js";
import { initDb } from "../shared/db.js";
import { json } from "../gateway/route-helpers.js";
import {
  leavesNobodyPlanned, NotAnOwnerError, reconcile, setOperatorAccount, viewOperatorAccount,
} from "./operator-account.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { updateOwnerSettings } from "./store.js";
import { turnOnCalendar } from "./turn-on.js";
import type { CalendarCaller } from "./caller.js";
import { CalendarError, readCalendarBody, type CalendarRequest, type CalendarRoute } from "./request.js";

/**
 * Which account is the operator's (call C60), asked and set by an owner account in Settings → Calendar. Any owner
 * account may set it, and no session: every signed-in owner counts as the operator, so the gateway cannot tell
 * whose word an agent would be passing on.
 */

function owner(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  if (caller.kind !== "person" || !caller.operator) {
    throw new CalendarError(403, "calendar_owner_forbidden", "Only an owner account chooses which account is the operator's");
  }
}

function read(r: CalendarRequest): void {
  if (!r.deps.caller()) return;
  owner(r);
  json(r.res, viewOperatorAccount(initDb(), r.deps.getConfig(), r.deps.home));
}

/** Who chose, as the record keeps it: the signed-in account's slot, and for the gateway token, which is nobody's, its own word. */
export function chosenBy(caller: CalendarCaller): string {
  return caller.kind === "person" && caller.slot.startsWith("user:") ? caller.slot : "gateway-token";
}

/** Sets the account, and says whether `@operator`'s calendar has to be turned on for it: the page says so before the choice. */
function choose(db: DatabaseType, accountId: string | null, by: string): boolean {
  const turnsOn = accountId !== null && leavesNobodyPlanned(db, accountId);
  try {
    setOperatorAccount(db, accountId, by);
  } catch (error) {
    if (error instanceof NotAnOwnerError) throw new CalendarError(400, "calendar_invalid", error.message);
    throw error;
  }
  return turnsOn;
}

async function write(r: CalendarRequest): Promise<void> {
  if (!r.deps.caller()) return;
  owner(r);
  const body = await readCalendarBody(r.req, r.res);
  if (!body) return;
  const accountId = body.accountId;
  if (accountId !== null && typeof accountId !== "string") {
    throw new CalendarError(400, "calendar_invalid", "accountId must be an account id or null");
  }
  const db = initDb();
  const config = r.deps.getConfig();
  const turnsOn = choose(db, accountId, chosenBy(r.deps.caller()!));
  if (turnsOn && calendarOn(config)) {
    // As the ordinary switch does it, so `@operator`'s calendar gets its file and its hourly job.
    updateOwnerSettings(db, OPERATOR_ASSIGNEE, { enabled: true }, config);
    turnOnCalendar(r, OPERATOR_ASSIGNEE);
  }
  if (calendarOn(config)) {
    reconcile(db, { repair: (calendar) => void r.deps.repair().run(calendar), request: (calendar) => r.deps.repair().request(calendar) }, config, r.deps.home);
  }
  json(r.res, viewOperatorAccount(db, config, r.deps.home));
}

export const OPERATOR_ACCOUNT_ROUTES: readonly CalendarRoute[] = [
  { method: "GET", pattern: "/api/calendar/operator-account", run: read },
  { method: "PATCH", pattern: "/api/calendar/operator-account", run: write },
];
