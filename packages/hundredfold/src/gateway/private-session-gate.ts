import { isHeldSession } from "../sessions/held/held-sessions.js";
import { Visibility, type Reader } from "../calendar/privacy/readable.js";
import { isMemberRun } from "../calendar/privacy/run-sessions.js";
import { canReadSession, isClosedRun } from "../calendar/privacy/session-access.js";
import { sessionOpenTo } from "../calendar/privacy/session-watch.js";
import { getSession } from "../sessions/registry.js";
import { reportingParentSessionId } from "../work-items/employee-session-delegation.js";
import type { Session } from "../shared/types.js";
import { initDb } from "../shared/db.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { matchRoute, type ParsedRoute } from "./route-helpers.js";

/**
 * Private boards on the routes about one session (FR-078). One call in `handleApiRequest`, beside the Todo gate: a
 * caller who may not read a session is answered as for a session that does not exist, on every route that would hand
 * back anything it holds. Stopping or deleting one hands nothing back and is left to the route. Lists and searches
 * are narrowed where they are queried.
 *
 * A scheduler run's session closed to the caller (call C38) is unknown to them on every route, whatever its method. The
 * operator may still stop one, and the answer says nothing of what it holds.
 */

/** The writes whose answer is the session itself, its messages or a copy of them. */
const ECHOING_WRITES = ["/api/sessions/:id/duplicate", "/api/sessions/:id/archive", "/api/sessions/:id/unarchive"];

/** Sending a session something, now or later. */
const MESSAGE_WRITES = ["/api/sessions/:id/message", "/api/sessions/:id/scheduled-messages"];

function answersWithContent({ method, pathname }: ParsedRoute): boolean {
  if (method === "GET" || method === "PUT" || method === "PATCH") return true;
  return method === "POST" && ECHOING_WRITES.some((route) => matchRoute(route, pathname) !== null);
}

/** No session has this id, so the route answers exactly as for one that does not exist. */
const NO_SESSION = "00000000-0000-4000-8000-000000000000";

/**
 * Whether a session may be sent something. Its answer goes back to the sender, so one carrying private content takes
 * nothing from a session off its boards, save the one it reports to and its own children (FR-078). What people and the
 * gateway deliver is not a session asking.
 */
export function mayMessageSession(seen: Visibility, target: Session): boolean {
  if (isClosedRun(seen, target.id)) return false;
  if (seen.reader.kind !== "session" || canReadSession(seen, target)) return true;
  const asker = seen.reader.sessionId;
  return asker === reportingParentSessionId(target) || getSession(asker)?.parentSessionId === target.id;
}

const isPost = ({ method, pathname }: ParsedRoute, route: string): boolean => method === "POST" && matchRoute(route, pathname) !== null;

const isOperator = ({ reader }: Visibility): boolean => reader.kind === "person" && reader.slots.includes(OPERATOR_ASSIGNEE);

function mayUse(route: ParsedRoute, seen: Visibility, session: Session): boolean {
  if (isClosedRun(seen, session.id)) return isPost(route, "/api/sessions/:id/stop") && isOperator(seen);
  // A copy would be no run's session, and so open to everyone.
  if (isPost(route, "/api/sessions/:id/duplicate") && (isMemberRun(initDb(), session.id) || isHeldSession(session.id))) return false;
  if (MESSAGE_WRITES.some((write) => isPost(route, write))) return mayMessageSession(seen, session);
  return !answersWithContent(route) || canReadSession(seen, session);
}

export function hidePrivateSession(route: ParsedRoute, visibility: () => Visibility): void {
  if (!route.pathname.startsWith("/api/sessions/")) return;
  const id = matchRoute("/api/sessions/:id", route.pathname.split("/").slice(0, 4).join("/"))?.id;
  const session = id ? getSession(id) : undefined;
  if (!session) return;
  if (mayUse(route, visibility(), session)) return;
  const parts = route.url.pathname.split("/");
  parts[3] = NO_SESSION;
  route.url.pathname = parts.join("/");
}

/** The session a streaming socket (`/ws/pty/:id`, `/ws/voice/:id`) is about. */
function streamedSession(requestUrl: string) {
  const named = requestUrl.split("?")[0].match(/^\/ws\/(?:pty|voice)\/([^/]+)$/)?.[1];
  try {
    return named ? getSession(decodeURIComponent(named)) : undefined;
  } catch {
    return undefined; // not a well-formed id: the socket's own guards refuse it
  }
}

/** True when a socket would stream a session its reader may not read. */
export function hidesSessionSocket(requestUrl: string, reader: () => Reader): boolean {
  const session = streamedSession(requestUrl);
  return !!session && !sessionOpenTo(session.id, reader);
}
