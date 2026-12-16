import fs from "node:fs";
import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import path from "node:path";
import yaml from "js-yaml";
import { requestPerson } from "../accounts/request-account.js";
import { personOf, type BoardActor } from "../calendar/privacy/boards.js";
import {
  acceptPersonalEmployeeChange, changedOutside, employeeStanding, fingerprintOf, freshPersonalEmployeeName, personalEmployeesOf,
  recordPersonalEmployee, removePersonalEmployee,
} from "../calendar/privacy/personal-employees.js";
import { operatorMode } from "../calendar/operator-mode.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { HUNDREDFOLD_HOME, resolveHundredfoldHome } from "../shared/paths.js";
import type { Employee } from "../shared/types.js";
import { readJsonBody } from "./http-helpers.js";
import { operatorActor, personalBoard, type BoardHost } from "./private-boards.js";
import { employeeYamlPaths, updateEmployeeYaml, type EmployeeUpdate } from "./org-yaml-files.js";
import { orgRegistry, refreshOrg } from "./org-registry.js";
import { validateEmployeeUpdate } from "./org.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import type { ApiContext } from "./api.js";

/**
 * A person's own employees (spec 013, personal-department.md section 3; calls C81 and C88). The route that makes one, changes
 * one and takes one away: the only writer of a personal employee's file and of its row, so that nothing else can make one.
 *
 *   GET    /api/boards/personal/employees          the person's employees
 *   POST   /api/boards/personal/employees          {displayName, persona, engine?, model?}: a new one, under a name no session has used
 *   PATCH  /api/boards/personal/employees/:name    the same fields; 404 for one that is not theirs
 *   DELETE /api/boards/personal/employees/:name    404 for one that is not theirs
 *
 * Only the person, and only where `@operator` is one account: where several owners share it, whose employee it would be is not
 * settled (`409 operator_account_unset`). A board member is refused: theirs come later, with limits this does not build. It is
 * the operator's surface (control-plane-routes.ts), so neither an agent session nor a member reaches it.
 */

const DISPLAY_NAME_MAX = 80;
const PERSONA_MAX = 20_000;
const FIELDS = ["displayName", "persona", "engine", "model"] as const;

/** The employee as the person's board shows it: with `changedOutside` where its file is not what they last saved. */
function view(db: ReturnType<typeof initDb>, employee: Employee, createdAt: string | undefined): Record<string, unknown> {
  const outside = changedOutside(db, employee);
  return {
    name: employee.name,
    displayName: employee.displayName,
    department: employee.department,
    persona: employee.persona ?? "",
    engine: employee.engine,
    model: employee.model ?? null,
    ...(createdAt ? { createdAt } : {}),
    ...(outside ? { changedOutside: true, file: outside } : {}),
  };
}

const rowCreatedAt = (db: ReturnType<typeof initDb>, name: string): string | undefined =>
  db.prepare("SELECT created_at FROM personal_employees WHERE employee = ?").pluck().get(name) as string | undefined;

/** The slug a display name makes for a file: lower case, letters and digits, at most 40 characters. */
function slugOf(displayName: string): string {
  return displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "assistant";
}

/** Whether several owner accounts still share `@operator`: whose employee a new one would be is not settled. */
function operatorIsShared(db: ReturnType<typeof initDb>): boolean {
  if (operatorMode(db).closed) return false;
  const owners = db.prepare("SELECT COUNT(*) FROM users WHERE status = 'active' AND instance_role = 'owner'").pluck().get() as number;
  return owners > 1;
}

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

const rosterNames = (context: ApiContext): Set<string> => new Set([...orgRegistry(context.getConfig()).keys()].map((name) => name.toLowerCase()));

/** The employee of this person's called `name`, or undefined: a file in the department that no row backs is nobody's. */
function theirs(ask: Ask, name: string): Employee | undefined {
  const employee = orgRegistry(ask.context.getConfig()).get(name);
  const standing = employeeStanding(initDb(), name);
  return employee && standing.kind === "personal" && standing.person === ask.person ? employee : undefined;
}

function list(ask: Ask): true {
  const db = initDb();
  const roster = orgRegistry(ask.context.getConfig());
  const employees = personalEmployeesOf(db, ask.person).flatMap((name) => roster.get(name) ?? []);
  json(ask.res, { employees: employees.map((employee) => view(db, employee, rowCreatedAt(db, employee.name))) });
  return true;
}

type NewFields = { displayName: string; persona: string; engine: string; model?: string };

