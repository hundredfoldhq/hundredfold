import type { IncomingMessage, ServerResponse } from "node:http";
import { Viewer } from "../accounts/member-serialise.js";
import { removedEmployeeRefusal } from "../calendar/privacy/personal-employees.js";
import { Visibility } from "../calendar/privacy/readable.js";
import { getHold, type HeldRecord } from "../sessions/held/held-sessions.js";
import { holdStillApplies } from "../sessions/held/standing.js";
import { toolsServed } from "../sessions/held/handover.js";
import { verifySessionCapability, CALLER_SESSION_HEADER } from "../mcp/identity.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { memberIdOf } from "../work-items/member-identity.js";
import type { ApiContext } from "./api.js";
import { headerString, resolveCallerIdentity } from "./session-comm-guards.js";
import type { Session } from "../shared/types.js";
import { json, matchRoute, type ParsedRoute } from "./route-helpers.js";
import { recordReceived } from "./private-mark-recorder.js";
import { armPrivateNotice } from "./private-notice.js";
import { heldCalendar } from "./held/calendar.js";
import * as chats from "./held/chats.js";
import { HAND_ON, type HeldContext } from "./held/context.js";
import * as notes from "./held/notes.js";
import * as todos from "./held/todos.js";

/**
 * The router for held sessions (call C93): every request a held session's tools make is answered here, and by nothing else.
 *
 * Which session is asking is read from the gateway's own record: the capability proves which session the request is, and the
 * list of tools it was held to is the one written when it was made, never anything the request says. A route that is not
 * in the table below does not exist for it, so a route added to the gateway tomorrow is closed to held sessions until somebody
 * adds it here (a test goes over every route there is). It never falls through to the general router, with one exception named
 * in the table: a message into a chat, which is the ordinary send once the chat and the words are judged, so that a held
 * session's words carry the same loop limit, retry key, framing and stop as anybody's (`HAND_ON`).
 */

type Run = (held: HeldContext) => void | typeof HAND_ON | Promise<void | typeof HAND_ON>;

interface HeldRoute {
  /** The held tool whose call this is: a session held to a list without it has no such route. `*` is every held session's. */
  tool: string;
  method: string;
  pattern: string;
  run: Run;
}

/** The gateway's own handover call from a held session's server (sessions/held/handover.ts): every held session's, whatever its list. */
const HANDOVER = "/api/internal/held/tools-served";

const row = (tool: string, method: string, pattern: string, run: Run): HeldRoute => ({ tool, method, pattern, run });

/** What a calendar tool's op calls on the calendar's own routes: its person's calendar only. */
const CALENDAR_PATHS: ReadonlyArray<readonly [string, string]> = [
  ["GET", "/api/calendar"],
  ["GET", "/api/work-items/:id/schedule"], ["PATCH", "/api/work-items/:id/schedule"],
  ["POST", "/api/calendar/busy"], ["PATCH", "/api/calendar/busy/:id"], ["DELETE", "/api/calendar/busy/:id"],
  ["POST", "/api/calendar/time-off"],
  ["PUT", "/api/calendar/overrides/:date"], ["DELETE", "/api/calendar/overrides/:date"], ["POST", "/api/calendar/day-load/:date/defer"],
  ["POST", "/api/calendar/blocks"], ["PATCH", "/api/calendar/blocks/:id"], ["DELETE", "/api/calendar/blocks/:id"],
  ["POST", "/api/calendar/occurrences/:todoId/skip"],
  ["POST", "/api/calendar/runs"],
  ["POST", "/api/calendar/replan-from-now"],
];

export const HELD_ROUTES: readonly HeldRoute[] = [
  row("list_work_items", "GET", "/api/work-items", todos.listTodos),
  row("search_work_items", "GET", "/api/search/work-items", todos.listTodos),
  row("get_work_item", "GET", "/api/work-items/:id", todos.showTodo),
  // `edit_work_item` reads the Todo for its version before it writes.
  row("edit_work_item", "GET", "/api/work-items/:id", todos.showTodo),
  row("get_work_item_tree", "GET", "/api/work-items/:id/tree", todos.showTree),
  row("list_work_item_comments", "GET", "/api/work-items/:id/comments", todos.showComments),
  row("list_work_item_attachments", "GET", "/api/work-items/:id/attachments", todos.showAttachments),
  row("create_work_item", "POST", "/api/work-items", todos.createTodo),
  row("edit_work_item", "PATCH", "/api/work-items/:id", todos.editTodo),
  row("update_work_item", "POST", "/api/work-items/:id/status", todos.setStatus),
  row("comment_work_item", "POST", "/api/work-items/:id/comments", todos.commentOnTodo),
  row("assign_work_item", "POST", "/api/work-items/:id/assign", todos.assignTodo),
  row("dispatch_work_item", "POST", "/api/work-items/:id/dispatch", todos.startTodo),
  row("delegate_task", "POST", "/api/delegations", todos.delegateTodo),
  row("spawn_session", "POST", "/api/sessions", chats.startChat),
  row("send_to_session", "POST", "/api/sessions/:id/message", chats.writeInChat),
  row("read_session", "GET", "/api/sessions/:id", chats.readChat),
  row("list_sessions", "GET", "/api/sessions/:id/children", chats.listChats),
  row("list_sessions", "GET", "/api/sessions", chats.listChats),
  row("stop_session", "POST", "/api/sessions/:id/stop", chats.stopChat),
  row("list_notes", "GET", "/api/notes", notes.listNotes),
  row("read_note", "GET", "/api/notes/read", notes.readNote),
  row("create_note", "POST", "/api/notes", notes.createNote),
  row("update_note", "PUT", "/api/notes", notes.updateNote),
  ...CALENDAR_PATHS.map(([method, pattern]) => row("calendar", method, pattern, heldCalendar)),
  // A scheduler run on a member's calendar has these two tools and no others.
  row("calendar_run_context", "POST", "/api/calendar/run-turn/context", heldCalendar),
  row("calendar_run_submit", "POST", "/api/calendar/run-turn/submit", heldCalendar),
  row("*", "POST", HANDOVER, (held) => json(held.res, { served: toolsServed(held.session.id) })),
];

