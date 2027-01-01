import type { Database as DatabaseType } from "better-sqlite3";
import type { ServerResponse } from "node:http";
import { calendarsNamedIn, notesCarried, privateBoardsCarried, projectBoardsIn, seriesBoardsIn } from "../calendar/privacy/detect.js";
import { inheritMarks, inheritNoteMarks, keepLinkMark, recordMarks, recordNoteMarks } from "../calendar/privacy/marks.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { chatsBehindFile } from "../calendar/privacy/file-access.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { getScheduledMessage } from "../sessions/scheduled-messages.js";
import { isTodoId } from "../work-items/id.js";
import { isPrunedRoute } from "./private-read-filter.js";
import { tapSuccess } from "./response-tap.js";
import { matchRoute, type ParsedRoute } from "./route-helpers.js";
import type { CallerIdentity } from "./session-comm-guards.js";

/**
 * FR-078: what private content a session is handed is recorded against it. One call in `handleApiRequest`, after the
 * gates that hide what the caller may not read: it looks at what the successful answer names (the Todos and sessions in
 * its path and body) and marks the calling session with the private boards among them that it is a member of, and the
 * notes their sessions are marked with that it may read.
 */

const ID_KEYS = new Set(["id", "todoId", "workItemId", "sessionId", "childSessionId"]);
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Named {
  todos: Set<string>;
  sessions: Set<string>;
}

function addId(named: Named, value: unknown, sessions = true): void {
  if (typeof value !== "string") return;
  if (isTodoId(value)) named.todos.add(value);
  else if (sessions && SESSION_ID.test(value)) named.sessions.add(value);
}

function collect(named: Named, value: unknown, sessions: boolean): void {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (ID_KEYS.has(key)) addId(named, child, sessions);
    else collect(named, child, sessions);
  }
}

/** Replies that carry what sessions hold. A session id in any other (a cron job's last run) hands over nothing of it. */
function holdsSessionContent(pathname: string): boolean {
  return ["/api/sessions", "/api/search/", "/api/calendar/runs", "/api/engine-limits"].some((prefix) => pathname.startsWith(prefix))
    || matchRoute("/api/work-items/:id/sessions", pathname) !== null || isPrunedRoute(pathname);
}

/**
 * Whether the request is about the caller's own session, which alone makes its own id a read: a row of its own in a
 * list or a search hands it nothing. A connector's client reads delivered results back this way (C34).
 */
function readsItself(route: ParsedRoute, sessionId: string): boolean {
  // The id as the route reads it: a percent-encoded one is the same session, and must not be a way to read it unmarked.
  const named = matchRoute("/api/sessions/:id", route.pathname.split("/").slice(0, 4).join("/"))?.id;
  return route.method === "GET" && named === sessionId && matchRoute("/api/sessions/:id/children", route.pathname) === null;
}

/** A read is about what its path names: a file or a log of a Todo or session names neither in its body, nor does a stored file its chats. */
function namedByPath(named: Named, route: ParsedRoute): void {
  for (const id of chatsBehindFile(route)) named.sessions.add(id);
  if (route.method !== "GET") return;
  const head = route.pathname.split("/").slice(0, 4).join("/");
  addId(named, matchRoute("/api/work-items/:id", head)?.id);
  addId(named, matchRoute("/api/sessions/:id", head)?.id);
}

