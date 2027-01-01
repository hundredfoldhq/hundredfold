import type http from "node:http";
import { calendarServices, emitTodoProjectionEvent, handleApiRequest, type ApiContext } from "./api.js";
import { memberChats } from "./member-chats.js";
import { memberStart } from "./member-start.js";
import { liveNotesOf } from "../notes/human/api.js";
import { watchSlowRequest } from "./stall-watch.js";
import { calendarRunsOf, turnCalendarJobOn } from "./calendar-runs.js";
import { authenticateGatewayRequest, authRequiredForRequest } from "./auth.js";
import { isAllowedCorsOrigin, serveStatic } from "./server.js";
import { createRemoteMcpHandler, type RemoteMcpHandler } from "./remote-mcp/http.js";
import { handleHook, HOOKS_PREFIX } from "./hooks-api.js";
import { serveAppLinks } from "./app-links.js";
import { adoptLegacyHeaders, wireHeaderDisplayAliases } from "../shared/wire-names.js";
import { CalendarRepair } from "../calendar/repair-service.js";
import { handleMemberRequest, isApiTarget } from "../accounts/member-router.js";
import { answerHeld } from "./held-router.js";
import { requestUserToken } from "../accounts/cookie.js";
import type { AccountsRuntime } from "../accounts/runtime.js";

/** What the handler needs from the running gateway. `authRequired` is a call and
 *  not a value because `config.yaml` reloads while the server is up. */
export interface GatewayRequestHandlerDependencies {
  authRequired: () => boolean;
  gatewayAuthToken: string;
  /** The instance home the operator's credentials are read from. */
  home: string;
  apiContext: ApiContext;
  /** Where the built web UI lives. */
  webDir: string;
  /** The `/mcp` connector endpoint; built from the fields above unless a test injects one. */
  remoteMcp?: RemoteMcpHandler;
  /** User accounts. Without it every request is the operator's or nobody's, as before accounts existed. */
  accounts?: AccountsRuntime;
}

/**
 * Request headers a cross-origin caller may send, and response headers it may
 * read back. `X-Hundredfold-Config-Revision` needs both directions: the Settings page
 * reads it off a GET and sends it back on the PUT, and a browser hides a header
 * that is on neither list — which would look like the conflict guard silently
 * not working rather than like a CORS policy.
 */
export const CORS_ALLOWED_REQUEST_HEADERS = [
  "Content-Type",
  "Authorization",
  ...wireHeaderDisplayAliases("bootstrap-grant"),
  ...wireHeaderDisplayAliases("config-revision"),
  // What an app's page sends with a call.
  ...wireHeaderDisplayAliases("caller-kind"),
].join(", ");
export const CORS_EXPOSED_RESPONSE_HEADERS = wireHeaderDisplayAliases("config-revision").join(", ");

export function setCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const rawOrigin = req.headers.origin;
  const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  const allowed = isAllowedCorsOrigin(origin, req.headers.host);
  if (allowed && origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", CORS_ALLOWED_REQUEST_HEADERS);
    res.setHeader("Access-Control-Expose-Headers", CORS_EXPOSED_RESPONSE_HEADERS);
  }
  return allowed;
}

/** Whether the gateway answered this request with a 401 rather than letting it
 *  reach the routes. */
function rejectedUnauthenticated(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: GatewayRequestHandlerDependencies,
): boolean {
  const pathname = (req.url || "/").split("?")[0];
  if (!deps.authRequired() || !authRequiredForRequest(req.method, pathname)) return false;
  const auth = authenticateGatewayRequest(req, deps.gatewayAuthToken, deps.home);
  if (auth.ok) return false;
  res.writeHead(401, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: auth.reason || "Unauthorized" }));
  return true;
}

/**
 * A signed-in member's request, answered here and nowhere else: `/api/*` by the member router, anything
 * else (static web files) as to anyone. False when the request is not a member's, so it goes on to the
 * operator path. A request with no member cookie cannot be a member and costs nothing.
 */
function answerMember(req: http.IncomingMessage, res: http.ServerResponse, deps: GatewayRequestHandlerDependencies): void | Promise<void> | false {
  const accounts = deps.accounts;
  if (!accounts || !requestUserToken(req.headers, deps.home)) return false;
  const principal = accounts.resolvePrincipal(req);
  if (principal.kind !== "member") return false;
  if (!isApiTarget(req.url || "/")) return serveWebUi(req, res, deps.webDir);
  return handleMemberRequest(req, res, principal, {
    accounts, getConfig: deps.apiContext.getConfig, gatewayAuthToken: deps.gatewayAuthToken, home: deps.home,
    emit: deps.apiContext.emit,
    humanNotes: () => liveNotesOf(deps.apiContext),
    calendarRepair: () => (deps.apiContext.calendarRepair ??= new CalendarRepair({ config: () => deps.apiContext.getConfig() })),
    calendarRuns: () => calendarRunsOf(deps.apiContext, (todoId) => emitTodoProjectionEvent(deps.apiContext, todoId, "metadata-updated")),
    calendarTurnedOn: () => turnCalendarJobOn(),
    calendarGoogle: calendarServices(deps.apiContext).google,
    calendarGoogleSync: calendarServices(deps.apiContext).googleSync,
    calendarNotices: calendarServices(deps.apiContext).notices,
    startTodo: memberStart(deps.apiContext),
    chats: memberChats(deps.apiContext),
  });
}

