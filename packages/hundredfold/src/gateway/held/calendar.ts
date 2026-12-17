import { calendarRunsOf, turnCalendarJobOn } from "../calendar-runs.js";
import { calendarServices, emitTodoProjectionEvent } from "../api.js";
import { handleCalendarApi, type CalendarApiDeps } from "../../calendar/routes.js";
import { liveWorkOn } from "../../calendar/series-live-work.js";
import { sessionCalendars } from "../../calendar/privacy/session-calendars.js";
import { Visibility } from "../../calendar/privacy/readable.js";
import type { HeldContext } from "./context.js";

/**
 * A held session's calendar (call C93): its person's calendar only, and nothing of the calendar that is the person's own to
 * decide. The calendar's own routes answer it as they answer any employee that acts for a person: it reads as them and
 * writes as the employee. What it never reaches is not in the list of paths (`held-router.ts`): the rules and settings, the
 * Google account and every other calendar; and a move of a Todo off a private board is not one it may confirm.
 */
function depsOf(held: HeldContext): CalendarApiDeps {
  const { db, session, employee, context } = held;
  const reader = { kind: "session" as const, sessionId: session.id, employee };
  const services = calendarServices(context);
  return {
    getConfig: context.getConfig,
    caller: () => ({ kind: "session", calendars: sessionCalendars(db, reader), actor: `employee:${employee}`, sessionId: session.id }),
    visibility: () => new Visibility(db, () => reader),
    refuseDetached: () => false,
    mayClose: () => true,
    liveWork: (todoId) => liveWorkOn(db, todoId, session.id),
    // Whatever would move a Todo off a private board is refused: confirming it is its person's.
    boardMove: () => ({ status: 409, body: { error: "Moving a Todo off a private board is for its person to confirm", code: "private_board_move" } }),
    announce: (item) => emitTodoProjectionEvent(context, item.id, "metadata-updated"),
    ...services,
    runs: () => calendarRunsOf(context, (todoId) => emitTodoProjectionEvent(context, todoId, "metadata-updated")),
    provenSession: () => session.id,
    turnedOn: () => turnCalendarJobOn(),
    reloadConfig: () => context.reloadConfig?.(),
  };
}

export async function heldCalendar(held: HeldContext): Promise<void> {
  const handled = await handleCalendarApi(held.req, held.res, held.route, depsOf(held));
  if (!handled) held.res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "Not found" }));
}
