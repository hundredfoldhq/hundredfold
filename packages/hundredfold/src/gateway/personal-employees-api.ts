import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { requestPerson } from "../accounts/request-account.js";
import { declaredModelOf } from "../calendar/own-employee.js";
import { releaseEmployee, runModelOf } from "../calendar/planner.js";
import { boardEmployees, personOf, revokeEmployeeOn, type BoardActor } from "../calendar/privacy/boards.js";
import { acceptPersonalEmployeeChange, changedOutside, employeeStanding, personalEmployeesOf, personalSlots } from "../calendar/privacy/personal-employees.js";
import { initDb } from "../shared/db.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import type { Employee, HundredfoldConfig } from "../shared/types.js";
import { readJsonBody } from "./http-helpers.js";
import { operatorActor, personalBoard, type BoardHost } from "./private-boards.js";
import { updateEmployeeYaml, type EmployeeUpdate } from "./org-yaml-files.js";
import { checkedNewEmployee, makeOwnEmployee, OPERATOR_ACCOUNT_UNSET, operatorIsShared, unmakeOwnEmployee, type NewFields } from "./personal-employee-make.js";
import { orgRegistry, refreshOrg } from "./org-registry.js";
import { validateEmployeeUpdate } from "./org.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import type { ApiContext } from "./api.js";

/**
 * A person's own employees (spec 013, personal-department.md section 3; calls C81 and C88). The route that makes one, changes
 * one and takes one away: the only writer of a personal employee's file and of its row, so that nothing else can make one.
 *
 *   GET    /api/boards/personal/employees          the person's employees, and `lent`: those lent to their personal board before it had employees of its own
 *   POST   /api/boards/personal/employees          {displayName, persona, engine?, model?}: a new one, under a name no session has used
 *   PATCH  /api/boards/personal/employees/:name    the same fields; 404 for one that is not theirs
 *   DELETE /api/boards/personal/employees/:name    404 for one that is not theirs; a calendar file that named it names none, and the reply says so. A name lent to their
 *                                                  personal board is taken off it (`lent: true`)
 *
 * Only the person, and only where `@operator` is one account: where several owners share it, whose employee it would be is not
 * settled (`409 operator_account_unset`). The person's own board is the first one made, so its slug is `personal`, and these paths are then
 * the same as the board's own employee-grant routes (private-boards-api.ts): this one answers first, so what was lent to that board is
 * listed and taken off here. A board member is refused: theirs come later, with limits this does not build. It is
 * the operator's surface (control-plane-routes.ts), so neither an agent session nor a member reaches it.
 */

const DISPLAY_NAME_MAX = 80;
const PERSONA_MAX = 20_000;
const FIELDS = ["displayName", "persona", "engine", "model"] as const;

/** The employee as the person's board shows it: with `changedOutside` where its file is not what they last saved. */
function view(db: ReturnType<typeof initDb>, config: HundredfoldConfig, employee: Employee, createdAt: string | undefined): Record<string, unknown> {
  const outside = changedOutside(db, employee);
  const person = db.prepare("SELECT person FROM personal_employees WHERE employee = ?").pluck().get(employee.name) as string | undefined;
  const runsOn = person === undefined ? undefined : runModelOf(db, config, person, employee.name);
  return {
    name: employee.name,
    displayName: employee.displayName,
    department: employee.department,
    persona: employee.persona ?? "",
    engine: employee.engine,
    // What its file names: a Claude employee that names none is loaded with an alias, which is not a choice and not what its scheduler runs use.
    model: declaredModelOf(employee.name) ?? null,
    ...(runsOn === undefined ? {} : { runModel: runsOn }),
    ...(createdAt ? { createdAt } : {}),
    ...(outside ? { changedOutside: true, file: outside } : {}),
  };
}

const rowCreatedAt = (db: ReturnType<typeof initDb>, name: string): string | undefined =>
  db.prepare("SELECT created_at FROM personal_employees WHERE employee = ?").pluck().get(name) as string | undefined;

async function readFields(req: HttpRequest, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return undefined;
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) return badRequest(res, "body must be a JSON object"), undefined;
  const body = parsed.body as Record<string, unknown>;
  const unknown = Object.keys(body).filter((key) => !(FIELDS as readonly string[]).includes(key));
  if (unknown.length > 0) return badRequest(res, `unknown field(s): ${unknown.join(", ")}`), undefined;
  return body;
}

/** What a new employee must have, or undefined: a name and a persona, in words. */
function missingText(body: Record<string, unknown>): string | undefined {
  for (const key of ["displayName", "persona"] as const) {
    if (typeof body[key] !== "string" || !(body[key] as string).trim()) return `${key} must be a non-empty string`;
  }
  return undefined;
}

function textTooLong(body: Record<string, unknown>): string | undefined {
  if (typeof body.displayName === "string" && body.displayName.trim().length > DISPLAY_NAME_MAX) return `displayName is at most ${DISPLAY_NAME_MAX} characters`;
  if (typeof body.persona === "string" && body.persona.length > PERSONA_MAX) return `persona is at most ${PERSONA_MAX} characters`;
  return undefined;
}

interface Ask {
  req: HttpRequest;
  res: ServerResponse;
  context: ApiContext;
  host: BoardHost;
  actor: BoardActor;
  person: string;
}

/** Every name the person is, read now: their own, and for the account that stands for the operator `@operator` too, whichever of the two an employee was made under. */
const namesOf = (ask: Ask): string[] => [...new Set([ask.person, ...personalSlots(initDb(), ask.person)])];

