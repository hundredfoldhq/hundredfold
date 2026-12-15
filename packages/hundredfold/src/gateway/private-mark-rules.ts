import type { Database as DatabaseType } from "better-sqlite3";
import { dispatchRefusal } from "../calendar/privacy/dispatch-refusal.js";
import type { MarkedSession } from "../calendar/privacy/mark-readers.js";
import { writesReopenAt } from "../calendar/privacy/marks.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { getSession } from "../sessions/registry.js";
import { getScheduledMessage } from "../sessions/scheduled-messages.js";
import { noticeTargetSessionId } from "../sessions/turn-requester.js";
import { boardOfTodo } from "../work-items/board-of.js";
import { liveEmployeeSession } from "../work-items/employee-sessions.js";
import { isTodoId } from "../work-items/id.js";
import { getWorkItem } from "../work-items/store.js";
import type { ScopedRouteKind } from "./department-scope/rules.js";
import { matchRoute } from "./route-helpers.js";

/**
 * What each write is to a session carrying private content (FR-078): a rule answers what the session may not do, or
 * nothing when the write may go ahead. Writes are classified by the department-scope table's kinds, and the routes
 * that table refuses by their own entry below, so a new route cannot be added without one. Anything else is refused.
 */

export interface MarkedWrite {
  db: DatabaseType;
  marked: MarkedSession;
  method: string;
  pathname: string;
  query: URLSearchParams;
  /** The `:id` in the path, when the route has one. */
  id: string | undefined;
  /** The JSON body; empty for a body that is none. */
  body(): Promise<Record<string, unknown>>;
  /** The department a scoped caller is held to, which is where the gate after this one files a Todo it creates. */
  scopeBoard: string | undefined;
  /** What the caller may read: a rule leaves what it may not to the route, which answers as for something unknown. */
  seen(): Visibility;
  /** The board a Todo delegated to `employee` without one would be created on. */
  mintBoard(employee: string | null): string | null | undefined;
  defaultBoard(): string | null | undefined;
}

export type WriteRule = (write: MarkedWrite) => string | undefined | Promise<string | undefined>;

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

const boardOf = (todoId: unknown): string | null | undefined => {
  const item = typeof todoId === "string" && isTodoId(todoId.trim()) ? getWorkItem(todoId.trim()) : undefined;
  return item ? boardOfTodo(item) : undefined;
};

const OTHER_BOARD = "write to a board whose readers are not all members of the private board";
const NON_MEMBER = "hand work or messages to someone who is not a member of the private board";

/**
 * The one id a path gives on one of these routes, read as the routes read it, so that an encoded one is not a way round a
 * rule. Undefined on any other path; `{ id: undefined }` on a route that has none.
 */
function idOn(pathname: string, ...routes: string[]): { id: string | undefined } | undefined {
  const params = routes.map((route) => matchRoute(route, pathname)).find((match) => match !== null);
  return params && { id: Object.values(params)[0] };
}

const pass: WriteRule = () => undefined;
const refuse = (what: string): WriteRule => () => what;

/** A write about the Todo in the path. A Todo that does not exist is left for the route to answer. */
const pathTodo: WriteRule = ({ marked, id }) => {
  if (!id || !getWorkItem(id)) return undefined;
  return marked.mayWrite(boardOf(id)) ? undefined : OTHER_BOARD;
};

/** The same, and every other Todo, board or assignee the body names. */
const todoWrite: WriteRule = async (write) => {
  const own = await pathTodo(write);
  if (own) return own;
  const body = await write.body();
  const others = [body.parentId, body.dstId, body.workItemId].filter((id) => boardOf(id) !== undefined).map(boardOf);
  if (typeof body.department === "string") others.push(body.department.trim());
  if (others.some((board) => !write.marked.mayWrite(board))) return OTHER_BOARD;
  const assignee = text(body.assignee);
  return assignee && !assignee.startsWith("@") && !write.marked.mayHandTo(assignee) ? NON_MEMBER : undefined;
};

