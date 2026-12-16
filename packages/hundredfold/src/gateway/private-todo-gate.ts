import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import type { Visibility } from "../calendar/privacy/readable.js";
import { isTodoId } from "../work-items/id.js";
import { peekJsonObject } from "./department-scope/body.js";
import { json, matchRoute, type ParsedRoute } from "./route-helpers.js";
import { unknownTodoLike } from "./unknown-todo.js";

/**
 * Private boards on the routes about one Todo (FR-073). One call in `handleApiRequest`, ahead of the department-scope
 * gate and every handler: a caller who is not on a Todo's private board is answered as for a Todo that does not exist,
 * read or write, on every `/api/work-items/:id/*` route and wherever a request body names such a Todo. Lists, searches and feeds are
 * narrowed where they are queried. While no board is private this does nothing at all.
 */

/** Routes whose own answer for an unknown Todo names it, and the one method each gives it to: any other falls to the plain 404. */
const NAMED_NOT_FOUND: ReadonlyArray<readonly [string, string]> = [
  ["POST", "/api/work-items/:id/dispatch"],
  ["DELETE", "/api/work-items/:id/dispatch-schedule"],
  ["POST", "/api/work-items/:id/sessions/:sessionId/detach"],
  ["POST", "/api/work-items/:id/sessions/:sessionId/reattach"],
  ["POST", "/api/work-items/:id/capture-landing"],
];

interface BodyRule {
  method: string;
  route: string;
  /** The body field naming a second Todo. */
  field: string;
  /** What the route answers when that Todo does not exist. */
  unknown: (id: string) => { status: number; error: string };
}

const unknownParent = (status: number) => (id: string) => ({ status, error: `parent Todo ${id} not found` });
const unknownEnd = () => ({ status: 404, error: "Not found" });

const BODY_RULES: readonly BodyRule[] = [
  { method: "POST", route: "/api/work-items", field: "parentId", unknown: unknownParent(400) },
  { method: "PUT", route: "/api/work-items/:id/parent", field: "parentId", unknown: unknownParent(404) },
  { method: "POST", route: "/api/work-items/:id/relations", field: "dstId", unknown: unknownEnd },
  { method: "DELETE", route: "/api/work-items/:id/relations", field: "dstId", unknown: unknownEnd },
  { method: "POST", route: "/api/delegations", field: "workItemId", unknown: (id) => ({ status: 404, error: `Todo ${id} not found` }) },
];

/** The Todo a path is about, decoded exactly as `matchRoute` decodes it for the route. */
function todoInPath(pathname: string): string | undefined {
  const id = matchRoute("/api/work-items/:id", pathname.split("/").slice(0, 4).join("/"))?.id;
  return id !== undefined && isTodoId(id) ? id : undefined;
}

/**
 * True once answered. A route whose unknown-id answer names the id is answered here; any other is left to run on an id
 * no Todo has, so it answers exactly as for one that does not exist, whatever it checks first.
 */
function refuseHiddenPath(res: ServerResponse, route: ParsedRoute, visibility: Visibility): boolean {
  const id = todoInPath(route.pathname);
  if (!id || visibility.canReadTodo(id)) return false;
  if (NAMED_NOT_FOUND.some(([method, named]) => method === route.method && matchRoute(named, route.pathname) !== null)) {
    json(res, { error: `Todo ${id} not found` }, 404);
    return true;
  }
  const parts = route.url.pathname.split("/");
  parts[3] = unknownTodoLike(id);
  route.url.pathname = parts.join("/");
  return false;
}

/** True once answered: the body named a Todo the caller may not read, or was too large to look at. */
async function refuseHiddenBody(req: HttpRequest, res: ServerResponse, route: ParsedRoute, visibility: Visibility): Promise<boolean> {
  const rule = BODY_RULES.find((candidate) => candidate.method === route.method && matchRoute(candidate.route, route.pathname) !== null);
  if (!rule) return false;
  const body = await peekJsonObject(req, res);
  if (body === null) return true;
  const value = body?.[rule.field];
  const id = typeof value === "string" ? value.trim() : "";
  if (!isTodoId(id) || visibility.canReadTodo(id)) return false;
  const answer = rule.unknown(id);
  json(res, { error: answer.error }, answer.status);
  return true;
}

export async function handlePrivateTodos(req: HttpRequest, res: ServerResponse, route: ParsedRoute, visibility: () => Visibility): Promise<boolean> {
  if (!route.pathname.startsWith("/api/work-items") && route.pathname !== "/api/delegations") return false;
  const seen = visibility();
  if (!seen.active) return false;
  return refuseHiddenPath(res, route, seen) || refuseHiddenBody(req, res, route, seen);
}
