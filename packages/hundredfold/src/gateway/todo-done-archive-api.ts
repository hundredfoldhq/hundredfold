import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { applyTodoArchive, planDoneTodoArchive, type TodoArchiveEnv } from "../sessions/todo-archive.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json } from "./route-helpers.js";

export const ARCHIVE_DONE_SESSIONS_PATH = "/api/work-items/archive-done-sessions";

/** The request's `{ department?, dryRun? }`, or the message that says what is wrong with it. */
function readArchiveRequest(body: unknown): { department: string | undefined; dryRun: boolean } | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "request body must be a JSON object";
  const { department, dryRun } = body as { department?: unknown; dryRun?: unknown };
  if (department !== undefined && (typeof department !== "string" || !department.trim())) return "department must be a non-empty string when given";
  if (dryRun !== undefined && typeof dryRun !== "boolean") return "dryRun must be a boolean when given";
  return { department: department === undefined ? undefined : (department as string).trim(), dryRun: dryRun === true };
}

/**
 * `POST /api/work-items/archive-done-sessions { department?, dryRun? }` → `{ todos, sessions, deferred }`.
 *
 * The bulk form of the archive a Todo's `done` triggers: it covers the top-level done Todos of one
 * board (every board when `department` is absent), for the work finished before that trigger existed.
 * `todos` is the done Todos considered, `sessions` those archived (or that would be, with `dryRun`),
 * and `deferred` the busy ones queued to be archived once they settle. One read of the session table
 * serves the whole request, however many Todos it covers.
 *
 * Operator only: the route is in the control-plane table (`control-plane-routes.ts`), so a
 * capability-bound session is refused before it gets here, and it is in neither the department-scope
 * table nor the remote MCP profile, so both default-deny it.
 */
export async function handleTodoDoneArchiveApi(
  req: HttpRequest,
  res: ServerResponse,
  route: { method: string; pathname: string },
  env: () => TodoArchiveEnv,
): Promise<boolean> {
  if (route.method !== "POST" || route.pathname !== ARCHIVE_DONE_SESSIONS_PATH) return false;
  // No empty body: a write across every board takes an explicit `{}`, and `null` is refused like any non-object.
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return true;
  const request = readArchiveRequest(parsed.body);
  if (typeof request === "string") {
    badRequest(res, request);
    return true;
  }
  const archiveEnv = env();
  const plan = planDoneTodoArchive(archiveEnv, request.department);
  const done = request.dryRun
    ? { archived: plan.totals.archive, deferred: plan.totals.deferred.map((entry) => entry.sessionId) }
    : applyTodoArchive(plan, archiveEnv);
  json(res, { todos: plan.todos, sessions: done.archived.length, deferred: done.deferred.length });
  return true;
}
