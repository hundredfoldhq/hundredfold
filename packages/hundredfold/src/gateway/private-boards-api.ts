import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { requestPerson } from "../accounts/request-account.js";
import { refuseNoAccount } from "./no-account-refusal.js";
import { initDb } from "../shared/db.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { readJsonBody } from "./http-helpers.js";
import { handlePersonalEmployeesApi, isPersonalEmployeesRoute } from "./personal-employees-api.js";
import { createBoard, listEmployeesOn, operatorActor, personalBoard, setEmployeeOn, type BoardHost } from "./private-boards.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import type { BoardActor, BoardAnswer } from "../calendar/privacy/boards.js";
import { Visibility } from "../calendar/privacy/readable.js";
import type { ApiContext } from "./api.js";
import { isKnownDepartmentSlug } from "./departments-api.js";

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

interface Asker {
  host: BoardHost;
  actor: () => BoardActor;
}

/** `POST /api/boards {name}`. */
async function createFromRequest(req: HttpRequest, res: ServerResponse, make: (name: unknown) => BoardAnswer, answer: Answer): Promise<boolean> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return true;
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) return badRequest(res, "body must be a JSON object"), true;
  return answer(make((parsed.body as { name?: unknown }).name));
}

/** A private board the asker is not on, and a board that does not exist: the two answer alike. */
const unknownTo = ({ host, actor }: Asker, department: string): boolean =>
  !isKnownDepartmentSlug(department, host) || !new Visibility(initDb(), { kind: "person", slots: actor().slots }).canReadBoard(department);

/** The employees granted on a private board; `false` when the path is none of those routes. */
function handleGrantRoutes(res: ServerResponse, { method, pathname }: ParsedRoute, asked: Asker, answer: Answer): boolean {
  const { host, actor } = asked;
  const list = method === "GET" ? matchRoute("/api/boards/:department/employees", pathname) : null;
  if (list && unknownTo(asked, list.department!)) return notFound(res), true;
  if (list) return answer(listEmployeesOn(actor(), list.department!));
  const one = method === "PUT" || method === "DELETE" ? matchRoute("/api/boards/:department/employees/:employee", pathname) : null;
  if (one && unknownTo(asked, one.department!)) return notFound(res), true;
  if (one) return answer(setEmployeeOn(host, actor(), one.department!, one.employee!, method === "PUT"));
  return false;
}

/** Where the request is from a person, and not from a browser with no account, which a board of one's own would record as the operator's. */
function asker(req: HttpRequest, res: ServerResponse, context: ApiContext): Asker | null {
  const person = requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken);
  if (refuseNoAccount(res, initDb(), person)) return null;
  return { host: { getConfig: () => context.getConfig(), emit: context.emit }, actor: () => operatorActor(person) };
}

export async function handlePrivateBoardsApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext): Promise<boolean> {
  const { method, pathname } = route;
  // A person's own employees are a route of their own, not a board's: answered by their own handler, behind the same refusal.
  const own = isPersonalEmployeesRoute(route);
  if (!own && !pathname.startsWith("/api/boards")) return false;
  const asked = asker(req, res, context);
  if (!asked) return true;
  const { host, actor } = asked;
  const answer: Answer = (result) => (json(res, result.body, result.status), true);
  if (own) return handlePersonalEmployeesApi(req, res, route, context);
  if (method === "GET" && pathname === "/api/boards/personal") return answer(personalBoard(host, actor()));
  if (method === "POST" && pathname === "/api/boards") return createFromRequest(req, res, (name) => createBoard(host, actor(), name), answer);
  return handleGrantRoutes(res, route, asked, answer);
}
