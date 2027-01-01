import { writersOfSession } from "../../notes/human/authors.js";
import { calendarRunsOf, turnCalendarJobOn } from "../calendar-runs.js";
import { calendarServices, emitTodoProjectionEvent } from "../api.js";
import { handleCalendarApi, type CalendarApiDeps, type TodoWriteRules } from "../../calendar/routes.js";
import type { Refusal } from "../../calendar/schedule-patch.js";
import { assertWritableTodo, mayScheduleTodo, NotMemberEditableError, NotVisibleError, RoleRefusedError, ROLE_REFUSAL } from "../../accounts/member-access.js";
import { OPERATOR_ONLY_SCHEDULE_FIELDS } from "../../accounts/member-calendar.js";
import type { WorkItem } from "../../work-items/store.js";
import { liveWorkOn } from "../../calendar/series-live-work.js";
import { sessionCalendars } from "../../calendar/privacy/session-calendars.js";
import { heldVisibility } from "../../accounts/member-visibility.js";
import type { HeldContext } from "./context.js";

/**
 * A held session's calendar (call C93): its person's calendar only, and nothing of the calendar that is the person's own to
 * decide. The calendar's own routes answer it as they answer any employee that acts for a person: it reads as them and
 * writes as the employee (the calendar prefixes the slug itself, `sessionActor`). What it never reaches is not in the list of paths (`held-router.ts`): the rules and settings, the
 * Google account and every other calendar; and a move of a Todo off a private board is not one it may confirm.
 */
/** What its member's own routes take where the calendar writes a Todo (accounts/member-calendar*.ts): the same, read again at each write. */
function writeRules({ db, userId }: HeldContext): TodoWriteRules {
  const forbidden = (error: string, status: Refusal["status"] = 403): Refusal => ({ ok: false, status, code: "todo_not_member_editable", error });
  return {
    fields: (item: WorkItem) => (mayScheduleTodo(db, userId, item) ? undefined : forbidden(ROLE_REFUSAL)),
    close: (item: WorkItem) => {
      try {
        assertWritableTodo(db, userId, item.id);
        return undefined;
      } catch (err) {
        if (err instanceof NotVisibleError) return forbidden("No such Todo", 404);
        if (err instanceof RoleRefusedError) return forbidden(ROLE_REFUSAL);
        if (err instanceof NotMemberEditableError) return forbidden(err.message);
        throw err;
      }
    },
    operatorOnly: OPERATOR_ONLY_SCHEDULE_FIELDS,
  };
}

function depsOf(held: HeldContext): CalendarApiDeps {
  const { db, session, employee, context, userId } = held;
  const reader = { kind: "session" as const, sessionId: session.id, employee };
  const services = calendarServices(context);
  return {
    getConfig: context.getConfig,
    todoWrites: writeRules(held),
    caller: () => ({ kind: "session", calendars: sessionCalendars(db, reader), actor: employee, sessionId: session.id }),
    writers: () => writersOfSession(db, session.id),
    visibility: () => heldVisibility(db, reader, userId, (department) => held.viewer.holdsBoard(department)),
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