/** The auth gate; then, for a held session's request, its own router (from the gateway's own record of the session). False when neither answered. */
function afterGate(req: http.IncomingMessage, res: http.ServerResponse, deps: GatewayRequestHandlerDependencies, proceed: () => void | Promise<void>): void | Promise<void> | false {
  if (rejectedUnauthenticated(req, res, deps)) return;
  return answerHeld(req, res, deps.apiContext, proceed);
}

/**
 * What answers ahead of CORS and the gateway-token gate. `/mcp` and its metadata: no browser may reach them (FR-007)
 * and their credential is the Access assertion, never the token. Then the two files a phone reads before it hands this
 * gateway's links to an app: public, and the same to a signed-in member as to anyone. False for any other request.
 */
function answerBeforeCors(req: http.IncomingMessage, res: http.ServerResponse, remoteMcp: RemoteMcpHandler, deps: GatewayRequestHandlerDependencies): void | Promise<void> | false {
  const remote = remoteMcp.handle(req, res);
  if (remote !== false) return remote;
  return serveAppLinks(req, res, () => deps.apiContext.getConfig().gateway?.appLinks) ? undefined : false;
}

/** Static files for the web UI, and the two answers for a path it has nothing at. */
function serveWebUi(req: http.IncomingMessage, res: http.ServerResponse, webDir: string): void {
  if (serveStatic(req, res, webDir)) return;
  const url = req.url || "/";
  if (url === "/" || url === "/index.html") {
    res.writeHead(503, { "Content-Type": "text/html" });
    res.end("<html><body><h1>Web UI not built</h1><p>Run <code>pnpm build</code> from the project root to build the web UI.</p></body></html>");
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
}

/**
 * The gateway's HTTP request handler: apps' webhooks (their secret address),
 * then the remote MCP connector paths (their own auth), then the two app association files (public), then CORS, then the `OPTIONS` short-circuit, then the member branch,
 * then the auth gate, then the connector status read, then the `/api/` dispatch,
 * then static files.
 *
 * That order is itself a security property — an app's `/api/apps` route answers 404
 * versus 200 only to a caller the auth gate has already let through, so an
 * anonymous caller cannot walk the operator's installed apps off the status
 * code. It lives in an exported function rather than in a closure so a test can
 * run the order instead of describing it.
 *
 * The `/api/` dispatch promise is returned for the same reason; `http.Server`
 * ignores a handler's return value, so this is invisible in production.
 */
export function createGatewayRequestHandler(deps: GatewayRequestHandlerDependencies) {
  const remoteMcp = deps.remoteMcp ?? createRemoteMcpHandler({ getConfig: deps.apiContext.getConfig, gatewayAuthToken: deps.gatewayAuthToken });
  return (req: http.IncomingMessage, res: http.ServerResponse): void | Promise<void> => {
    watchSlowRequest(req, res);
    // Webhooks answer before anything reads or rewrites the request: a handler checks signatures over what its caller
    // sent. No login and no CORS; the secret in the address is the credential.
    if (req.url?.startsWith(HOOKS_PREFIX)) return handleHook(req, res);
    // A peer from before a codename change names its headers the old way; every reader below reads the current name.
    adoptLegacyHeaders(req.headers);
    const url = req.url || "/";
    const early = answerBeforeCors(req, res, remoteMcp, deps);
    if (early !== false) return early;
    const corsAllowed = setCorsHeaders(req, res);

    if (url.startsWith("/api/") && !corsAllowed) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Origin not allowed" }));
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // A signed-in member is default-deny: after CORS and OPTIONS, and before the 401 gate, the connector
    // status read and the `/api/` dispatch, so nothing below ever sees a member's request.
    const member = answerMember(req, res, deps);
    if (member !== false) return member;

    // The 401 gate, and then a held session's tools, answered by the router for held sessions and nothing else.
    const rest = (): void | Promise<void> => {
      if (remoteMcp.serveStatus(req, res)) return;
      if (url.startsWith("/api/")) return handleApiRequest(req, res, deps.apiContext);
      serveWebUi(req, res, deps.webDir);
    };
    const gated = afterGate(req, res, deps, rest);
    if (gated !== false) return gated;
    return rest();
  };
}
