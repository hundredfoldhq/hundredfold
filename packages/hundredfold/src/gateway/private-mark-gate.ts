import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { MarkedSession } from "../calendar/privacy/mark-readers.js";
import { boardsOfSession, carriesOnlyItsOwnBoard, CONNECTOR_WRITE_GATE_MS, writesReopenAt } from "../calendar/privacy/marks.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { insertMessage } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { peekJsonObject } from "./department-scope/body.js";
import { resolveScopedCaller } from "./department-scope/caller.js";
import { matchScopedRoute, REFUSED_ROUTES, routePattern, type ScopedRouteKind } from "./department-scope/rules.js";
import { WRITES_BY_KIND, WRITES_BY_REFUSED_ROUTE, type MarkedWrite, type WriteRule } from "./private-mark-rules.js";
import { json, matchRoute, type ParsedRoute } from "./route-helpers.js";
import type { CallerIdentity } from "./session-comm-guards.js";

/**
 * FR-078: the writes a session carrying private content may not make (private-mark-rules.ts). One call in
 * `handleApiRequest`, beside the department-scope gate, for identified session callers. Each refusal is logged and
 * left as a notice in the refused session. While the caller carries nothing private this does nothing, which includes
 * a connector anchor whose window has passed (C34, calendar/privacy/marks.ts).
 */

export interface MarkGateDeps {
  employees(): Iterable<string>;
  mintBoard: MarkedWrite["mintBoard"];
  defaultBoard: MarkedWrite["defaultBoard"];
  visibility(): Visibility;
}

function ruleFor(method: string, pathname: string): WriteRule {
  const scoped = matchScopedRoute(method, pathname);
  if (scoped) return WRITES_BY_KIND[scoped.kind];
  const refused = Object.keys(REFUSED_ROUTES).find((route) => routePattern(route).test(pathname));
  return (refused && WRITES_BY_REFUSED_ROUTE[refused]) || (() => "make that write");
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The writes a person's own employee makes in its own words, which the mark of its person's own board does not hold back
 * (call C84): what it says in a message, a delegation, a new Todo, a comment or an edit. Nothing a standing place is: a
 * shared note, a skill, a label, a sprint, a connector, a hook, a cron job or configuration is read by everyone from then
 * on and nobody sees it happen, so those, and every route the department-scope table refuses, stay held to all its marks.
 */
const IN_ITS_OWN_WORDS: ReadonlySet<ScopedRouteKind> = new Set<ScopedRouteKind>([
  "todo", "todo-relation", "todo-reparent", "todo-assign", "todo-dispatch", "dispatch-config", "todo-attach", "todo-create",
  "delegation", "decision-ask", "spawn", "session-message", "own-session", "own-scheduled-message",
]);

const pathId = (pathname: string): string | undefined => {
  const head = pathname.split("/").slice(0, 4).join("/");
  return matchRoute("/api/work-items/:id", head)?.id ?? matchRoute("/api/sessions/:id", head)?.id;
};

function refusal(res: ServerResponse, marked: MarkedSession, route: ParsedRoute, what: string, seen: Visibility): void {
  // A board is named only to a caller who may read it: a mark can arrive with a message from a member.
  const readable = marked.marks.filter((board) => seen.canReadBoard(board));
  const from = readable.length > 0 ? ` (${readable.join(", ")})` : "";
  const opens = writesReopenAt(initDb(), marked.sessionId);
  const until = opens
    ? ` Writing opens again at ${opens}, ${CONNECTOR_WRITE_GATE_MS / 60_000} minutes after the last read of that content.`
    : "";
  const error = `This session has received content from a private board${from}, so it may not ${what}.${until}`;
  logger.warn(`[private-boards] refused ${route.method} ${route.pathname} from session ${marked.sessionId}: it may not ${what}`);
  insertMessage(marked.sessionId, "notification", `Refused: ${route.method} ${route.pathname}. ${error}`);
  json(res, { error, code: "private_mark" }, 403);
}

/** True once answered: the write was refused, or its body was too large to look at. */
export async function handleMarkedWrite(
  req: HttpRequest, res: ServerResponse, route: ParsedRoute, caller: CallerIdentity, deps: MarkGateDeps,
): Promise<boolean> {
  if (caller.kind !== "session" || SAFE_METHODS.has(route.method)) return false;
  const db = initDb();
  const marks = boardsOfSession(db, caller.callerId);
  if (marks.length === 0) return false;
  // Its own personal board's mark, alone, holds back none of what it says in its own words; moving a Todo off the board is
  // refused where a move is judged (`todo-board-move.ts`), and every other write is held as before.
  const own = matchScopedRoute(route.method, route.pathname);
  if (own && IN_ITS_OWN_WORDS.has(own.kind) && carriesOnlyItsOwnBoard(db, caller.callerId)) return false;
  const marked = new MarkedSession(db, caller.callerId, marks, () => deps.employees());
  let tooLarge = false;
  const what = await ruleFor(route.method, route.pathname)({
    db, marked, method: route.method, pathname: route.pathname, query: route.url.searchParams, id: pathId(route.pathname),
    scopeBoard: resolveScopedCaller(caller)?.department,
    seen: deps.visibility,
    body: async () => {
      const body = await peekJsonObject(req, res);
      tooLarge ||= body === null;
      return body ?? {};
    },
    mintBoard: deps.mintBoard,
    defaultBoard: deps.defaultBoard,
  });
  if (tooLarge) return true;
  if (what === undefined) return false;
  refusal(res, marked, route, what, deps.visibility());
  return true;
}
