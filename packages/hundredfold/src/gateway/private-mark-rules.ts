import type { Database as DatabaseType } from "better-sqlite3";
import { boardOfCalendarWords, personalBoardFor } from "../calendar/privacy/boards.js";
import { dispatchRefusal } from "../calendar/privacy/dispatch-refusal.js";
import { BOARD_ONLY } from "../calendar/privacy/personal-employees.js";
import type { MarkedSession } from "../calendar/privacy/mark-readers.js";
import { writesReopenAt } from "../calendar/privacy/marks.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { sessionCalendars } from "../calendar/privacy/session-calendars.js";
import { SERIES_BOARD_SQL } from "../calendar/series-schema.js";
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

const SCHEDULING_REASON = "put a reason on a Todo whose board has readers who are not members of the private board; send the change without it";

/**
 * When a Todo is worked on may be changed whatever board it is on (plan call C49). Every field of that body but `reason`
 * takes a number, a flag, a time that is parsed, or the name of something already there (calendar/schedule-patch.ts), so
 * only a reason carries words. Whose calendar it may be on is still the route's to decide. The query is not read there.
 */
const scheduling: WriteRule = async (write) => {
  if ((await write.body()).reason === undefined) return undefined;
  return (await pathTodo(write)) && SCHEDULING_REASON;
};

/** The fields of a Todo's own edit (`PATCH /api/work-items/:id`) that a body of dates may also carry: the version it is made against. */
const DATE_EDIT_FIELDS: ReadonlySet<string> = new Set(["dueAt", "startAt", "expectedVersion"]);

/**
 * When a Todo is due or may start, like when it is worked on, may be changed whatever board it is on (plan call C49), by
 * the body of a due or start date and nothing else. A date is a time the route parses, or null, and a value it does not
 * parse is refused and kept nowhere, so it carries no words; every other field of the edit does (a title, a body, a person's
 * name, a key kept as text, a reason). The version is the one field beside them, and a number. Which Todos the session
 * may reach at all is still the access and scope gates' to decide.
 */
const datesOnly = (body: Record<string, unknown>): boolean => {
  const fields = Object.keys(body);
  return fields.some((field) => field !== "expectedVersion")
    && fields.every((field) => DATE_EDIT_FIELDS.has(field))
    && ((["dueAt", "startAt"] as const).every((field) => body[field] === undefined || body[field] === null || typeof body[field] === "string"))
    && (body.expectedVersion === undefined || typeof body.expectedVersion === "number");
};