/** The employee of this person's called `name`, or undefined: a file in the department that no row backs is nobody's. */
function theirs(ask: Ask, name: string): Employee | undefined {
  const employee = orgRegistry(ask.context.getConfig()).get(name);
  const standing = employeeStanding(initDb(), name);
  return employee && standing.kind === "personal" && namesOf(ask).includes(standing.person) ? employee : undefined;
}

function list(ask: Ask): true {
  const db = initDb();
  const roster = orgRegistry(ask.context.getConfig());
  const names = [...new Set(namesOf(ask).flatMap((person) => personalEmployeesOf(db, person)))];
  const employees = names.flatMap((name) => roster.get(name) ?? []);
  const lent = boardEmployees(db, personalBoard(ask.host, ask.actor).body.department as string);
  json(ask.res, { employees: employees.map((employee) => view(db, ask.context.getConfig(), employee, rowCreatedAt(db, employee.name))), lent });
  return true;
}

/** What a new employee is made of, from the body, or undefined once a 400 has been written. */
async function newFields(ask: Ask, department: string): Promise<NewFields | undefined> {
  const body = await readFields(ask.req, ask.res);
  if (!body) return undefined;
  const refusal = textTooLong(body) ?? missingText(body);
  const fields = refusal ? refusal : checkedNewEmployee(ask.context.getConfig(), department, body);
  if (typeof fields === "string") return badRequest(ask.res, fields), undefined;
  return fields;
}

async function make(ask: Ask): Promise<true> {
  const department = personalBoard(ask.host, ask.actor).body.department as string;
  const fields = await newFields(ask, department);
  if (!fields) return true;
  const made = makeOwnEmployee(ask.host, ask.person, department, fields);
  if (!made.ok) return json(ask.res, { error: made.error }, 500), true;
  json(ask.res, view(initDb(), ask.context.getConfig(), made.employee, rowCreatedAt(initDb(), made.name)), 201);
  return true;
}

/** The changes asked for an employee of theirs, or undefined once a 400 has been written. */
async function changedFields(ask: Ask, current: Employee): Promise<EmployeeUpdate | undefined> {
  const body = await readFields(ask.req, ask.res);
  if (!body) return undefined;
  const long = textTooLong(body);
  if (long) return badRequest(ask.res, long), undefined;
  const checked = validateEmployeeUpdate(ask.context.getConfig(), current, body);
  if (!checked.ok || !checked.updates) return badRequest(ask.res, checked.error ?? "invalid employee"), undefined;
  const updates: EmployeeUpdate = {};
  for (const key of FIELDS) if (checked.updates[key] !== undefined) (updates as Record<string, unknown>)[key] = checked.updates[key];
  return updates;
}

async function change(ask: Ask, name: string): Promise<true> {
  const current = theirs(ask, name);
  if (!current) return notFound(ask.res), true;
  const updates = await changedFields(ask, current);
  if (!updates) return true;
  // The route that made it is the only writer of its file, and the fingerprint moves with what it saved.
  if (!updateEmployeeYaml(name, updates, { personal: true })) return json(ask.res, { error: "the employee's file could not be written" }, 500), true;
  refreshOrg(ask.context.getConfig());
  const next = orgRegistry(ask.context.getConfig()).get(name) ?? { ...current, ...updates } as Employee;
  const db = initDb();
  acceptPersonalEmployeeChange(db, next);
  ask.context.emit("company:changed", { entity: "department", action: "updated", id: current.department });
  json(ask.res, view(db, ask.context.getConfig(), next, rowCreatedAt(db, name)));
  return true;
}

function remove(ask: Ask, name: string): true {
  const current = theirs(ask, name);
  if (!current) return takeOffLent(ask, name);
  // A calendar that named it as the scheduler's employee names none from now on, in the same action: they asked for it to go.
  const calendars = releaseEmployee(initDb(), ask.person, name);
  unmakeOwnEmployee(ask.host, name, current.department);
  json(ask.res, { deleted: name, calendars });
  return true;
}

/** An employee lent to their personal board before it had employees of its own: taken off it, which is all the board lends; 404 for any other name. */
function takeOffLent(ask: Ask, name: string): true {
  const department = personalBoard(ask.host, ask.actor).body.department as string;
  if (!boardEmployees(initDb(), department).includes(name)) return notFound(ask.res), true;
  revokeEmployeeOn(initDb(), department, name);
  ask.context.emit("company:changed", { entity: "department", action: "updated", id: department });
  json(ask.res, { deleted: name, lent: true });
  return true;
}

/** Whether the path is one of these routes. */
export const isPersonalEmployeesRoute = ({ pathname }: ParsedRoute): boolean =>
  pathname === "/api/boards/personal/employees" || matchRoute("/api/boards/personal/employees/:name", pathname) !== null;

/** `false` when the request is none of these routes. */
export async function handlePersonalEmployeesApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext): Promise<boolean> {
  const { method, pathname } = route;
  const one = matchRoute("/api/boards/personal/employees/:name", pathname);
  const collection = pathname === "/api/boards/personal/employees";
  const wanted = collection ? ["GET", "POST"] : one ? ["PATCH", "DELETE"] : [];
  if (!wanted.includes(method)) return false;
  const db = initDb();
  const request = requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken);
  if (operatorIsShared(db)) {
    json(res, { error: OPERATOR_ACCOUNT_UNSET.message, code: OPERATOR_ACCOUNT_UNSET.code }, 409);
    return true;
  }
  const actor = operatorActor(request);
  const host: BoardHost = { getConfig: () => context.getConfig(), emit: context.emit };
  const ask: Ask = { req, res, context, host, actor, person: personOf(actor) };
  if (collection) return method === "GET" ? list(ask) : make(ask);
  return method === "PATCH" ? change(ask, one!.name!) : remove(ask, one!.name!);
}
