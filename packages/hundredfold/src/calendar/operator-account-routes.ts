import type { Database as DatabaseType } from "better-sqlite3";
import { calendarOn } from "../shared/calendar-config.js";
import { initDb } from "../shared/db.js";
import { json } from "../gateway/route-helpers.js";
import { currentAuthDeviceId, revokeAuthSessionsForUser, shouldRequireGatewayAuth } from "../gateway/auth.js";
import {
  leavesNobodyPlanned, NotAnOwnerError, operatorAccountChoices, reconcile, viewOperatorAccount,
} from "./operator-account.js";
import { choiceRefusal, makeChoice, type ChoiceRequest, type Chooser } from "./operator-authority.js";
import { closingList } from "./operator-closing.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { updateOwnerSettings } from "./store.js";
import { turnOnCalendar } from "./turn-on.js";
import type { CalendarCaller } from "./caller.js";
import { CalendarError, readCalendarBody, type CalendarRequest, type CalendarRoute } from "./request.js";

/**
 * Which account is the operator's (calls C60 and C79), asked and set by an owner account in Settings → Calendar. Every owner
 * account reads who it is, who chose it and when, so that one who takes the place first is seen at once. Choosing, confirming,
 * handing over and unsetting follow `operator-authority.ts`, and no agent session may do any of it: every signed-in owner
 * counts as an owner, so the gateway cannot tell whose word an agent would be passing on.
 */

function person(r: CalendarRequest): Extract<CalendarCaller, { kind: "person" }> | undefined {
  const caller = r.deps.caller();
  if (!caller) return undefined;
  if (caller.kind !== "person") {
    throw new CalendarError(403, "calendar_owner_forbidden", "Only an owner account chooses which account is the operator's");
  }
  return caller;
}

function chooserOf(caller: Extract<CalendarCaller, { kind: "person" }>): Chooser {
  if (caller.slot.startsWith("user:")) return { kind: "account", userId: caller.slot.slice("user:".length) };
  return caller.gateway ? { kind: "token" } : { kind: "none" };
}

/** Who chose, as the record keeps it: the signed-in account's slot, and for the gateway token, which is nobody's, its own word. */
export function chosenBy(caller: CalendarCaller): string {
  return caller.kind === "person" && caller.slot.startsWith("user:") ? caller.slot : "gateway-token";
}

function read(r: CalendarRequest): void {
  if (!person(r)) return;
  json(r.res, viewOperatorAccount(initDb(), r.deps.getConfig(), r.deps.home));
}

/** What confirming this account would close and to whom, so the page lists it before its button. */
function closing(r: CalendarRequest): void {
  const caller = person(r);
  if (!caller) return;
  const accountId = r.route.url.searchParams.get("accountId");
  const db = initDb();
  if (!accountId || !operatorAccountChoices(db).some((owner) => owner.id === accountId)) {
    throw new CalendarError(400, "calendar_invalid", "accountId must be an active owner account");
  }
  json(r.res, closingList(db, accountId, r.deps.getConfig(), r.deps.home));
}

/** Whether `@operator`'s calendar has to be turned on for this choice: the page says so before the choice. */
const turnsOnFor = (db: DatabaseType, accountId: string | null): boolean => accountId !== null && leavesNobodyPlanned(db, accountId);

async function write(r: CalendarRequest): Promise<void> {
  const caller = person(r);
  if (!caller) return;
  const body = await readCalendarBody(r.req, r.res);
  if (!body) return;
  const accountId = body.accountId;
  if (accountId !== null && typeof accountId !== "string") {
    throw new CalendarError(400, "calendar_invalid", "accountId must be an account id or null");
  }
  for (const flag of ["confirm", "share", "signOutOthers"] as const) {
    if (body[flag] !== undefined && typeof body[flag] !== "boolean") throw new CalendarError(400, "calendar_invalid", `${flag} must be true or false`);
  }
  const db = initDb();
  const config = r.deps.getConfig();
  const request: ChoiceRequest = { target: accountId, confirm: body.confirm === true, share: body.share === true };
  const refusal = choiceRefusal(db, chooserOf(caller), request, shouldRequireGatewayAuth(config));
  if (refusal) throw new CalendarError(refusal.status, refusal.code, refusal.error);
  const turnsOn = turnsOnFor(db, accountId);
  try {
    makeChoice(db, chooserOf(caller), request);
  } catch (error) {
    if (error instanceof NotAnOwnerError) throw new CalendarError(400, "calendar_invalid", error.message);
    throw error;
  }
  // Signing the account's other browsers out is offered with the confirmation, and ends them but the one it was made in.
  if (request.confirm && accountId !== null && body.signOutOthers === true) {
    revokeAuthSessionsForUser(r.deps.home, accountId, currentAuthDeviceId(r.req.headers, r.deps.home));
  }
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
  { method: "GET", pattern: "/api/calendar/operator-account/closing", run: closing },
  { method: "PATCH", pattern: "/api/calendar/operator-account", run: write },
];
