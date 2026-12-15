import { Visibility, type Reader } from "../calendar/privacy/readable.js";
import { canReadSession } from "../calendar/privacy/session-access.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { matchRoute, type ParsedRoute } from "./route-helpers.js";

/**
 * Private boards on the routes about one session (FR-078). One call in `handleApiRequest`, beside the Todo gate: a
 * caller who may not read a session is answered as for a session that does not exist, on every route that would hand
 * back anything it holds. Stopping or deleting one hands nothing back and is left to the route. Lists and searches
 * are narrowed where they are queried.
 */

/** The writes whose answer is the session itself, its messages or a copy of them. */
const ECHOING_WRITES = ["/api/sessions/:id/duplicate", "/api/sessions/:id/archive", "/api/sessions/:id/unarchive"];

function answersWithContent({ method, pathname }: ParsedRoute): boolean {
  if (method === "GET" || method === "PUT" || method === "PATCH") return true;
  return method === "POST" && ECHOING_WRITES.some((route) => matchRoute(route, pathname) !== null);
}

/** No session has this id, so the route answers exactly as for one that does not exist. */
const NO_SESSION = "00000000-0000-4000-8000-000000000000";

export function hidePrivateSession(route: ParsedRoute, visibility: () => Visibility): void {
  if (!route.pathname.startsWith("/api/sessions/") || !answersWithContent(route)) return;
  const id = matchRoute("/api/sessions/:id", route.pathname.split("/").slice(0, 4).join("/"))?.id;
  const session = id ? getSession(id) : undefined;
  if (!session || canReadSession(visibility(), session)) return;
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
  return !!session && !canReadSession(new Visibility(initDb(), reader), session);
}
