import type { ServerResponse } from "node:http";
import { PRIVATE_NOTICE_KEY, privateNotice } from "../calendar/privacy/notice.js";
import { initDb } from "../shared/db.js";
import { isTodoId } from "../work-items/id.js";
import { matchRoute, type ParsedRoute, type ResWithEncoding } from "./route-helpers.js";

/**
 * The private-board notice on the gateway's answers (FR-077). One call in `handleApiRequest` for a tool call: any
 * successful answer about Todos that carries private content starts with the notice, so every tool that reads it says
 * so. It names the Todos the answer carries; the detector says whether any of them is private.
 */

const TODO_ROUTES = ["/api/work-items", "/api/search/", "/api/delegations", "/api/calendar", "/api/todo-captures"];

function collectTodoIds(value: unknown, ids: Set<string>): void {
  if (typeof value === "string") {
    if (isTodoId(value)) ids.add(value);
    return;
  }
  if (value && typeof value === "object") for (const entry of Object.values(value)) collectTodoIds(entry, ids);
}

function withNotice(data: unknown, pathId: string | undefined): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const ids = new Set<string>(pathId && isTodoId(pathId) ? [pathId] : []);
  collectTodoIds(data, ids);
  const notice = privateNotice(initDb(), { todos: ids });
  return notice ? { [PRIVATE_NOTICE_KEY]: notice, ...data } : data;
}

export function armPrivateNotice(res: ServerResponse, route: ParsedRoute): void {
  if (!TODO_ROUTES.some((prefix) => route.pathname.startsWith(prefix))) return;
  const pathId = matchRoute("/api/work-items/:id", route.pathname.split("/").slice(0, 4).join("/"))?.id;
  (res as ResWithEncoding).__annotate = (data) => withNotice(data, pathId);
}
