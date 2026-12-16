import { calendarOn } from "../shared/calendar-config.js";
import { initDb } from "../shared/db.js";
import { json } from "../gateway/route-helpers.js";
import {
  NotAnOwnerError, reconcile, setOperatorAccount, viewOperatorAccount,
} from "./operator-account.js";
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
  json(r.res, viewOperatorAccount(initDb(), r.deps.home));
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
  try {
    setOperatorAccount(db, accountId, r.deps.caller()!.actor);
  } catch (error) {
    if (error instanceof NotAnOwnerError) throw new CalendarError(400, "calendar_invalid", error.message);
    throw error;
  }
  const config = r.deps.getConfig();
  if (calendarOn(config)) {
    reconcile(db, { repair: (calendar) => void r.deps.repair().run(calendar), request: (calendar) => r.deps.repair().request(calendar) }, config, r.deps.home);
  }
  json(r.res, viewOperatorAccount(db, r.deps.home));
}

export const OPERATOR_ACCOUNT_ROUTES: readonly CalendarRoute[] = [
  { method: "GET", pattern: "/api/calendar/operator-account", run: read },
  { method: "PATCH", pattern: "/api/calendar/operator-account", run: write },
];
