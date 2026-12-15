import type { ServerResponse } from "node:http";
import { getRun } from "../board-hooks/run-store.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { canReadSession } from "../calendar/privacy/session-access.js";
import { getSession } from "../sessions/registry.js";
import { isTodoId } from "../work-items/id.js";
import { READ_RULES } from "./private-read-rules.js";
import { tapSuccess } from "./response-tap.js";
import { matchRoute, type ParsedRoute } from "./route-helpers.js";

/**
 * The replies that are logs of sessions, runs and ticks across every board (FR-073): each row naming a Todo or a
 * session the caller may not read is left out. Which routes those are is read from private-read-rules.ts.
 */

const ID_KEYS = ["id", "todoId", "workItemId", "sessionId", "childSessionId", "targetSessionId", "sourceId"];
const PRUNED = Object.entries(READ_RULES).filter(([route, rule]) => rule === "pruned" && !route.endsWith("*")).map(([route]) => route);
const NO_RUN = "no-such-run";

function hidden(visibility: Visibility, id: unknown): boolean {
  if (typeof id !== "string") return false;
  if (isTodoId(id)) return !visibility.canReadTodo(id);
  const session = getSession(id);
  return !!session && !canReadSession(visibility, session);
}

const namesHidden = (visibility: Visibility, row: object): boolean =>
  ID_KEYS.some((key) => hidden(visibility, (row as Record<string, unknown>)[key]));

function prune(visibility: Visibility, value: unknown): unknown {
  if (Array.isArray(value)) return value.flatMap((item) => (isHiddenRow(visibility, item) ? [] : [prune(visibility, item)]));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) =>
    [key, isHiddenRow(visibility, child) ? null : prune(visibility, child)]));
}

const isHiddenRow = (visibility: Visibility, value: unknown): boolean =>
  !!value && typeof value === "object" && !Array.isArray(value) && namesHidden(visibility, value);

/** One run is not a row that can be left out: a hidden one is shown to the route as an id that names none. */
function hideRun(route: ParsedRoute, visibility: Visibility): void {
  const id = matchRoute("/api/hooks/runs/:id", route.pathname)?.id;
  const run = id ? getRun(id) : undefined;
  if (run && namesHidden(visibility, { todoId: run.todoId, sessionId: run.sessionId })) {
    route.url.pathname = `/api/hooks/runs/${NO_RUN}`;
  }
}

/** Whether the path is one of the logs that span boards. */
export const isPrunedRoute = (pathname: string): boolean => PRUNED.some((pattern) => matchRoute(pattern, pathname) !== null);

export function filterPrivateReplies(res: ServerResponse, route: ParsedRoute, visibility: () => Visibility): void {
  if (route.method !== "GET" || !isPrunedRoute(route.pathname)) return;
  const seen = visibility();
  if (!seen.active) return;
  hideRun(route, seen);
  tapSuccess(res, (body, isJson) => (body !== undefined && isJson ? JSON.stringify(prune(seen, JSON.parse(String(body)))) : body));
}
