import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { requestAccountId } from "../accounts/request-account.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { readJsonBody } from "./http-helpers.js";
import { createBoard, listEmployeesOn, operatorActor, personalBoard, setEmployeeOn } from "./private-boards.js";
import { badRequest, json, matchRoute, type ParsedRoute } from "./route-helpers.js";
import type { BoardAnswer } from "../calendar/privacy/boards.js";
import type { ApiContext } from "./api.js";

/**
 * The operator's board routes. Every one is operator-only (control-plane-routes.ts): a board's privacy and who is on it
 * are never an agent's to change.
 *
 *   GET    /api/boards/personal                      their personal board, made on first call
 *   POST   /api/boards {name}                        a new private board
 *   GET    /api/boards/:department/employees         the employees granted on a private board
 *   PUT    /api/boards/:department/employees/:employee
 *   DELETE /api/boards/:department/employees/:employee
 */

export async function handlePrivateBoardsApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext): Promise<boolean> {
  const { method, pathname } = route;
  if (!pathname.startsWith("/api/boards")) return false;
  const host = { getConfig: () => context.getConfig(), emit: context.emit };
  const actor = () => operatorActor(requestAccountId(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts));
  const answer = (result: BoardAnswer): true => (json(res, result.body, result.status), true);

  if (method === "GET" && pathname === "/api/boards/personal") return answer(personalBoard(host, actor()));
  if (method === "POST" && pathname === "/api/boards") {
    const parsed = await readJsonBody(req, res);
    if (!parsed.ok) return true;
    if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) return badRequest(res, "body must be a JSON object"), true;
    return answer(createBoard(host, actor(), (parsed.body as { name?: unknown }).name));
  }
  const list = method === "GET" ? matchRoute("/api/boards/:department/employees", pathname) : null;
  if (list) return answer(listEmployeesOn(actor(), list.department!));
  const one = method === "PUT" || method === "DELETE" ? matchRoute("/api/boards/:department/employees/:employee", pathname) : null;
  if (one) return answer(setEmployeeOn(host, actor(), one.department!, one.employee!, method === "PUT"));
  return false;
}