/** The private boards among what was named that the caller is a member of, or was started for. */
function boardsReceived(db: DatabaseType, seen: Visibility, named: Named, body: unknown): string[] {
  const rows = db.prepare("SELECT id, work_item_id AS workItemId FROM sessions WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify([...named.sessions])) as Array<{ id: string; workItemId: string | null }>;
  const todos = [...named.todos, ...rows.flatMap((row) => row.workItemId ?? [])].filter((id) => seen.canReadTodo(id));
  const marked = privateBoardsCarried(db, { sessions: [...named.sessions].map((id) => ({ id })) }); // a deleted chat keeps its marks, and its files
  return [
    ...privateBoardsCarried(db, { todos }),
    ...[...marked, ...privateBoardsCarried(db, { eventsOf: calendarsNamedIn(db, body), boards: [...seriesBoardsIn(db, body), ...projectBoardsIn(db, body)] })]
      .filter((board) => seen.canReadBoard(board)),
  ];
}

/** Marks the session with what was named that it may read: the private boards, and the notes of the chats named. */
function recordNamed(db: DatabaseType, sessionId: string, seen: Visibility, named: Named, body: unknown): void {
  recordMarks(db, sessionId, boardsReceived(db, seen, named, body));
  const sessions = [...named.sessions].map((id) => ({ id })); // a deleted chat keeps these as well
  recordNoteMarks(db, sessionId, notesCarried(db, { sessions }).filter((note) => seen.canReadNote(note)));
}

/**
 * The session a message set to go out later is for. Its words are written now, with what the caller has read now, and may
 * go out after a connector's marks have lapsed, so the session they are for is marked as they are written.
 */
function scheduledFor(route: ParsedRoute): string | undefined {
  if (route.method === "PATCH") return getScheduledMessage(matchRoute("/api/scheduled-messages/:id", route.pathname)?.id ?? "")?.targetSessionId;
  return route.method === "POST" ? matchRoute("/api/sessions/:id/scheduled-messages", route.pathname)?.id : undefined;
}

/** The session a write hands the caller's content to: the one messaged, spawned or delegated to. */
function handedTo(route: ParsedRoute, body: unknown): string | undefined {
  const later = scheduledFor(route);
  if (later) return later;
  if (route.method !== "POST") return undefined;
  const messaged = matchRoute("/api/sessions/:id/message", route.pathname);
  if (messaged) return messaged.id;
  const reply = (body ?? {}) as { id?: unknown; sessionId?: unknown };
  const started = route.pathname === "/api/sessions" ? reply.id : route.pathname === "/api/delegations" ? reply.sessionId : undefined;
  return typeof started === "string" ? started : undefined;
}

/** The chat named in the path that a write puts the caller's words into: messaged now or later, or given a file. */
function wordsPutInto(route: ParsedRoute): string | undefined {
  const later = scheduledFor(route);
  if (later) return later;
  if (route.method !== "POST") return undefined;
  return (matchRoute("/api/sessions/:id/message", route.pathname) ?? matchRoute("/api/sessions/:id/attachments", route.pathname))?.id;
}

const HAND_ON = Symbol("hand-on-note-marks");
type HandingOn = ServerResponse & { [HAND_ON]?: () => void };

/**
 * The route has taken the caller's words: the chat they go to takes the caller's note marks now, before it stores them,
 * runs them or tells anyone of them. A request a gate or the route refuses never gets here, and marks nothing: it would
 * close a chat to its own person with a note none of which reached it.
 */
export function handOnNoteMarks(res: ServerResponse): void {
  (res as HandingOn)[HAND_ON]?.();
}

function parsed(body: Buffer | string | undefined, isJson: boolean): unknown {
  if (body === undefined || !isJson) return undefined;
  try {
    return JSON.parse(String(body));
  } catch {
    return undefined;
  }
}

function record(sessionId: string, route: ParsedRoute, seen: Visibility, body: unknown): void {
  const db = initDb();
  // A message's acknowledgement carries nothing of the session messaged.
  if (!(route.method === "POST" && matchRoute("/api/sessions/:id/message", route.pathname))) {
    const named: Named = { todos: new Set(), sessions: new Set() };
    namedByPath(named, route);
    collect(named, body, holdsSessionContent(route.pathname));
    if (!readsItself(route, sessionId)) named.sessions.delete(sessionId);
    recordNamed(db, sessionId, seen, named, body);
  }
  const target = handedTo(route, body);
  if (target) inheritMarks(db, sessionId, target);
}

/** A file is streamed, so what a read's path names is recorded as the reply starts, before a byte of it leaves. */
function recordOnHead(res: ServerResponse, sessionId: string, route: ParsedRoute, seen: Visibility): void {
  const named: Named = { todos: new Set(), sessions: new Set() };
  namedByPath(named, route);
  if (!readsItself(route, sessionId)) named.sessions.delete(sessionId);
  if (named.todos.size + named.sessions.size === 0) return;
  const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => ServerResponse;
  res.writeHead = ((status: number, ...rest: unknown[]) => {
    if (status >= 200 && status < 300) recordNamed(initDb(), sessionId, seen, named, undefined);
    return writeHead(status, ...rest);
  }) as typeof res.writeHead;
}

export function recordReceived(res: ServerResponse, route: ParsedRoute, caller: CallerIdentity, visibility: () => Visibility): void {
  if (caller.kind !== "session") return;
  const seen = visibility();
  if (!seen.anyMarked) return;
  const sessionId = caller.callerId;
  keepLinkMark(initDb(), sessionId);
  const into = wordsPutInto(route);
  if (into) (res as HandingOn)[HAND_ON] = () => inheritNoteMarks(initDb(), sessionId, into);
  tapSuccess(res, (body, isJson) => {
    try {
      record(sessionId, route, seen, parsed(body, isJson));
    } catch (error) {
      // Unrecorded content must not be handed out.
      logger.warn(`[private-boards] could not record what session ${sessionId} received: ${error instanceof Error ? error.message : error}`);
      return JSON.stringify({ error: "The private-board record could not be written" });
    }
    return body;
  });
  recordOnHead(res, sessionId, route, seen);
}
