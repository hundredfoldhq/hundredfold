import type { ServerResponse } from "node:http";
import { getRun } from "../board-hooks/run-store.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { hiddenSessionIds, sessionReader } from "../calendar/privacy/session-access.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { isTodoId } from "../work-items/id.js";
import { READ_RULES } from "./private-read-rules.js";
import { tapSuccess } from "./response-tap.js";
import { matchRoute, type ParsedRoute } from "./route-helpers.js";

/**
 * The replies that are logs of sessions, runs and ticks across every board (FR-073): each row naming a Todo or a
 * session the caller may not read is left out. Which routes those are is read from private-read-rules.ts.
 */

const ID_KEYS = ["id", "todoId", "workItemId", "sessionId", "childSessionId", "targetSessionId", "sourceId", "session", "todo"];
const PRUNED = Object.entries(READ_RULES).filter(([route, rule]) => rule === "pruned" && !route.endsWith("*")).map(([route]) => route);
const NO_RUN = "no-such-run";

type IsHidden = (id: unknown) => boolean;

/** Whether an id names a Todo or session the caller may not read, for all the rows of one reply. */
function hiddenIds(visibility: Visibility): IsHidden {
  const reads = sessionReader(visibility);
  return (id) => {
    if (typeof id !== "string") return false;
    return isTodoId(id) ? !visibility.canReadTodo(id) : !reads(getSession(id) ?? { id });
  };
}

const namesHidden = (hidden: IsHidden, row: object): boolean =>
  ID_KEYS.some((key) => hidden((row as Record<string, unknown>)[key]));

function prune(hidden: IsHidden, value: unknown): unknown {
  if (Array.isArray(value)) return value.flatMap((item) => (isHiddenRow(hidden, item) ? [] : [prune(hidden, item)]));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) =>
    [key, isHiddenRow(hidden, child) ? null : prune(hidden, child)]));
}

const isHiddenRow = (hidden: IsHidden, value: unknown): boolean =>
  !!value && typeof value === "object" && !Array.isArray(value) && namesHidden(hidden, value);

/** One run is not a row that can be left out: a hidden one is shown to the route as an id that names none. */
function hideRun(route: ParsedRoute, visibility: Visibility): void {
  const id = matchRoute("/api/hooks/runs/:id", route.pathname)?.id;
  const run = id ? getRun(id) : undefined;
  if (run && namesHidden(hiddenIds(visibility), { todoId: run.todoId, sessionId: run.sessionId })) {
    route.url.pathname = `/api/hooks/runs/${NO_RUN}`;
  }
}

/** Whether the path is one of the logs that span boards. */
export const isPrunedRoute = (pathname: string): boolean => PRUNED.some((pattern) => matchRoute(pattern, pathname) !== null);

export function filterPrivateReplies(res: ServerResponse, route: ParsedRoute, visibility: () => Visibility): void {
  if (route.method !== "GET" || !isPrunedRoute(route.pathname)) return;
  const seen = visibility();
  if (!seen.anyMarked && hiddenSessionIds(initDb(), seen).length === 0) return;
  hideRun(route, seen);
  tapSuccess(res, (body, isJson) => (body !== undefined && isJson ? JSON.stringify(prune(hiddenIds(seen), JSON.parse(String(body)))) : body));
}
