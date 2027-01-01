import { boardMoveRefusal } from "../calendar/privacy/board-move.js";
import { personSlots } from "../calendar/privacy/readable.js";
import { handleCalendarApi, type CalendarApiDeps } from "../calendar/routes.js";
import { readChange } from "../calendar/change-log.js";
import type { CalendarChange } from "../calendar/changes.js";
import { EVENT_PATH, EVENT_TODO_PATH } from "../calendar/google/event-routes.js";
import { readBlock } from "../calendar/placement-store.js";
import { countsProgress, todoOfChange } from "../calendar/undo-change.js";
import { peekJsonObject } from "../gateway/department-scope/body.js";
import { splitSeriesRefs } from "../gateway/project-ref-request.js";
import { json, matchRoute } from "../gateway/route-helpers.js";
import { employeesOf } from "../gateway/todo-board-move.js";
import { tapSuccess } from "../gateway/response-tap.js";
import { memoryOn } from "../shared/memory-config.js";
import { calendarOn } from "../shared/calendar-config.js";
import { notesOn } from "../shared/notes-config.js";
import { initDb } from "../shared/db.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { getWorkItem } from "../work-items/store.js";
import { readSeries, type Series } from "../calendar/series.js";
import {
  answerNotMemberEditable, assertCollaborator, assertWritableTodo, grantedTodo, NotMemberEditableError, NotVisibleError, requireBoardRole, roleAtLeast, RoleRefusedError,
  ROLE_REFUSAL, todoAccess,
} from "./member-access.js";
import type { MemberRouteContext } from "./member-context.js";
import { memberHuman, memberWho, viewerOf, type Viewer } from "./member-serialise.js";
import { ownerVisibility } from "./member-visibility.js";
import { announce, memberMarkClose } from "./member-writes.js";

/**
 * A board member's calendar: the calendar routes the operator's views call, run for the member's own calendar with
 * the Todos they may read, as for any caller who is not the operator. A Todo they may not read is busy time.
 */

/**
 * The calendar routes open to members, each on their own calendar. One that is not listed is closed to them, so a new
 * route is opened here on purpose, one at a time and never by prefix. A run's own two tools are not a member's to call,
 * and nor is the address Google redirects to, which nothing serves. The Google routes name no calendar but the member's
 * own: one that names another is refused, never answered for the member's.
 */
const MEMBER_CALENDAR_ROUTES = [
  "/api/calendar", "/api/calendar/settings", "/api/calendar/blocks", "/api/calendar/blocks/:id", "/api/calendar/busy",
  "/api/calendar/busy/:id", "/api/calendar/time-off", "/api/calendar/overrides/:date", "/api/calendar/schedules/:id",
  "/api/calendar/replan-from-now", "/api/calendar/day-load/:date/defer", "/api/calendar/changes/seen",
  "/api/calendar/changes", "/api/calendar/changes/:id/undo", "/api/calendar/notices/upcoming", "/api/calendar/planned",
  "/api/calendar/config", "/api/calendar/runs", "/api/calendar/runs/:id", "/api/calendar/runs/:id/undo",
  "/api/calendar/series", "/api/calendar/series/:id", "/api/calendar/occurrences/:todoId/skip",
  "/api/calendar/google/status", "/api/calendar/google/start", "/api/calendar/google/finish", "/api/calendar/google",
  "/api/calendar/google/sync", "/api/calendar/google/disconnect",
  EVENT_PATH, EVENT_TODO_PATH,
];

/** Whether the path is one a member's calendar views call outside `/api/member/`. */
export const isMemberCalendarPath = (method: string, pathname: string): boolean =>
  (method === "GET" && pathname === "/api/features")
  || MEMBER_CALENDAR_ROUTES.some((pattern) => matchRoute(pattern, pathname) !== null);