/** What a new employee is made of once the body is checked against the engines, or why it is not good. */
function checkedNew(ask: Ask, department: string, body: Record<string, unknown>): NewFields | string {
  const text = body as { displayName: string; persona: string };
  const config = ask.context.getConfig();
  const stub: Employee = { name: "new", displayName: text.displayName, department, rank: "employee", engine: config.engines.default, persona: text.persona };
  const checked = validateEmployeeUpdate(config, stub, { ...body, displayName: text.displayName.trim() });
  if (!checked.ok || !checked.updates) return checked.error ?? "invalid employee";
  const { updates } = checked;
  return { displayName: updates.displayName ?? text.displayName.trim(), persona: updates.persona ?? text.persona, engine: updates.engine ?? stub.engine, model: updates.model };
}

/** What a new employee is made of, from the body, or undefined once a 400 has been written. */
async function newFields(ask: Ask, department: string): Promise<NewFields | undefined> {
  const body = await readFields(ask.req, ask.res);
  if (!body) return undefined;
  const refusal = textTooLong(body) ?? missingText(body);
  const fields = refusal ? refusal : checkedNew(ask, department, body);
  if (typeof fields === "string") return badRequest(ask.res, fields), undefined;
  return fields;
}

/**
 * Write the file of a new employee under a name nothing holds. A file that is broken is not in the roster, so its name looks free:
 * the file is made with `wx`, which fails where one is there, and the next name is taken. Nothing already saved is written over.
 */
function writeNewFile(db: ReturnType<typeof initDb>, ask: Ask, department: string, fields: NewFields): { name: string; file: string } {
  const orgDir = path.join(resolveHundredfoldHome(), "org");
  const roster = rosterNames(ask.context);
  const named = employeeYamlPaths(orgDir);
  const dir = path.join(orgDir, department);
  fs.mkdirSync(dir, { recursive: true });
  const held = new Set<string>();
  for (;;) {
    const name = freshPersonalEmployeeName(db, slugOf(fields.displayName), (taken) => roster.has(taken.toLowerCase()) || named.has(taken) || held.has(taken));
    const file = path.join(dir, `${name}.yaml`);
    try {
      fs.writeFileSync(file, yaml.dump({
        name, displayName: fields.displayName, department, rank: "employee", engine: fields.engine,
        ...(fields.model ? { model: fields.model } : {}), persona: fields.persona,
      }, { lineWidth: -1 }), { encoding: "utf-8", flag: "wx" });
      return { name, file };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      held.add(name);
    }
  }
}

async function make(ask: Ask): Promise<true> {
  const department = personalBoard(ask.host, ask.actor).body.department as string;
  const fields = await newFields(ask, department);
  if (!fields) return true;
  const db = initDb();
  const { name, file } = writeNewFile(db, ask, department, fields);
  // What it is saved as is what the roster reads of the file, defaults and all, so a fresh one is not "changed outside the app".
  const config = ask.context.getConfig();
  refreshOrg(config);
  const made = orgRegistry(config).get(name);
  try {
    if (!made) throw new Error("the employee could not be loaded from what was saved");
    recordPersonalEmployee(db, { employee: name, department, person: ask.person, fingerprint: fingerprintOf(made) });
  } catch (error) {
    fs.rmSync(file, { force: true });
    refreshOrg(config);
    return json(ask.res, { error: error instanceof Error ? error.message : String(error) }, 500), true;
  }
  ask.context.emit("company:changed", { entity: "department", action: "updated", id: department });
  json(ask.res, view(db, made, rowCreatedAt(db, name)), 201);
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
  json(ask.res, view(db, next, rowCreatedAt(db, name)));
  return true;
}

function remove(ask: Ask, name: string): true {
  if (!theirs(ask, name)) return notFound(ask.res), true;
  const db = initDb();
  const department = theirs(ask, name)!.department;
  // The row first: from then on it is no employee of theirs, whatever its file says, so a chat of it reads nothing.
  removePersonalEmployee(db, name);
  const file = employeeYamlPaths(path.join(resolveHundredfoldHome(), "org")).get(name);
  if (file) {
    try {
      fs.rmSync(file, { force: true });
    } catch (error) {
      logger.warn(`personal employee ${name}: its file could not be removed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  refreshOrg(ask.context.getConfig());
  ask.context.emit("company:changed", { entity: "department", action: "updated", id: department });
  json(ask.res, { deleted: name });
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
    json(res, { error: "Several owner accounts still share the operator: say which one is the operator before anyone makes an employee of their own", code: "operator_account_unset" }, 409);
    return true;
  }
  const actor = operatorActor(request);
  const host: BoardHost = { getConfig: () => context.getConfig(), emit: context.emit };
  const ask: Ask = { req, res, context, host, actor, person: personOf(actor) };
  if (collection) return method === "GET" ? list(ask) : make(ask);
  return method === "PATCH" ? change(ask, one!.name!) : remove(ask, one!.name!);
}
