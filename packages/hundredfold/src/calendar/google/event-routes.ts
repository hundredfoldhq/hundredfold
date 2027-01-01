import type { HookActor } from "../../board-hooks/types.js";
import { badRequest, json } from "../../gateway/route-helpers.js";
import { initDb } from "../../shared/db.js";
import type { CalendarCaller } from "../caller.js";
import type { ChangeAuthor } from "../changes.js";
import { readReason } from "../input.js";
import { readsExternalEvents } from "../privacy/readable.js";
import {
  authorOf, CalendarError, causeOf, invalid, ownerFor, readCalendarBody, readOptionalBody, type CalendarRequest, type CalendarRoute,
} from "../request.js";
import { scheduleWriteFor } from "../schedule-access.js";
import { ignoreByHand, unlinkByHand } from "./event-changes.js";
import { readEvent, type StoredEvent } from "./events-store.js";
import { createLinkedTodo } from "./links.js";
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
  caller: CalendarCaller;
  /** Who is doing it, and the reason given, as the calendar records them (FR-072). */
  author: ChangeAuthor;
  /** The same, for what the calendar then does by itself. */
  cause: HookActor;
}

function requireReader(r: CalendarRequest, owner: string): void {
  if (readsExternalEvents(initDb(), r.deps.visibility().reader, owner)) return;
  throw new CalendarError(403, "calendar_owner_forbidden", "You may not read that calendar's events");
}

/** `read` is how the body is taken: `ignored` must be sent, a board for a Todo need not be. */
async function eventCall(r: CalendarRequest, read = readOptionalBody): Promise<EventCall | undefined> {
  const caller = r.deps.caller();
  if (!caller) return undefined;
  const body = await read(r.req, r.res);
  if (!body) return undefined;
  const owner = ownerFor(r, caller, body.owner ?? r.route.url.searchParams.get("owner") ?? undefined);
  if (!owner) return undefined;
  requireReader(r, owner);
  const event = readEvent(initDb(), owner, r.params.calendarId!, r.params.eventId!);
  if (!event) throw new CalendarError(404, "calendar_not_found", "No such event");
  const reason = readReason(body.reason ?? r.route.url.searchParams.get("reason"));
  return { r, owner, event, body, caller, author: authorOf(caller, owner, reason), cause: causeOf(caller, owner) };
}

/** The board named for an event's Todo, if any; one the caller or the calendar's owner may not use is refused. */
function boardNamed(r: CalendarRequest, owner: string, board: unknown): string | null {
  if (board === undefined || board === null) return null;
  const access = { db: initDb(), canReadBoard: (slug: string) => r.deps.visibility().canReadBoard(slug) };
  if (typeof board === "string" && isUsableBoard(access, owner, board)) return board;
  throw invalid("board is not a board you can use");
}

async function eventToTodo(r: CalendarRequest): Promise<void> {
  const call = await eventCall(r);
  if (!call) return;
  const { owner, event, body, caller, author, cause } = call;
  if (event.allDay) {
    throw new CalendarError(409, "calendar_event_all_day", "An all-day event has no time of day for a Todo to take");
  }
  const db = initDb();
  boardNamed(r, owner, body.board);
  const sync = r.deps.googleSync();
  try {
    const todoId = await sync.exclusive(owner, async () => {
      const detail = await r.deps.google().calendar(owner).eventDetail(event.calendarId, event.eventId);
      // Both asked again now Google has answered: an employee may have been taken off either board meanwhile.
      requireReader(r, owner);
      return createLinkedTodo({
        db, owner, event, detail, board: boardNamed(r, owner, body.board), context: sync.contextFor(owner), by: cause,
        write: { as: (version) => scheduleWriteFor(db, r.deps.getConfig(), caller, version, r.deps.visibility()), reason: author.reason ?? undefined },
      });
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
  const { owner, event, author, cause } = call;
  if (!unlinkByHand(initDb(), author, event)) {
    throw new CalendarError(404, "calendar_not_found", "That event has no Todo");
  }
  r.deps.repair().request(owner, cause);
  json(r.res, { todoId: event.linkedTodoId, unlinked: true });
}

async function ignoreEvent(r: CalendarRequest): Promise<void> {
  const call = await eventCall(r, readCalendarBody);
  if (!call) return;
  const { owner, event, body, author, cause } = call;
  if (typeof body.ignored !== "boolean") return badRequest(r.res, "ignored must be a boolean");
  ignoreByHand(initDb(), author, event, body.ignored);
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
