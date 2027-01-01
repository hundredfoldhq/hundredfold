import type { ServerResponse } from "node:http";
import { PRIVATE_NOTICE_HEADER, PRIVATE_NOTICE_KEY, privateNotice, ROUTE_BOARDS, ROUTE_SESSIONS } from "../calendar/privacy/notice.js";
import { calendarsNamedIn, projectBoardsIn, seriesBoardsIn } from "../calendar/privacy/detect.js";
import { chatsBehindFile } from "../calendar/privacy/file-access.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { isTodoId } from "../work-items/id.js";
import { matchRoute, type ParsedRoute, type ResWithEncoding } from "./route-helpers.js";

/**
 * The private-board notice on the gateway's answers (FR-077). One call in `handleApiRequest` for a tool call: any
 * successful answer about Todos or sessions, or a read of a stored file, that carries private content says so, so every
 * tool that reads it does. It names the Todos and sessions the answer carries; the detector says whether any of them is private. An object
 * answer opens with the notice; a list answer cannot, so it carries the notice in a header.
 */

const TODO_ROUTES = ["/api/work-items", "/api/delegations", "/api/calendar", "/api/projects", "/api/departments"];
/** Answers that carry what sessions hold: their transcripts, titles and excerpts. */
const SESSION_ROUTES = ["/api/sessions", "/api/search/"];

interface Carried {
  todos: Set<string>;
  /** Ids a session answer names; only those that are sessions count. */
  sessions: Set<string>;
}

function collect(value: unknown, carried: Carried, key: string): void {
  if (typeof value === "string") {
    if (isTodoId(value)) carried.todos.add(value);
    else if (key === "id" || key === "sessionId") carried.sessions.add(value);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [name, entry] of Object.entries(value)) collect(entry, carried, name);
}

/** Each named session with the Todo it is linked to, which is what the detector reads. */
function sessionsNamed(ids: Set<string>): Array<{ id: string; workItemId: string | null }> {
  if (ids.size === 0) return [];
  return initDb()
    .prepare("SELECT id, work_item_id AS workItemId FROM sessions WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify([...ids])) as Array<{ id: string; workItemId: string | null }>;
}

function noticeFor(data: unknown, pathIds: PathIds, withSessions: boolean, viewer: string | undefined): string | undefined {
  const carried: Carried = { todos: new Set(pathIds.todo ? [pathIds.todo] : []), sessions: new Set(pathIds.session ? [pathIds.session] : []) };
  collect(data, carried, "");
  const route = data as { [ROUTE_BOARDS]?: string[]; [ROUTE_SESSIONS]?: Array<{ id?: string }> };
  const boards = [...seriesBoardsIn(initDb(), data), ...projectBoardsIn(initDb(), data), ...route[ROUTE_BOARDS] ?? []];
  const fileChats = pathIds.fileChats.map((id) => getSession(id) ?? { id }); // a deleted chat keeps its marks, and its files
  const sessions = [...(withSessions ? sessionsNamed(carried.sessions) : []), ...route[ROUTE_SESSIONS] ?? [], ...fileChats];
  return privateNotice(initDb(), { todos: carried.todos, eventsOf: calendarsNamedIn(initDb(), data), boards, sessions }, viewer);
}

interface PathIds {
  todo?: string;
  session?: string;
  /** The chats a stored file is read from, where all of them are closed: a file's answer names none (file-access.ts). */
  fileChats: string[];
}

/** The Todo or session the path itself is about: a page of its messages names neither. */
function idsInPath(route: ParsedRoute): PathIds {
  const head = route.pathname.split("/").slice(0, 4).join("/");
  const todo = matchRoute("/api/work-items/:id", head)?.id;
  return { todo: todo && isTodoId(todo) ? todo : undefined, session: matchRoute("/api/sessions/:id", head)?.id, fileChats: chatsBehindFile(route) };
}

/** `viewer` is the session the tool call is made from, which is told what it carries as that session is (a person's own employee: its person's board is its to speak of). */
export function armPrivateNotice(res: ServerResponse, route: ParsedRoute, viewer?: string): void {
  const withSessions = SESSION_ROUTES.some((prefix) => route.pathname.startsWith(prefix));
  const pathIds = idsInPath(route);
  if (!withSessions && pathIds.fileChats.length === 0 && !TODO_ROUTES.some((prefix) => route.pathname.startsWith(prefix))) return;
  (res as ResWithEncoding).__annotate = (data) => {
    const notice = data && typeof data === "object" ? noticeFor(data, pathIds, withSessions, viewer) : undefined;
    if (!notice) return data;
    if (!Array.isArray(data)) {
      const opened = { [PRIVATE_NOTICE_KEY]: notice, ...(data as object) };
      // A route's own notice (`routeNotice`) is written again with everything else the reply carries. Any other stands.
      return ROUTE_BOARDS in (data as object) ? { ...opened, [PRIVATE_NOTICE_KEY]: notice } : opened;
    }
    res.setHeader(PRIVATE_NOTICE_HEADER, encodeURIComponent(notice));
    return data;
  };
}
