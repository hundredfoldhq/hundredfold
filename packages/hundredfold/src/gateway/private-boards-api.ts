import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { requestPerson } from "../accounts/request-account.js";
import { refuseNoAccount } from "./no-account-refusal.js";
import { initDb } from "../shared/db.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { readJsonBody } from "./http-helpers.js";
import { handlePersonalEmployeesApi, isPersonalEmployeesRoute } from "./personal-employees-api.js";
import { createBoard, listEmployeesOn, operatorActor, personalBoard, setEmployeeOn, type BoardHost } from "./private-boards.js";
import { badRequest, json, matchRoute, type ParsedRoute } from "./route-helpers.js";
import type { BoardActor, BoardAnswer } from "../calendar/privacy/boards.js";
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
 *   GET, POST /api/personal-employees, PATCH, DELETE …/:name   their own employees (personal-employees-api.ts)
 */

type Answer = (result: BoardAnswer) => true;

/** `POST /api/boards {name}`. */
async function createFromRequest(req: HttpRequest, res: ServerResponse, make: (name: unknown) => BoardAnswer, answer: Answer): Promise<boolean> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return true;
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) return badRequest(res, "body must be a JSON object"), true;
  return answer(make((parsed.body as { name?: unknown }).name));
}

/** The employees granted on a private board; `false` when the path is none of those routes. */
function handleGrantRoutes({ method, pathname }: ParsedRoute, host: BoardHost, actor: () => BoardActor, answer: Answer): boolean {
  const list = method === "GET" ? matchRoute("/api/boards/:department/employees", pathname) : null;
  if (list) return answer(listEmployeesOn(actor(), list.department!));
  const one = method === "PUT" || method === "DELETE" ? matchRoute("/api/boards/:department/employees/:employee", pathname) : null;
  if (one) return answer(setEmployeeOn(host, actor(), one.department!, one.employee!, method === "PUT"));
  return false;
}

export async function handlePrivateBoardsApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext): Promise<boolean> {
  const { method, pathname } = route;
  // A person's own employees are a route of their own, not a board's: they are answered by the same handler as before, behind the same refusal.
  const own = isPersonalEmployeesRoute(route);
  if (!pathname.startsWith("/api/boards") && !own) return false;
  const host: BoardHost = { getConfig: () => context.getConfig(), emit: context.emit };
  const person = requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken);
  const actor = () => operatorActor(person);
  const answer: Answer = (result) => (json(res, result.body, result.status), true);
  // A board of one's own is a person's: from a browser with no account it would be recorded as the operator's.
  if (refuseNoAccount(res, initDb(), person)) return true;

  if (method === "GET" && pathname === "/api/boards/personal") return answer(personalBoard(host, actor()));
  if (own && await handlePersonalEmployeesApi(req, res, route, context)) return true;
  if (method === "POST" && pathname === "/api/boards") return createFromRequest(req, res, (name) => createBoard(host, actor(), name), answer);
  return handleGrantRoutes(route, host, actor, answer);
}
