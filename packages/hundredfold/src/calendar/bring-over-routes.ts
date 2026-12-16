import type { Database as DatabaseType } from "better-sqlite3";
import { authSessionUserId, verifiedAuthDeviceId } from "../gateway/auth.js";
import { json } from "../gateway/route-helpers.js";
import { initDb } from "../shared/db.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { BringOverRefusal, bringOver, previewBringOver, type BringOverContext } from "./bring-over.js";
import { operatorAccountChoices, readOperatorChoice, reconcile } from "./operator-account.js";
import { CalendarError, readCalendarBody, type CalendarRequest, type CalendarRoute } from "./request.js";
import { turnOnCalendar } from "./turn-on.js";
import type { CalendarCaller } from "./caller.js";
import type { ChangeAuthor } from "./changes.js";

/**
 * `POST /api/calendar/bring-over` (spec 013, call C80, contracts/calendar-api.md): preview, or do, what was typed on the
 * operator's account's other calendar. Only the chosen account asks, from the browser it signed in on: not an agent
 * session, not a connector, not the gateway's own token and not another owner, and where several owners share the
 * instance, only once the choice is confirmed, since until then every owner reads `@operator`'s calendar and personal
 * board and the words would reach them.
 */

const refused = (status: number, code: string, message: string): CalendarError => new CalendarError(status, code, message);

/** The chosen account's id, once this request is its own browser's and the choice may be acted on; else the refusal. */
function chosenAccountOf(r: CalendarRequest, caller: CalendarCaller, db: DatabaseType): string {
  if (caller.kind !== "person" || caller.gateway || !caller.slot.startsWith("user:")) {
    throw refused(403, "bring_over_own_account_only", "Only the operator's own account, signed in on its own browser, brings over what was typed on its other calendar");
  }
  const userId = caller.slot.slice("user:".length);
  // A connector replays an account's request under the gateway's own token, with no browser behind it.
  if (authSessionUserId(r.deps.home, verifiedAuthDeviceId(r.req.headers, r.deps.home)) !== userId) {
    throw refused(403, "bring_over_own_account_only", "Bring over is pressed in the browser the operator's account is signed in on, and nowhere else");
  }
  const choice = readOperatorChoice(db);
  if (choice.state !== "chosen") throw refused(409, "operator_account_not_chosen", "No account is chosen as the operator's, so there is no other calendar to bring over");
  if (choice.accountId !== userId) throw refused(403, "bring_over_own_account_only", "Only the account chosen as the operator's brings over what was typed on its other calendar");
  if (operatorAccountChoices(db).length > 1 && choice.confirmedAt === null) {
    throw refused(409, "operator_account_confirm", "Confirm which account is the operator's first: until then every owner account reads the Operator's calendar and personal board");
  }
  return userId;
}

interface Asked { preview: boolean; fingerprint: string | undefined }

function askedOf(body: Record<string, unknown>): Asked {
  if (body.preview !== undefined && typeof body.preview !== "boolean") throw refused(400, "calendar_invalid", "preview must be true or false");
  if (body.fingerprint !== undefined && typeof body.fingerprint !== "string") throw refused(400, "calendar_invalid", "fingerprint must be the one the preview gave");
  const preview = body.preview === true;
  if (!preview && body.fingerprint === undefined) {
    throw refused(400, "calendar_invalid", "Send the fingerprint of the preview you were shown, so that what is done is what you read");
  }
  return { preview, fingerprint: body.fingerprint as string | undefined };
}

/** Both calendars are placed again and their readers told, and the Operator's is given its file and hourly job if the move turned it on. */
function follow(r: CalendarRequest, db: DatabaseType, turnedOn: boolean): void {
  const config = r.deps.getConfig();
  if (turnedOn) turnOnCalendar(r, OPERATOR_ASSIGNEE);
  reconcile(db, { repair: (calendar) => void r.deps.repair().run(calendar), request: (calendar) => r.deps.repair().request(calendar) }, config, r.deps.home);
}

const refusalBody = (error: BringOverRefusal): Record<string, unknown> =>
  ({ error: error.message, code: error.code, ...(error.preview ? { preview: error.preview } : {}) });

async function move(r: CalendarRequest, ctx: BringOverContext, slot: string, fingerprint: string): Promise<void> {
  const author: ChangeAuthor = { actor: slot, source: "web" };
  const outcome = bringOver(ctx, slot, fingerprint, author, { revoke: (owner, held) => r.deps.google().revoke(owner, held) });
  if (outcome.kind === "stale") {
    return json(r.res, { error: "What would be done has changed since you read it. Read it again", code: "bring_over_changed", preview: outcome.preview }, 409);
  }
  const unfinished = await outcome.finish();
  follow(r, ctx.db, outcome.preview.turnsOnOperator);
  json(r.res, { moved: true, ...outcome.preview, ...(unfinished.length > 0 ? { unfinished } : {}) });
}

async function bring(r: CalendarRequest): Promise<void> {
  const db = initDb();
  // Undefined once the refusal of a caller who has no calendar is written.
  const caller = r.deps.caller();
  const body = caller && await readCalendarBody(r.req, r.res);
  if (!caller || !body) return;
  const slot = `user:${chosenAccountOf(r, caller, db)}`;
  const asked = askedOf(body);
  const ctx: BringOverContext = { db, home: r.deps.home, config: r.deps.getConfig() };
  try {
    if (asked.preview) return json(r.res, previewBringOver(ctx, slot));
    await move(r, ctx, slot, asked.fingerprint!);
  } catch (error) {
    if (error instanceof BringOverRefusal) return json(r.res, refusalBody(error), error.status);
    throw error;
  }
}

export const BRING_OVER_ROUTES: readonly CalendarRoute[] = [
  { method: "POST", pattern: "/api/calendar/bring-over", run: bring },
];