function memberDeps(ctx: MemberRouteContext): CalendarApiDeps {
  const identity = memberIdentity(ctx.principal.userId);
  return {
    // The gateway hands members its whole configuration; their router only declares the part it reads itself.
    getConfig: () => ctx.deps.getConfig() as HundredfoldConfig,
    caller: () => ({ kind: "person", slot: identity, operator: false, actor: identity }),
    writers: () => [identity],
    visibility: () => ownerVisibility(ctx.deps.accounts.getDb(), identity),
    refuseDetached: () => false,
    mayClose: (todoId) => writable(ctx, todoId),
    markClose: memberMarkClose(ctx),
    liveWork: () => undefined,
    boardMove: (move, confirmed) => {
      const db = ctx.deps.accounts.getDb();
      return boardMoveRefusal(db, move, {
        slots: personSlots(db, ctx.principal.userId), confirmed, employeesIn: employeesOf(ctx.deps.getConfig() as HundredfoldConfig),
      });
    },
    announce: (item) => announce(ctx, item.id, "metadata-updated", true),
    repair: () => ctx.deps.calendarRepair!(),
    runs: () => ctx.deps.calendarRuns!(),
    // A member is a person: no route open to them is a run's own tool.
    provenSession: () => undefined,
    turnedOn: () => ctx.deps.calendarTurnedOn!(),
    google: () => ctx.deps.calendarGoogle!(),
    googleSync: () => ctx.deps.calendarGoogleSync!(),
    notices: () => ctx.deps.calendarNotices?.(),
    home: ctx.deps.home,
  };
}

/** Whether the member may change this Todo, asked without answering the request. */
function writable(ctx: MemberRouteContext, todoId: string): boolean {
  try {
    assertWritableTodo(ctx.deps.accounts.getDb(), ctx.principal.userId, todoId);
    return true;
  } catch (err) {
    if (err instanceof RoleRefusedError || err instanceof NotVisibleError || err instanceof NotMemberEditableError) return false;
    throw err;
  }
}

/**
 * Who a calendar change is recorded as, in the words the Todo routes use for the same people. One by a board member's employee
 * says who in `actorLabel` and is the generic `agent` here, as an employee the reader cannot see is: its slug is not theirs to have.
 */
const changeAuthor = (actor: string, viewer: Viewer, label?: string): string =>
  label !== undefined ? "agent" : memberWho(actor === "@operator" ? "operator" : actor.replace(/^employee:/, ""), viewer);

/** A change's author, named as the rest of the member API names one. */
function memberChanges(ctx: MemberRouteContext, body: Buffer | string): string {
  const reply = JSON.parse(String(body)) as { changedSinceSeen?: Array<{ actor: string; actorLabel?: string }> };
  if (!reply.changedSinceSeen) return String(body);
  const viewer = viewerOf(ctx);
  return JSON.stringify({ ...reply, changedSinceSeen: reply.changedSinceSeen.map((entry) => ({ ...entry, actor: changeAuthor(entry.actor, viewer, entry.actorLabel) })) });
}

