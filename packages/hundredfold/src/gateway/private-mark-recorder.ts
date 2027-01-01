import type { Database as DatabaseType } from "better-sqlite3";
import type { ServerResponse } from "node:http";
import { calendarsNamedIn, notesCarried, privateBoardsCarried, projectBoardsIn, seriesBoardsIn } from "../calendar/privacy/detect.js";
import { inheritMarks, keepLinkMark, recordMarks, recordNoteMarks } from "../calendar/privacy/marks.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { chatsBehindFile } from "../calendar/privacy/file-access.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { isTodoId } from "../work-items/id.js";
import { isPrunedRoute } from "./private-read-filter.js";
import { marksSessionOf } from "./named-session.js";
import { tapSuccess } from "./response-tap.js";
import { matchRoute, type ParsedRoute } from "./route-helpers.js";
import type { CallerIdentity } from "./session-comm-guards.js";

/**
 * FR-078: what private content a session is handed is recorded against it. One call in `handleApiRequest`, after the
 * gates that hide what the caller may not read: it looks at what the successful answer names (the Todos and sessions in
 * its path and body) and marks the calling session with the private boards among them that it is a member of, and the
 * notes their sessions are marked with that it may read.
 *
 * What a session hands on is marked where it is handed over, in the write that stores the words (`hand-over.ts`). The one
 * thing left to pass on here is what a delegation's own answer told the caller: the board of the Todo it names.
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

/** The delegate's session, where the answer is a delegation's: its Todo link already closes it, and the mark keeps it so. */
function delegatedTo(route: ParsedRoute, body: unknown): string | undefined {
  if (route.method !== "POST" || route.pathname !== "/api/delegations") return undefined;
  const { sessionId } = (body ?? {}) as { sessionId?: unknown };
  return typeof sessionId === "string" ? sessionId : undefined;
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
  const delegate = delegatedTo(route, body);
  if (delegate) inheritMarks(db, sessionId, delegate);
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
  const sessionId = marksSessionOf(caller);
  if (sessionId === undefined) return;
  const seen = visibility();
  if (!seen.anyMarked) return;
  keepLinkMark(initDb(), sessionId);
  // A memory answer names nothing private: `memory/provenance.ts` has taken that out. What is left is an entry's own words,
  // which may be exactly a project's id, and reading them as naming it would mark the reader for good (specs/017, FR-028a).
  if (route.pathname.split("/")[2] === "memory") return;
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
