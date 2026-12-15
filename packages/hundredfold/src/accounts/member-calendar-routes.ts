import { handleCalendarApi, type CalendarApiDeps } from "../calendar/routes.js";
import type { CalendarChange } from "../calendar/changes.js";
import { EVENT_PATH, EVENT_TODO_PATH } from "../calendar/google/event-routes.js";
import { readBlock } from "../calendar/placement-store.js";
import { readChange } from "../calendar/recent-changes.js";
import { todoOfChange } from "../calendar/undo-change.js";
import { peekJsonObject } from "../gateway/department-scope/body.js";
import { json, matchRoute } from "../gateway/route-helpers.js";
import { tapSuccess } from "../gateway/response-tap.js";
import { initDb } from "../shared/db.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { getWorkItem } from "../work-items/store.js";
import {
  answerNotMemberEditable, assertWritableTodo, grantedTodo, NotVisibleError, requireBoardRole, roleAtLeast, RoleRefusedError,
  ROLE_REFUSAL, todoAccess,
} from "./member-access.js";
import type { MemberRouteContext } from "./member-context.js";
import { memberHuman, memberWho, viewerOf, type Viewer } from "./member-serialise.js";
import { ownerVisibility } from "./member-visibility.js";
import { announce } from "./member-writes.js";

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
  "/api/calendar/changes", "/api/calendar/changes/:id/undo",
  "/api/calendar/config", "/api/calendar/runs", "/api/calendar/runs/:id", "/api/calendar/runs/:id/undo",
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
    visibility: () => ownerVisibility(ctx.deps.accounts.getDb(), identity),
    refuseDetached: () => false,
    announce: (item) => announce(ctx, item.id, "metadata-updated", true),
    repair: () => ctx.deps.calendarRepair!(),
    runs: () => ctx.deps.calendarRuns!(),
    // A member is a person: no route open to them is a run's own tool.
    provenSession: () => undefined,
    turnedOn: () => ctx.deps.calendarTurnedOn!(),
    google: () => ctx.deps.calendarGoogle!(),
    googleSync: () => ctx.deps.calendarGoogleSync!(),
    home: ctx.deps.home,
  };
}

/** Who a calendar change is recorded as, in the words the Todo routes use for the same people. */
const changeAuthor = (actor: string, viewer: Viewer): string =>
  memberWho(actor === "@operator" ? "operator" : actor.replace(/^employee:/, ""), viewer);

/** A change's author, named as the rest of the member API names one. */
function memberChanges(ctx: MemberRouteContext, body: Buffer | string): string {
  const reply = JSON.parse(String(body)) as { changedSinceSeen?: Array<{ actor: string }> };
  if (!reply.changedSinceSeen) return String(body);
  const viewer = viewerOf(ctx);
  return JSON.stringify({ ...reply, changedSinceSeen: reply.changedSinceSeen.map((entry) => ({ ...entry, actor: changeAuthor(entry.actor, viewer) })) });
}

interface RecentChange {
  actor: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** The recent changes as a member reads them: who made each, and any calendar it moved a Todo between. */
function memberRecentChanges(ctx: MemberRouteContext, body: Buffer | string): string {
  const reply = JSON.parse(String(body)) as { changes: RecentChange[] };
  const viewer = viewerOf(ctx);
  const image = (value: RecentChange["before"]) =>
    (typeof value?.owner === "string" ? { ...value, owner: memberHuman(value.owner, viewer) } : value);
  const changes = reply.changes.map((row) => ({ ...row, actor: changeAuthor(row.actor, viewer), before: image(row.before), after: image(row.after) }));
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

/** Whether putting the change back writes the Todo's own fields. */
const writesTodo = ({ entity, before, after }: CalendarChange): boolean =>
  entity === "todo_schedule" || (before?.doneMin ?? 0) !== (after?.doneMin ?? 0);

/** Putting back a change that was the Todo's own, or done time with it, takes that role too. */
function mayUndo(ctx: MemberRouteContext): boolean {
  const undone = ctx.route.method === "POST" ? matchRoute("/api/calendar/changes/:id/undo", ctx.route.pathname) : null;
  const change = undone ? readChange(initDb(), undone.id!) : undefined;
  if (!change || !writesTodo(change) || !readOnlyTodo(ctx, todoOfChange(change))) return true;
  json(ctx.res, { error: ROLE_REFUSAL }, 403);
  return false;
}

/** The one switch a member's pages ask about; notes and chat are not theirs. */
function features(ctx: MemberRouteContext): void {
  json(ctx.res, { notesEnabled: false, calendarEnabled: ctx.deps.getConfig().calendar?.enabled === true, staleChat: { enabled: false } });
}

export async function runMemberCalendar(ctx: MemberRouteContext): Promise<boolean> {
  if (ctx.route.pathname === "/api/features") {
    features(ctx);
    return true;
  }
  if (!(await mayRecordProgress(ctx))) return true;
  if (!mayUndo(ctx)) return true;
  const named = ctx.route.pathname === "/api/calendar/changes" ? memberRecentChanges : memberChanges;
  if (ctx.route.method === "GET") tapSuccess(ctx.res, (body, isJson) => (body !== undefined && isJson ? named(ctx, body) : body));
  return handleCalendarApi(ctx.req, ctx.res, ctx.route, memberDeps(ctx));
}

type FixBody = { kind?: unknown };

/** A fix that changes the Todo's own fields takes what editing them takes; one that changes its scheduling, the role for that. */
function mayApplyFix(ctx: MemberRouteContext, body: FixBody, granted: NonNullable<ReturnType<typeof grantedTodo>>): boolean {
  if (body.kind === "make_hard" || body.kind === "shorten_estimate") return requireBoardRole(ctx, granted, "collaborator");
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