const NOT_THERE = { error: "Not available to this assistant" };

function parseTarget(req: IncomingMessage): { method: string; pathname: string; url: URL } | undefined {
  const raw = req.url || "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || /[\x00-\x1f\\]/.test(raw)) return undefined;
  try {
    const url = new URL(raw, "http://localhost");
    return { method: req.method || "GET", pathname: url.pathname, url };
  } catch {
    return undefined;
  }
}

/** The route of the table that answers this request for a session held to these tools, or undefined. */
export function heldRouteFor(tools: readonly string[], method: string, pathname: string): { route: HeldRoute; params: Record<string, string> } | undefined {
  for (const route of HELD_ROUTES) {
    if (route.method !== method || (route.tool !== "*" && !tools.includes(route.tool))) continue;
    const params = matchRoute(route.pattern, pathname);
    if (params) return { route, params };
  }
  return undefined;
}

/** FR-078: what private content a held session is handed marks it, as it does any session: the general router records the rest. */
function recordHeld(res: ServerResponse, held: HeldContext): void {
  const reader = { kind: "session" as const, sessionId: held.session.id, employee: held.session.employee ?? null };
  recordReceived(res, held.route, { kind: "session", callerId: held.session.id }, () => new Visibility(held.db, reader));
}

/** What a held request is answered with before its handler runs: the refusal, or the context the handler is given. */
type Prepared = { held: HeldContext; run: Run } | { status: number; body: unknown };

function contextOf(req: IncomingMessage, res: ServerResponse, context: ApiContext, parts: { target: ParsedRoute; params: Record<string, string>; session: Session; hold: HeldRecord }): HeldContext {
  const { target, params, session, hold } = parts;
  const db = initDb();
  const userId = memberIdOf(hold.person) ?? "";
  return { req, res, route: target, params, context, db, session, hold, person: hold.person, userId, employee: session.employee ?? "", viewer: new Viewer(db, userId) };
}

function prepare(req: IncomingMessage, res: ServerResponse, context: ApiContext, sessionId: string): Prepared {
  const hold = getHold(sessionId);
  const session = getSession(sessionId);
  if (!hold || !session) return { status: 404, body: NOT_THERE };
  const standing = holdStillApplies(initDb(), hold);
  if (!standing.ok) return { status: 403, body: { error: standing.reason } };
  const removed = removedEmployeeRefusal(initDb(), session.employee);
  if (removed) return { status: 403, body: { error: removed } };
  const target = parseTarget(req);
  if (!target) return { status: 400, body: { error: "Invalid request target" } };
  const found = heldRouteFor(hold.tools, target.method, target.pathname);
  // A route for a tool, for a person who is no member's, is not there; the handover alone is every held session's.
  if (!found || (found.route.tool !== "*" && memberIdOf(hold.person) === undefined)) return { status: 404, body: NOT_THERE };
  return { held: contextOf(req, res, context, { target, params: found.params, session, hold }), run: found.route.run };
}

async function answer(req: IncomingMessage, res: ServerResponse, context: ApiContext, sessionId: string, proceed: () => void | Promise<void>): Promise<void> {
  const prepared = prepare(req, res, context, sessionId);
  if (!("held" in prepared)) return json(res, prepared.body, prepared.status);
  const { held, run } = prepared;
  // What it reads of a private board comes with the notice, as to any session: its own board's, in the words for a member's employee.
  armPrivateNotice(res, held.route, held.session.id);
  let outcome: void | typeof HAND_ON;
  try {
    recordHeld(res, held);
    outcome = await run(held);
  } catch {
    if (!res.headersSent) json(res, { error: "Internal error" }, 500);
    else if (!res.writableEnded) res.end();
    return;
  }
  if (outcome === HAND_ON) await proceed();
}

/**
 * The held router's answer to this request, or false when it is not a held session's. A request that names a held session without
 * proving it is one, or that is for one whose hold no longer applies, is refused here too: it never reaches the general router.
 */
export function answerHeld(req: IncomingMessage, res: ServerResponse, context: ApiContext, proceed: () => void | Promise<void>): false | Promise<void> {
  if (!(req.url || "/").startsWith("/api/")) return false;
  const identity = resolveCallerIdentity(req.headers, {
    sessionExists: (id) => !!getSession(id), verifySessionCapability, requireCapability: true,
  });
  if (identity.kind === "session") return getHold(identity.callerId) ? answer(req, res, context, identity.callerId, proceed) : false;
  const named = headerString(req.headers[CALLER_SESSION_HEADER]);
  if (named && getHold(named)) {
    json(res, { error: "forbidden" }, 403);
    return Promise.resolve();
  }
  return false;
}