const todoCreate: WriteRule = async (write) => {
  const body = await write.body();
  // Where the route will put it: under a parent Todo, that one's board (the company board included); else a scoped
  // caller's own department, else the one named.
  const under = boardOf(body.parentId);
  const board = under !== undefined ? under : write.scopeBoard ?? text(body.department) ?? write.defaultBoard();
  if (!write.marked.mayWrite(board)) return OTHER_BOARD;
  const assignee = text(body.assignee);
  return assignee && !assignee.startsWith("@") && !write.marked.mayHandTo(assignee) ? NON_MEMBER : undefined;
};

/** Handing an existing Todo on: it, and any live session the delegation would reuse, must be the content's to go to. */
function delegatedTodo(write: MarkedWrite, todoId: string, employee: string | null): string | undefined {
  if (!getWorkItem(todoId)) return undefined;
  const live = employee ? liveEmployeeSession(todoId, employee) : undefined;
  if (live && !write.marked.isMember({ kind: "session", sessionId: live.id, employee })) return NON_MEMBER;
  return write.marked.mayWrite(boardOf(todoId)) ? undefined : OTHER_BOARD;
}

/** A private Todo going to someone off its board is refused by the route itself, with the code that says so (FR-070). */
const barredByItsBoard = (db: DatabaseType, todoId: string, employee: string | null): boolean => {
  const item = getWorkItem(todoId);
  return !!item && dispatchRefusal(db, item, employee) !== undefined;
};

/** A new session for a member, on a Todo the content may go to. */
const delegation: WriteRule = async (write) => {
  const body = await write.body();
  const employee = text(body.employee) ?? null;
  const todoId = text(body.workItemId);
  if (todoId && barredByItsBoard(write.db, todoId, employee)) return undefined;
  if (!write.marked.mayHandTo(employee)) return NON_MEMBER;
  if (todoId) return delegatedTodo(write, todoId, employee);
  return write.marked.mayWrite(write.mintBoard(employee))
    ? undefined
    : `${OTHER_BOARD}; create the Todo on the private board first and delegate it by workItemId`;
};

const spawn: WriteRule = async (write) => {
  const body = await write.body();
  if (!write.marked.mayHandTo(text(body.employee) ?? null)) return NON_MEMBER;
  return boardOf(body.workItemId) !== undefined && !write.marked.mayWrite(boardOf(body.workItemId)) ? OTHER_BOARD : undefined;
};

/** Itself, a reply (to its parent, or to whoever sent what it is answering), or a session of a member. */
function messageTo(marked: MarkedSession, id: string | undefined): string | undefined {
  const target = id ? getSession(id) : undefined;
  if (!target || target.id === marked.sessionId) return undefined;
  const self = getSession(marked.sessionId);
  if (self && (target.id === self.parentSessionId || target.id === noticeTargetSessionId(self))) return undefined;
  return marked.isMember({ kind: "session", sessionId: target.id, employee: target.employee ?? null }) ? undefined : NON_MEMBER;
}

/**
 * The same for words that wait to be sent. A connector anchor's marks lapse (C34), so its words could go out after they
 * had, with nothing left to mark who receives them: while they hold, it schedules nothing.
 */
const messageLater = ({ db, marked }: MarkedWrite, id: string | undefined): string | undefined =>
  messageTo(marked, id) ?? (writesReopenAt(db, marked.sessionId) ? "schedule a message" : undefined);

const message: WriteRule = (write) => {
  const later = idOn(write.pathname, "/api/sessions/:id/scheduled-messages");
  return later ? messageLater(write, later.id) : messageTo(write.marked, write.id);
};

/** A message already scheduled: to change or send it is to write to the session it is for. Cancelling it says nothing. */
const scheduledMessage: WriteRule = (write) => {
  if (write.method === "DELETE") return undefined;
  const scheduled = idOn(write.pathname, "/api/scheduled-messages/:id", "/api/scheduled-messages/:id/send");
  const target = getScheduledMessage(scheduled?.id ?? "")?.targetSessionId;
  return write.method === "PATCH" ? messageLater(write, target) : messageTo(write.marked, target);
};

/** A question is written on the Todo it is asked on. One asked in the session's own chat stays with its readers. */
const decisionAsk: WriteRule = async (write) => {
  const todoId = text((await write.body()).workItemId);
  const board = boardOf(todoId);
  if (!todoId || board === undefined || !write.seen().canReadTodo(todoId)) return undefined;
  return write.marked.mayWrite(board) ? undefined : OTHER_BOARD;
};