interface RecentChange {
  actor: string;
  actorLabel?: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** The recent changes as a member reads them: whoever each one names, as the rest of the member API names them. */
function memberRecentChanges(ctx: MemberRouteContext, body: Buffer | string): string {
  const reply = JSON.parse(String(body)) as { changes: RecentChange[] };
  const viewer = viewerOf(ctx);
  const image = (value: RecentChange["before"]) => value && {
    ...value,
    ...(typeof value.owner === "string" ? { owner: memberHuman(value.owner, viewer) } : {}),
  };
  const changes = reply.changes.map((row) => ({ ...row, actor: changeAuthor(row.actor, viewer, row.actorLabel), before: image(row.before), after: image(row.after) }));
  return JSON.stringify({ ...reply, changes });
}

/** True for a Todo the member reads but may not schedule. One they cannot read is left for the route. */
function readOnlyTodo(ctx: MemberRouteContext, todoId: string | undefined): boolean {
  const item = todoId ? getWorkItem(todoId) : undefined;
  const access = item ? todoAccess(ctx.deps.accounts.getDb(), ctx.principal.userId, item) : undefined;
  return !!access && !(access.via === "board" && roleAtLeast(access.grant.role, "collaborator"));
}

/** Recording done time changes the Todo, so it takes the role a scheduling change does. */
async function mayRecordProgress(ctx: MemberRouteContext): Promise<boolean> {
  const block = matchRoute("/api/calendar/blocks/:id", ctx.route.pathname);
  if (ctx.route.method !== "PATCH" || !block) return true;
  const body = await peekJsonObject(ctx.req, ctx.res);
  if (body === null) return false;
  if (body?.doneMin === undefined || !readOnlyTodo(ctx, readBlock(initDb(), block.id!)?.todoId)) return true;
  json(ctx.res, { error: ROLE_REFUSAL }, 403);
  return false;
}

/** Whether putting the change back writes the Todo's own fields: time counted on a block taken off the calendar as done included. */
const writesTodo = (change: CalendarChange): boolean =>
  change.entity === "todo_schedule" || (change.before?.doneMin ?? 0) !== (change.after?.doneMin ?? 0) || countsProgress(initDb(), change);

/** Putting back a change that was the Todo's own, or done time with it, takes that role too. */
function mayUndo(ctx: MemberRouteContext): boolean {
  const undone = ctx.route.method === "POST" ? matchRoute("/api/calendar/changes/:id/undo", ctx.route.pathname) : null;
  const change = undone ? readChange(initDb(), undone.id!) : undefined;
  if (!change || !writesTodo(change) || !readOnlyTodo(ctx, todoOfChange(change))) return true;
  json(ctx.res, { error: ROLE_REFUSAL }, 403);
  return false;
}

/** Run `check` for what a member's write takes: the 404 or 403 it throws is answered, and false returned. */
function permitted(ctx: MemberRouteContext, check: () => void): boolean {
  try {
    check();
    return true;
  } catch (err) {
    if (answerNotMemberEditable(ctx, err)) return false;
    if (!(err instanceof RoleRefusedError || err instanceof NotVisibleError)) throw err;
    json(ctx.res, { error: err.message }, err instanceof RoleRefusedError ? 403 : 404);
    return false;
  }
}

/**
 * The board a body asks a role on. The one the series is already on asks none, unless the member may not be told it:
 * answering that one differently would say they had guessed it.
 */
function movedTo(ctx: MemberRouteContext, sent: unknown, current: string | undefined): string | undefined {
  if (typeof sent !== "string") return undefined;
  const visibility = ownerVisibility(ctx.deps.accounts.getDb(), memberIdentity(ctx.principal.userId));
  return sent === current && visibility.mayNameBoard(sent) ? undefined : sent;
}

/**
 * The boards a series write takes a role on: the one a body makes it on or moves it to, and for somebody else's series
 * the one it is on. A member's own series takes none where it is: it makes nothing there without the role, and they
 * must be able to pause, move or delete it once that role is gone.
 */
async function seriesBoards(ctx: MemberRouteContext, stored: Series | undefined): Promise<string[] | null> {
  const body = ctx.route.method === "DELETE" ? {} : await peekJsonObject(ctx.req, ctx.res);
  if (body === null) return null;
  const own = stored?.owner === memberIdentity(ctx.principal.userId);
  const named = movedTo(ctx, body?.board, stored?.board);
  return [own ? undefined : stored?.board, named].filter((board): board is string => board !== undefined);
}

/** Skipping an occurrence closes its Todo, which takes the role that editing it does. One that is gone is left for the route. */
function maySkip(ctx: MemberRouteContext, todoId: string): boolean {
  return !getWorkItem(todoId) || permitted(ctx, () => void assertWritableTodo(ctx.deps.accounts.getDb(), ctx.principal.userId, todoId));
}

/** Whether the request makes a series, or changes or deletes the one in its path. */
function writesSeries(ctx: MemberRouteContext): { creating: boolean; id: string | undefined } | undefined {
  const { method, pathname } = ctx.route;
  const named = matchRoute("/api/calendar/series/:id", pathname);
  if (method === "POST" && pathname === "/api/calendar/series") return { creating: true, id: undefined };
  return named && (method === "PATCH" || method === "DELETE") ? { creating: false, id: named.id } : undefined;
}

/**
 * A repeating Todo makes Todos on its board, so a member needs the role that creating one takes on it, and on the board
 * a change moves it to. A series that is not theirs to read is left for the route to answer as unknown.
 */
async function maySeries(ctx: MemberRouteContext): Promise<boolean> {
  const skip = matchRoute("/api/calendar/occurrences/:todoId/skip", ctx.route.pathname);
  if (ctx.route.method === "POST" && skip) return maySkip(ctx, skip.todoId!);
  const writes = writesSeries(ctx);
  if (!writes) return true;
  const stored = writes.id ? readSeries(initDb(), writes.id) : undefined;
  if (writes.id && !stored) return true;
  const boards = await seriesBoards(ctx, stored);
  const db = ctx.deps.accounts.getDb();
  return boards !== null && boards.every((board) => permitted(ctx, () => assertCollaborator(db, ctx.principal.userId, board)));
}

/** The role checks a member's calendar writes take; false once one has answered the request. */
const mayWrite = async (ctx: MemberRouteContext): Promise<boolean> =>
  (await mayRecordProgress(ctx)) && mayUndo(ctx) && (await maySeries(ctx));

/** The switches a member's pages ask about. Notes are their own: agents' notes are not theirs, and nor is chat. */
function features(ctx: MemberRouteContext): void {
  const config = ctx.deps.getConfig();
  // `memoryOn` is what their memory routes answer by, so the link is there exactly when those are.
  json(ctx.res, { notesEnabled: notesOn(config), calendarEnabled: calendarOn(config), memoryEnabled: memoryOn(config as HundredfoldConfig) });
}

export async function runMemberCalendar(ctx: MemberRouteContext): Promise<boolean> {
  if (ctx.route.pathname === "/api/features") {
    features(ctx);
    return true;
  }
  // With the calendar off the routes answer for themselves, before anything here reads or refuses.
  const enabled = calendarOn(ctx.deps.getConfig());
  // A ref in a repeat's `board` is split before the roles are asked of the board. Into one the member does not hold it
  // reads as unknown, whether or not the project is there.
  if (enabled && await splitSeriesRefs(ctx.req, ctx.res, ctx.route, () => (department) => viewerOf(ctx).holdsBoard(department))) return true;
  if (enabled && !(await mayWrite(ctx))) return true;
  const named = ctx.route.pathname === "/api/calendar/changes" ? memberRecentChanges : memberChanges;
  if (ctx.route.method === "GET") tapSuccess(ctx.res, (body, isJson) => (body !== undefined && isJson ? named(ctx, body) : body));
  return handleCalendarApi(ctx.req, ctx.res, ctx.route, memberDeps(ctx));
}

type FixBody = { kind?: unknown };

/** The fixes that change what the Todo is scheduled by, which take the role a scheduling change does. */
const SCHEDULING_FIXES: ReadonlySet<unknown> = new Set(["make_hard", "shorten_estimate", "set_aside_order"]);

/** A fix that changes the Todo's own fields takes what editing them takes; one that changes its scheduling, the role for that. */
function mayApplyFix(ctx: MemberRouteContext, body: FixBody, granted: NonNullable<ReturnType<typeof grantedTodo>>): boolean {
  if (SCHEDULING_FIXES.has(body.kind)) return requireBoardRole(ctx, granted, "collaborator");
  if (body.kind !== "move_deadline" && body.kind !== "raise_priority") return true;
  try {
    assertWritableTodo(ctx.deps.accounts.getDb(), ctx.principal.userId, granted.item.id);
    return true;
  } catch (err) {
    if (answerNotMemberEditable(ctx, err)) return false;
    if (!(err instanceof RoleRefusedError || err instanceof NotVisibleError)) throw err;
    json(ctx.res, { error: err.message }, err instanceof RoleRefusedError ? 403 : 404);
    return false;
  }
}

/** `/api/member/todos/:id/deadline-fixes`: the calendar's own routes, for a Todo the member reads. */
export async function deadlineFixes(ctx: MemberRouteContext): Promise<void> {
  const granted = grantedTodo(ctx, ctx.params.id);
  if (!granted) return;
  if (ctx.route.method === "POST") {
    const body = await peekJsonObject(ctx.req, ctx.res);
    if (body === null || !mayApplyFix(ctx, body ?? {}, granted)) return;
  }
  const pathname = `/api/work-items/${granted.item.id}/deadline-fixes`;
  const url = new URL(ctx.route.url);
  url.pathname = pathname;
  await handleCalendarApi(ctx.req, ctx.res, { method: ctx.route.method, pathname, url }, memberDeps(ctx));
}
