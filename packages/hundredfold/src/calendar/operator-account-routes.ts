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
import { Visibility } from "./privacy/readable.js";
import { GATEWAY_PERSON, NO_ACCOUNT_PERSON, slotsOfPerson } from "./privacy/request-person.js";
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

/** The private boards whoever is choosing is on now. */
function boardsOf(db: DatabaseType, who: Chooser): Visibility {
  const unnamed = who.kind === "token" ? GATEWAY_PERSON : NO_ACCOUNT_PERSON;
  return new Visibility(db, { kind: "person", slots: slotsOfPerson(db, who.kind === "account" ? who : unnamed) });
}

/**
 * What confirming this account would close and to whom, so the page lists it before its button. A shared private board the
 * viewer is not on is left out: it is closed to them already, and naming it would tell them of it.
 */
function closing(r: CalendarRequest): void {
  const caller = person(r);
  if (!caller) return;
  const accountId = r.route.url.searchParams.get("accountId");
  const db = initDb();
  if (!accountId || !operatorAccountChoices(db).some((owner) => owner.id === accountId)) {
    throw new CalendarError(400, "calendar_invalid", "accountId must be an active owner account");
  }
  const viewer = caller.slot.startsWith("user:") ? caller.slot.slice("user:".length) : undefined;
  const list = closingList(db, accountId, r.deps.getConfig(), r.deps.home, viewer);
  const mine = boardsOf(db, chooserOf(caller));
  json(r.res, { ...list, boards: list.boards.filter((board) => board.kind === "personal" || mine.canReadBoard(board.department)) });
}

/** Whether `@operator`'s calendar has to be turned on for this choice: the page says so before the choice. */
const turnsOnFor = (db: DatabaseType, accountId: string | null): boolean => accountId !== null && leavesNobodyPlanned(db, accountId);

/** The body as a request, or the 400 it earns. */
function requestOf(body: Record<string, unknown>): ChoiceRequest {
  const accountId = body.accountId;
  if (accountId !== null && typeof accountId !== "string") {
    throw new CalendarError(400, "calendar_invalid", "accountId must be an account id or null");
  }
  for (const flag of ["confirm", "share", "signOutOthers"] as const) {
    if (body[flag] !== undefined && typeof body[flag] !== "boolean") throw new CalendarError(400, "calendar_invalid", `${flag} must be true or false`);
  }
  return { target: accountId, confirm: body.confirm === true, share: body.share === true };
}

function choose(db: DatabaseType, who: Chooser, request: ChoiceRequest): void {
  try {
    makeChoice(db, who, request);
  } catch (error) {
    if (error instanceof NotAnOwnerError) throw new CalendarError(400, "calendar_invalid", error.message);
    throw error;
  }
}

/** What follows a choice: `@operator`'s calendar turned on where the choice needs it, and both calendars made to match. */
function follow(r: CalendarRequest, db: DatabaseType, turnsOn: boolean): void {
  const config = r.deps.getConfig();
  if (!calendarOn(config)) return;
  if (turnsOn) {
    // As the ordinary switch does it, so `@operator`'s calendar gets its file and its hourly job.
    updateOwnerSettings(db, OPERATOR_ASSIGNEE, { enabled: true }, config);
    turnOnCalendar(r, OPERATOR_ASSIGNEE);
  }
  reconcile(db, { repair: (calendar) => void r.deps.repair().run(calendar), request: (calendar) => r.deps.repair().request(calendar) }, config, r.deps.home);
}

async function write(r: CalendarRequest): Promise<void> {
  const caller = person(r);
  const body = caller && await readCalendarBody(r.req, r.res);
  if (!caller || !body) return;
  const request = requestOf(body);
  const db = initDb();
  const config = r.deps.getConfig();
  const who = chooserOf(caller);
  const refusal = choiceRefusal(db, who, request, shouldRequireGatewayAuth(config));
  if (refusal) throw new CalendarError(refusal.status, refusal.code, refusal.error);
  const turnsOn = turnsOnFor(db, request.target);
  choose(db, who, request);
  // Signing the account's other browsers out is offered with the confirmation, and ends them but the one it was made in.
  if (request.confirm && request.target !== null && body.signOutOthers === true) {
    revokeAuthSessionsForUser(r.deps.home, request.target, currentAuthDeviceId(r.req.headers, r.deps.home));
  }
  follow(r, db, turnsOn);
  json(r.res, viewOperatorAccount(db, config, r.deps.home));
}

export const OPERATOR_ACCOUNT_ROUTES: readonly CalendarRoute[] = [
  { method: "GET", pattern: "/api/calendar/operator-account", run: read },
  { method: "GET", pattern: "/api/calendar/operator-account/closing", run: closing },
  { method: "PATCH", pattern: "/api/calendar/operator-account", run: write },
];