const EVENT_TODO = /^\/api\/calendar\/events\/[^/]+\/[^/]+\/todo$/;
const BLOCK_TODO_SQL = "SELECT todo_id FROM calendar_work_blocks WHERE id = ?";

/** An event made a Todo takes the event's words to the board named; left unnamed, that is its owner's own. */
function eventTodo(write: MarkedWrite, board: string | undefined): string | undefined {
  return board === undefined || write.marked.mayWrite(board) ? undefined : OTHER_BOARD;
}

const SERIES_SQL = "SELECT board, template FROM calendar_series WHERE id = ?";
const SERIES_WORDS = "put a repeating Todo's words on a board whose readers are not all members of the private board; make it on that board, or send the change without them";

type AssigneeOf = { assignee?: unknown } | null | undefined;

/**
 * Every Todo a series makes is handed to its template's assignee, who must be a member as for one made by hand. A change
 * that names none keeps the one the series has.
 */
function seriesAssignee(write: MarkedWrite, template: unknown, stored: AssigneeOf): string | undefined {
  const named = (template as AssigneeOf)?.assignee;
  const assignee = text(named === undefined ? stored?.assignee : named);
  return assignee && !assignee.startsWith("@") && !write.marked.mayHandTo(assignee) ? NON_MEMBER : undefined;
}

/** Whether a series write carries a Todo's words, or moves the ones it has to another board: what its assignee is handed. */
const seriesHandsOn = (write: MarkedWrite, body: Record<string, unknown>): boolean =>
  write.method === "POST" || body.template !== undefined || body.board !== undefined;

const reasoned = (write: MarkedWrite, body: Record<string, unknown>): boolean => !!text(body.reason) || !!text(write.query.get("reason"));

/**
 * A repeating Todo's title and notes become the title of every Todo it makes, on its board. A write that carries them, or
 * moves them to another board, must name a board the content may go to, as must one with a reason, which hands its
 * assignee nothing. Pausing, ending or deleting without one carries none.
 */
function seriesWrite(write: MarkedWrite, body: Record<string, unknown>, id: string | undefined): string | undefined {
  const handsOn = seriesHandsOn(write, body);
  if (!handsOn && !reasoned(write, body)) return undefined;
  const stored = id ? write.db.prepare(SERIES_SQL).get(id) as { board: string; template: string } | undefined : undefined;
  const board = text(body.board) ?? stored?.board;
  if (board === undefined || !write.marked.mayWrite(board)) return SERIES_WORDS;
  return handsOn ? seriesAssignee(write, body.template, stored && JSON.parse(stored.template)) : undefined;
}

const SKIP_REASON = "put a reason on a calendar, which people off the private board read; send the change without it";

function skipWrite(write: MarkedWrite, body: Record<string, unknown>, todoId: string | undefined): string | undefined {
  return !reasoned(write, body) || write.marked.mayWrite(boardOf(todoId)) ? undefined : SKIP_REASON;
}

/** A block named in the path is on the Todo stored for it, whatever the body says. */
function blockWrite(write: MarkedWrite, body: Record<string, unknown>): string | undefined {
  const written = [body.title, body.reason, body.name, write.query.get("reason")].some((value) => text(value));
  if (!written) return undefined;
  const block = idOn(write.pathname, "/api/calendar/blocks", "/api/calendar/blocks/:id");
  const todoId = block?.id ? write.db.prepare(BLOCK_TODO_SQL).pluck().get(block.id) : block && text(body.todoId);
  return write.marked.mayWrite(boardOf(todoId))
    ? undefined
    : "put a title, reason or name on a calendar, which people off the private board read; send the change without it";
}

/** The calendar is read by people off the board: free text on it must be on a Todo the content may go to. */
const calendar: WriteRule = async (write) => {
  if (write.pathname.startsWith("/api/calendar/google/")) return "change a calendar connection";
  const body = await write.body();
  const series = idOn(write.pathname, "/api/calendar/series", "/api/calendar/series/:id");
  if (series) return seriesWrite(write, body, series.id);
  const skipped = idOn(write.pathname, "/api/calendar/occurrences/:todoId/skip");
  if (skipped) return skipWrite(write, body, skipped.id);
  if (write.method === "POST" && EVENT_TODO.test(write.pathname)) return eventTodo(write, text(body.board));
  return blockWrite(write, body);
};