const todoEdit: WriteRule = async (write) => {
  if (write.method !== "PATCH") return todoWrite(write);
  if (idOn(write.pathname, "/api/work-items/:id/schedule")) return scheduling(write);
  return idOn(write.pathname, "/api/work-items/:id") && datesOnly(await write.body()) ? undefined : todoWrite(write);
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
  return !!item && dispatchRefusal(db, item, employee, BOARD_ONLY) !== undefined;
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

const BLOCK_TODO_SQL = "SELECT todo_id FROM calendar_work_blocks WHERE id = ?";
const SERIES_SQL = `SELECT ${SERIES_BOARD_SQL} AS board, template FROM calendar_series WHERE id = ?`;
/** One being made has to have a title, so there is no sending it without. */
const seriesWords = (made: boolean): string => `put a repeating Todo's words on a board whose readers are not all members of the private board; make it on ${
  made ? "that board, or send the change without them" : "the private board instead"}`;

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
  write.method === "POST" || body.template !== undefined || body.board !== undefined || body.parentId !== undefined;

const reasoned = (write: MarkedWrite, body: Record<string, unknown>): boolean => !!text(body.reason) || !!text(write.query.get("reason"));

/** The board a series write is for: a repeat under a Todo is on that Todo's board, whatever else it names. */
const seriesBoard = (body: Record<string, unknown>, stored: string | undefined): string | undefined =>
  boardOf(body.parentId) ?? text(body.board) ?? stored;

/**
 * A repeating Todo's title and notes become the title of every Todo it makes, on its board. A write that carries them, or
 * moves them to another board, must name a board the content may go to, as must one with a reason, which hands its
 * assignee nothing. Pausing, ending or deleting without one carries none.
 */
function seriesWrite(write: MarkedWrite, body: Record<string, unknown>, id: string | undefined): string | undefined {
  const handsOn = seriesHandsOn(write, body);
  if (!handsOn && !reasoned(write, body)) return undefined;
  const stored = id ? write.db.prepare(SERIES_SQL).get(id) as { board: string; template: string } | undefined : undefined;
  const board = seriesBoard(body, stored?.board);
  if (board === undefined || !write.marked.mayWrite(board)) return seriesWords(id !== undefined);
  return handsOn ? seriesAssignee(write, body.template, stored && JSON.parse(stored.template)) : undefined;
}

const CALENDAR_REASON = "put a reason on a calendar, which people off the private board read; send the change without it";

function skipWrite(write: MarkedWrite, body: Record<string, unknown>, todoId: string | undefined): string | undefined {
  return !reasoned(write, body) || write.marked.mayWrite(boardOf(todoId)) ? undefined : CALENDAR_REASON;
}

/** The calendar a write names as its route reads it, else that of the person its session acts for. */
function calendarOf(write: MarkedWrite, body: Record<string, unknown>, inQuery: boolean): string | undefined {
  const { sessionId } = write.marked;
  return text(body.owner ?? (inQuery ? write.query.get("owner") : undefined))
    ?? sessionCalendars(write.db, { kind: "session", sessionId, employee: getSession(sessionId)?.employee ?? null }).own;
}

/**
 * An event made a Todo takes the event's words, and any reason, to the board named; left unnamed, that is its owner's
 * personal one. What is done with an event is read by whoever reads that calendar's events, who are on the same board.
 */
function eventWrite(write: MarkedWrite, body: Record<string, unknown>, makesTodo: boolean): string | undefined {
  const board = makesTodo ? text(body.board) : undefined;
  if (board !== undefined) return write.marked.mayWrite(board) ? undefined : OTHER_BOARD;
  if (!reasoned(write, body)) return undefined;
  const owner = calendarOf(write, body, true);
  return owner !== undefined && write.marked.mayWrite(personalBoardFor(write.db, owner)) ? undefined : CALENDAR_REASON;
}

const SCHEDULE_ROUTE = "/api/calendar/schedules/:id";

/** What a path names that is stored, and whose calendar it is on: that one's, whatever calendar the request names. */
const STORED_OWNER: ReadonlyArray<readonly [string, string]> = [
  ["/api/calendar/busy/:id", "SELECT owner FROM calendar_busy_blocks WHERE id = ?"],
  ["/api/calendar/blocks/:id", "SELECT owner FROM calendar_work_blocks WHERE id = ?"],
  [SCHEDULE_ROUTE, "SELECT owner FROM calendar_schedules WHERE id = ?"],
];

/** The calendar a write puts its words on; undefined when what its path names is not there. */
function calendarWritten(write: MarkedWrite, body: Record<string, unknown>): string | undefined {
  for (const [route, sql] of STORED_OWNER) {
    const id = idOn(write.pathname, route)?.id;
    if (id) return write.db.prepare(sql).pluck().get(id) as string | undefined;
  }
  return calendarOf(write, body, write.method === "DELETE" && idOn(write.pathname, "/api/calendar/overrides/:date") !== undefined);
}

/** Whether the words stay among the private board's members: on a Todo of a board they may go to, or on a member's calendar. */
function mayCarryWords(write: MarkedWrite, body: Record<string, unknown>): boolean {
  const block = idOn(write.pathname, "/api/calendar/blocks", "/api/calendar/blocks/:id");
  const todoId = block?.id ? write.db.prepare(BLOCK_TODO_SQL).pluck().get(block.id) : block && text(body.todoId);
  if (write.marked.mayWrite(boardOf(todoId))) return true;
  const owner = calendarWritten(write, body);
  return owner !== undefined && write.marked.mayWrite(boardOfCalendarWords(write.db, owner));
}

const OPEN_CALENDAR = "on a calendar, which people off the private board read";

/**
 * Words on a calendar itself: a title, a reason or a name. A schedule cannot be written without its name, and the id a
 * new one is given is shown on every Todo that uses it, so neither has a way to be sent without.
 */
function wordsWrite(write: MarkedWrite, body: Record<string, unknown>): string | undefined {
  const written = [body.title, body.reason, body.name, write.query.get("reason")].some((value) => text(value));
  if (!written || mayCarryWords(write, body)) return undefined;
  if (write.method === "DELETE" || !idOn(write.pathname, SCHEDULE_ROUTE)) return `put a title or reason ${OPEN_CALENDAR}; send the change without it`;
  return calendarWritten(write, body) === undefined
    ? "make a schedule, whose id is shown to everyone who reads a Todo planned in it; leave that to the calendar's owner"
    : `write a schedule's name ${OPEN_CALENDAR}, and a schedule has to have one; leave that to the calendar's owner`;
}

/**
 * The writes whose words belong to the calendar and not to a Todo, a schedule or an event: a busy block's title and
 * reason, time off, a day's change, and the reason on re-planning or lightening a day. A marked session may give them:
 * they are kept as private words, shown to those who may read every board the session carries and to nobody else, and
 * no row or record holds them (plan call C56, calendar/privacy/words.ts).
 */
const KEPT_PRIVATELY = [
  "/api/calendar/busy", "/api/calendar/busy/:id", "/api/calendar/time-off", "/api/calendar/overrides/:date",
  "/api/calendar/replan-from-now", "/api/calendar/day-load/:date/defer",
] as const;

/**
 * What a calendar's settings take that is words and not a number, a flag or a name the operator allows (call 12): `effort`
 * is any text up to 200 characters, kept in a file the scheduler's sessions read, so a session that has read private content
 * may not write it. `employee`, `engine` and `model` are refused unless the operator names them in `calendar.runs.allowed`,
 * and the limits are numbers and flags. The file's own text, which holds the owner's rules, is no session's to write at all.
 */
const FREE_TEXT_SETTINGS = ["effort"] as const;

const SETTING_WORDS = "put words in a calendar's settings file, which people off the private board read; leave effort as it is";

function settingsWrite(body: Record<string, unknown>): string | undefined {
  const set = body.set;
  const named = typeof set === "object" && set !== null && !Array.isArray(set) ? set as Record<string, unknown> : {};
  return FREE_TEXT_SETTINGS.some((key) => named[key] !== undefined && named[key] !== null) ? SETTING_WORDS : undefined;
}

/** A calendar's free text is held to who reads it: the board of the Todo it is about, or whoever may open the calendar. */
const calendar: WriteRule = async (write) => {
  if (write.pathname.startsWith("/api/calendar/google/")) return "change a calendar connection";
  const body = await write.body();
  if (idOn(write.pathname, "/api/calendar/config")) return settingsWrite(body);
  if (idOn(write.pathname, "/api/calendar/limits")) return undefined;
  const series = idOn(write.pathname, "/api/calendar/series", "/api/calendar/series/:id");
  if (series) return seriesWrite(write, body, series.id);
  const skipped = idOn(write.pathname, "/api/calendar/occurrences/:todoId/skip");
  if (skipped) return skipWrite(write, body, skipped.id);
  const eventTodo = idOn(write.pathname, "/api/calendar/events/:calendarId/:eventId/todo");
  if (eventTodo || idOn(write.pathname, "/api/calendar/events/:calendarId/:eventId")) {
    return eventWrite(write, body, write.method === "POST" && eventTodo !== undefined);
  }
  return idOn(write.pathname, ...KEPT_PRIVATELY) ? undefined : wordsWrite(write, body);
};

export const WRITES_BY_KIND: Readonly<Record<ScopedRouteKind, WriteRule>> = {
  "todo": todoEdit,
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
  // The gateway's own server telling the gateway its tools are served: it carries no words, and a held chat may carry private content.
  "/api/internal/held/tools-served": pass,
  "/api/cron*": refuse("write a scheduled prompt"),
  "/api/calendar*": calendar,
  "/api/work-items/:id/deadline-fixes": pathTodo,
  "/api/cost/report": refuse("write cost reports"),
  "/api/usage/analytics": refuse("write usage analytics"),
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
  "/api/personal-employees*": refuse("change a person's own employees"),
  "/api/departments/:slug": refuse("change a board"),
  "/api/departments/:slug/archive": refuse("change a board"),
  "/api/departments/:slug/unarchive": refuse("change a board"),
  "/api/org*": refuse("change the organisation"),
  "/api/plugins*": refuse("write to a plugin"),
  "/api/tts": refuse("send text to a speech provider"),
  "/api/voice*": ({ pathname }) => (pathname === "/api/voice/end" || pathname === "/api/voice/transcribe" ? undefined : "change voice settings"),
  "/api/terminals*": refuse("open a terminal"),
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
