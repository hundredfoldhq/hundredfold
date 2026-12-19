import { json } from "../gateway/route-helpers.js";
import { initDb } from "../shared/db.js";
import { onlyFields } from "./input.js";
import { makePlanner, plannerState, type PlannerOutcome } from "./planner.js";
import { CalendarError, ownerFor, readOptionalBody, refuseSettingsWrite, type CalendarRequest, type CalendarRoute } from "./request.js";
import { readCalendarOwner } from "./store.js";

/**
 * `POST /api/calendar/planner` (call C86): the offer for a calendar that is already on. Turning a calendar on makes its planner; an
 * upgrade changes no calendar file, so one that was on before offers it instead, and the person asks for it here. Only the person
 * asks, in the app: not an agent session, whatever it acts for, since this writes the person's own file and makes an employee.
 */

/** How each reason a planner was not made is answered: its status and code. */
const REFUSED: Readonly<Record<Exclude<PlannerOutcome, { made: true }>["reason"], readonly [status: number, code: string, message: string]>> = {
  operator_account_unset: [409, "operator_account_unset", "Several owner accounts still share the operator: say which one is the operator before anyone makes an employee of their own"],
  board_member: [403, "planner_not_for_members", "No planner is made for a board member. While their owners have their employees on, they choose one of their own employees to run the scheduler, in the calendar's settings"],
  named: [409, "planner_not_needed", "This calendar's file already names the employee that runs the scheduler. Change it in the settings"],
  uneditable: [422, "calendar_config_uneditable", "The calendar file cannot be changed without touching the rest of it, or has problems to put right first. Name the planner in the file itself, or fix it and ask again"],
  no_engine: [409, "planner_no_engine", "No engine a scheduler run can be confined on is allowed here (calendar.runs.allowed.engines), so a planner could not run"],
  would_hold_runs: [409, "planner_would_hold_runs", "Naming a planner would give this calendar a problem that holds its runs back, so none was made (the problems are listed)"],
  failed: [500, "planner_failed", "The planner could not be made, and nothing of it was kept"],
};

async function offer(r: CalendarRequest): Promise<void> {
  const caller = r.deps.caller();
  const body = caller && await readOptionalBody(r.req, r.res);
  if (!caller || !body) return;
  if (caller.kind !== "person") throw new CalendarError(403, "calendar_owner_forbidden", "Only the calendar's person asks for their planner, in the app");
  onlyFields(body, ["owner"]);
  const owner = ownerFor(r, caller, body.owner);
  if (!owner) return;
  refuseSettingsWrite(caller, owner);
  const db = initDb();
  if (readCalendarOwner(db, owner)?.enabled !== true) {
    throw new CalendarError(409, "calendar_off", "Turn the calendar on first: turning it on makes its planner");
  }
  const outcome = makePlanner({ getConfig: r.deps.getConfig, emit: r.deps.emit }, owner);
  if (!outcome.made) {
    const [status, code, error] = REFUSED[outcome.reason];
    return json(r.res, { error, code, ...(outcome.problems ? { problems: outcome.problems } : {}), planner: plannerState(db, owner, r.deps.getConfig()) }, status);
  }
  json(r.res, { made: true, employee: outcome.employee, planner: plannerState(db, owner, r.deps.getConfig()) }, 201);
}

export const PLANNER_ROUTES: readonly CalendarRoute[] = [
  { method: "POST", pattern: "/api/calendar/planner", run: offer },
];