export const WRITES_BY_KIND: Readonly<Record<ScopedRouteKind, WriteRule>> = {
  "todo": todoWrite,
  "todo-relation": todoWrite,
  "todo-reparent": todoWrite,
  "todo-assign": todoWrite,
  "todo-dispatch": pathTodo,
  "dispatch-config": pathTodo,
  "todo-attach": pathTodo,
  "todo-create": todoCreate,
  "delegation": delegation,
  "decision-ask": decisionAsk,
  "spawn": spawn,
  "session-message": message,
  "own-session": message,
  "own-scheduled-message": scheduledMessage,
  // Stop, compact, detach and reattach carry no content.
  "session": pass,
  "knowledge": refuse("write to shared notes"),
  // Heartbeats and compactions act on the caller's own session.
  "pass": pass,
  // Read kinds; no write has one.
  "todo-list": pass, "todo-trees": pass, "todo-read": pass, "todo-sessions": pass, "sessions-list": pass,
  "session-search": pass, "message-search": pass, "session-children": pass, "org": pass, "org-employee": pass,
  "departments": pass,
};

/** Every route the department-scope table refuses, by its entry there. */
export const WRITES_BY_REFUSED_ROUTE: Readonly<Record<string, WriteRule>> = {
  "/api/config": refuse("change company configuration"),
  "/api/onboarding": refuse("change company configuration"),
  "/api/instances*": refuse("change company configuration"),
  "/api/engines*": refuse("change company configuration"),
  "/api/engine-limits*": refuse("change company limits"),
  "/api/fallback-chains*": refuse("change company configuration"),
  "/api/fallback-preview": refuse("change company configuration"),
  "/api/auto-dispatch*": refuse("write to company dispatch"),
  "/api/board-walk*": refuse("write to company dispatch"),
  "/api/hooks*": refuse("change board hooks"),
  "/api/cron*": refuse("write a scheduled prompt"),
  "/api/calendar*": calendar,
  "/api/work-items/:id/deadline-fixes": pathTodo,
  "/api/cost/report": refuse("write cost reports"),
  "/api/connectors*": refuse("send through a connector"),
  "/api/remote-mcp": refuse("use the remote connector"),
  "/api/files*": refuse("upload shared files"),
  "/api/search/global": refuse("write to search"),
  "/api/search*": refuse("write to search"),
  "/api/skills*": refuse("write shared skills"),
  "/api/sprints*": refuse("write sprints"),
  "/api/work-items/:id/sprint": refuse("write sprints"),
  "/api/work-items/:id/archive": pathTodo,
  "/api/boards*": refuse("change a board"),
  "/api/departments/:slug": refuse("change a board"),
  "/api/departments/:slug/archive": refuse("change a board"),
  "/api/departments/:slug/unarchive": refuse("change a board"),
  "/api/org*": refuse("change the organisation"),
  "/api/plugins*": refuse("write to a plugin"),
  "/api/tts": refuse("send text to a speech provider"),
  "/api/voice*": ({ pathname }) => (pathname === "/api/voice/end" || pathname === "/api/voice/transcribe" ? undefined : "change voice settings"),
  "/api/terminals*": refuse("open a terminal"),
  "/api/todo-captures*": refuse("write to the capture inbox"),
  "/api/pins*": refuse("change pins"),
  "/api/auth*": refuse("change authentication"),
  "/api/logs": refuse("write logs"),
  "/api/system/restart": refuse("restart the gateway"),
  "/api/callback-deliveries*": refuse("requeue callbacks"),
  "/api/sessions/bulk-delete": refuse("delete sessions"),
  "/api/work-items/archive-done-sessions": refuse("archive sessions"),
  "/api/sessions/:id/queue*": refuse("change a session's queue"),
  "/api/sessions/:id/files/:mode": refuse("write file links"),
  "/api/sessions/:id/duplicate": refuse("copy a session"),
  "/api/sessions/:id/archive": refuse("archive sessions"),
  "/api/sessions/:id/unarchive": refuse("unarchive sessions"),
  "/api/sessions/:id/reset": refuse("reset sessions"),
  "/api/labels*": refuse("change labels"),
  "/api/decisions/:id/answer": refuse("answer a decision"),
  "/api/decisions/:id": refuse("change a decision"),
};
