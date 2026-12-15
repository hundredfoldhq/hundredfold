import type { HookActor } from "../../board-hooks/types.js";
import { badRequest, json } from "../../gateway/route-helpers.js";
import { initDb } from "../../shared/db.js";
import { readsExternalEvents } from "../privacy/readable.js";
import {
  CalendarError, causeOf, ownerFor, readCalendarBody, readOptionalBody, type CalendarRequest, type CalendarRoute,
} from "../request.js";
import { readEvent, setIgnored, type StoredEvent } from "./events-store.js";
import { createLinkedTodo, unlinkEvent } from "./links.js";
import { answerGoogleError, isUsableBoard } from "./routes.js";

/**
 * What a person or an agent does with one external event (contracts/calendar-api.md, "Google"): make it a Todo,
 * unlink that, or ignore it for scheduling. Only someone who may read the calendar's events may name one.
 */

interface EventCall {
  r: CalendarRequest;
  owner: string;
  event: StoredEvent;
  body: Record<string, unknown>;
  /** Who is doing it, for what the calendar then does by itself. */
  cause: HookActor;
}

/** `read` is how the body is taken: `ignored` must be sent, a board for a Todo need not be. */
async function eventCall(r: CalendarRequest, read = readOptionalBody): Promise<EventCall | undefined> {
  const caller = r.deps.caller();
  if (!caller) return undefined;
  const body = await read(r.req, r.res);
  if (!body) return undefined;
  const owner = ownerFor(r, caller, body.owner ?? r.route.url.searchParams.get("owner") ?? undefined);
  if (!owner) return undefined;
  const db = initDb();
  if (!readsExternalEvents(db, r.deps.visibility().reader, owner)) {
    throw new CalendarError(403, "calendar_owner_forbidden", "You may not read that calendar's events");
  }
  const event = readEvent(db, owner, r.params.calendarId!, r.params.eventId!);
  if (!event) throw new CalendarError(404, "calendar_not_found", "No such event");
  return { r, owner, event, body, cause: causeOf(caller, owner) };
}

async function eventToTodo(r: CalendarRequest): Promise<void> {
  const call = await eventCall(r);
  if (!call) return;
  const { owner, event, body, cause } = call;
  if (event.allDay) {
    throw new CalendarError(409, "calendar_event_all_day", "An all-day event has no time of day for a Todo to take");
  }
  const db = initDb();
  const { board } = body;
  if (board !== undefined && board !== null) {
    const access = { db, canReadBoard: (slug: string) => r.deps.visibility().canReadBoard(slug) };
    if (typeof board !== "string" || !isUsableBoard(access, owner, board)) return badRequest(r.res, "board is not a board you can use");
  }
  const sync = r.deps.googleSync();
  try {
    const todoId = await sync.exclusive(owner, async () => {
      const detail = await r.deps.google().calendar(owner).eventDetail(event.calendarId, event.eventId);
      return createLinkedTodo({ db, owner, event, detail, board: (board as string | undefined) ?? null, context: sync.contextFor(owner), by: cause });
    });
    r.deps.repair().request(owner, cause);
    json(r.res, { todoId }, 201);
  } catch (err) {
    answerGoogleError(r.res, err);
  }
}

async function unlinkTodo(r: CalendarRequest): Promise<void> {
  const call = await eventCall(r);
  if (!call) return;
  const { owner, event, cause } = call;
  if (!unlinkEvent(initDb(), owner, event.calendarId, event.eventId)) {
    throw new CalendarError(404, "calendar_not_found", "That event has no Todo");
  }
  r.deps.repair().request(owner, cause);
  json(r.res, { todoId: event.linkedTodoId, unlinked: true });
}

async function ignoreEvent(r: CalendarRequest): Promise<void> {
  const call = await eventCall(r, readCalendarBody);
  if (!call) return;
  const { owner, event, body, cause } = call;
  if (typeof body.ignored !== "boolean") return badRequest(r.res, "ignored must be a boolean");
  setIgnored(initDb(), owner, event.calendarId, event.eventId, body.ignored);
  r.deps.googleSync().announce(owner, cause);
  json(r.res, { ignored: body.ignored });
}

/** Written out, each, so the private-board read inventory and a member's allow-list can name them. */
export const EVENT_PATH = "/api/calendar/events/:calendarId/:eventId";
export const EVENT_TODO_PATH = "/api/calendar/events/:calendarId/:eventId/todo";

export const EVENT_ROUTES: readonly CalendarRoute[] = [
  { method: "POST", pattern: EVENT_TODO_PATH, run: eventToTodo },
  { method: "DELETE", pattern: EVENT_TODO_PATH, run: unlinkTodo },
  { method: "PATCH", pattern: EVENT_PATH, run: ignoreEvent },
];
