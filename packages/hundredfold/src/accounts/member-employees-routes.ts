import type { IncomingMessage, ServerResponse } from "node:http";
import type { Database as DatabaseType } from "better-sqlite3";
import { changedOutside, isOwnEmployeeOf, personalEmployeeRowPerson, personalEmployeesOf, unreadableEmployeesOf } from "../calendar/privacy/personal-employees.js";
import { memberChoices, type MemberChoices } from "../gateway/member-employee-choice.js";
import { memberMakeRefusal, MEMBER_EMPLOYEES_MAX, type MakeRefusal } from "../gateway/member-employees-rule.js";
import { orgRegistry } from "../gateway/org-registry.js";
import { readJsonBody } from "../gateway/http-helpers.js";
import { changeOwnEmployee, checkedNewEmployee, makeOwnEmployee } from "../gateway/personal-employee-make.js";
import { removeOwnEmployee } from "../gateway/personal-employee-remove.js";
import { memberActor, personalBoard, type BoardHost } from "../gateway/private-boards.js";
import { validateEmployeeUpdate } from "../gateway/org.js";
import type { EmployeeUpdate } from "../gateway/org-yaml-files.js";
import { badRequest, json, notFound } from "../gateway/route-helpers.js";
import { PERSONA_MAX } from "../gateway/own-employee-words.js";
import { displayNameProblem } from "../gateway/own-employee-words.js";
import { readAllowance } from "../sessions/held/member-allowance.js";
import { monthFigures } from "../sessions/held/member-month.js";
import { getHold } from "../sessions/held/held-sessions.js";
import { getSession } from "../sessions/registry.js";
import type { Employee, HundredfoldConfig } from "../shared/types.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { heldChatOf } from "./member-chat-access.js";
import type { MemberRoute, MemberRouteContext } from "./member-context.js";

/**
 * A board member's own employees (spec 013, personal-department.md section 6; calls C88, C94 and C96): the member makes, changes and removes
 * them, under `/api/member/employees`. Only the signed-in member reaches these: the member router is entered by a member's browser session
 * alone, never by an employee's or a held session, a connector, or the gateway's own token, and the held router has none of these routes.
 *
 *   GET    /api/member/employees         their employees, whether they may make one (and if not why), and what they may make one of
 *   POST   /api/member/employees         {displayName, persona, engine, model}, all four
 *   PATCH  /api/member/employees/:name   any of the four
 *   DELETE /api/member/employees/:name
 *
 * The write is the one every personal employee is made by (`personal-employee-make.ts`) and the removal the one an owner's goes through; this
 * only says who may ask and in what words. An employee that is not theirs, another member's or an owner's or a company employee's, is answered
 * exactly as a made-up name is.
 */

const FIELDS = ["displayName", "persona", "engine", "model"] as const;
const BODY_MAX_BYTES = PERSONA_MAX * 4 + 4096;

/** The member's own employees as they see them: their persona is theirs, and the label where the file is not what they last saved. */
function viewOf(db: DatabaseType, employee: Employee): Record<string, unknown> {
  const outside = changedOutside(db, employee);
  const createdAt = db.prepare("SELECT created_at FROM personal_employees WHERE employee = ?").pluck().get(employee.name) as string | undefined;
  return {
    name: employee.name, displayName: employee.displayName, persona: employee.persona ?? "", engine: employee.engine, model: employee.model ?? null,
    ...(createdAt ? { createdAt } : {}),
    ...(outside ? { changedOutside: true, file: outside } : {}),
  };
}

/** What the list says of making one: the answer, the reason when it is no, the most they have and what they may make one of. No prices and no accounts. */
export function makeStanding(db: DatabaseType, config: HundredfoldConfig, person: string): { mayMakeEmployees: boolean; makeRefusal?: MakeRefusal; max: number; choices: MemberChoices } {
  const refusal = memberMakeRefusal(db, person);
  return {
    mayMakeEmployees: refusal === undefined, ...(refusal ? { makeRefusal: refusal } : {}), max: MEMBER_EMPLOYEES_MAX,
    choices: memberChoices(config, readAllowance(db, person)),
  };
}

const hostOf = (ctx: MemberRouteContext): BoardHost => ({ getConfig: () => ctx.deps.getConfig() as HundredfoldConfig, emit: ctx.deps.emit });
const configOf = (ctx: MemberRouteContext): HundredfoldConfig => ctx.deps.getConfig() as HundredfoldConfig;

function list(ctx: MemberRouteContext): void {
  const db = ctx.deps.accounts.getDb();
  const person = memberIdentity(ctx.principal.userId);
  const roster = orgRegistry(configOf(ctx));
  const employees = personalEmployeesOf(db, person).flatMap((name) => roster.get(name) ?? []);
  // A row whose file cannot be read is listed by its id and a flag and nothing else: it has no name to show, and Remove is all it has.
  const unreadable = unreadableEmployeesOf(db, person).map((name) => ({ name, unreadable: true }));
  json(ctx.res, { employees: [...employees.map((employee) => viewOf(db, employee)), ...unreadable], ...makeStanding(db, configOf(ctx), person) });
}

/**
 * What the member's own use stands at against their limit (call C96), for them alone: the limit, the month's figure (the one the owners see, from
 * the same code), the day it starts again, whether their assistants are on, and what holds them for money in the refusal's own words. A member
 * never allowed has no allowance to show: `allowed` is false and nothing else is said, as the list says nothing of one today.
 */
function allowance(ctx: MemberRouteContext): void {
  const db = ctx.deps.accounts.getDb();
  const person = memberIdentity(ctx.principal.userId);
  const row = readAllowance(db, person);
  if (!row) return json(ctx.res, { allowed: false });
  const { since, startsAgain, timeZone, costUsd, hold } = monthFigures(db, configOf(ctx), person, ctx.deps.accounts.now(), "member");
  json(ctx.res, { allowed: true, on: row.on, limitUsd: row.limitUsd, costUsd, since, startsAgain, timeZone, hold });
}

/** A JSON object with only the four fields, or undefined once the refusal is written. */
async function readFields(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(req, res, { maxBytes: BODY_MAX_BYTES, rejectDuplicateTopLevelKeys: true });
  if (!parsed.ok) return undefined;
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) return void badRequest(res, "request body must be a JSON object");
  const body = parsed.body as Record<string, unknown>;
  const stray = Object.keys(body).filter((key) => !(FIELDS as readonly string[]).includes(key));
  if (stray.length > 0) return void badRequest(res, `unknown field(s): ${stray.join(", ")}`);
  return body;
}

/** What is wrong with the persona, or undefined: not empty, not too long. */
function personaProblem(persona: unknown): string | undefined {
  if (typeof persona !== "string" || persona.trim() === "") return "persona must be a non-empty string";
  return persona.length > PERSONA_MAX ? `persona is at most ${PERSONA_MAX} characters` : undefined;
}

/** What is wrong with the words, or undefined: the display name is one visible line, the persona is not empty or too long. */
function wordsProblem(body: Record<string, unknown>): string | undefined {
  const named = body.displayName === undefined ? undefined : displayNameProblem(body.displayName);
  const persona = body.persona === undefined ? undefined : personaProblem(body.persona);
  const choice = (["engine", "model"] as const).find((key) => body[key] !== undefined && (typeof body[key] !== "string" || (body[key] as string).trim() === ""));
  return named ?? persona ?? (choice ? `${choice} must be a non-empty string` : undefined);
}

/** The changes asked for, checked as the organisation's update checks them and cut to the four fields; a message for a 400 otherwise. */
function checkedChange(ctx: MemberRouteContext, current: Employee, body: Record<string, unknown>): EmployeeUpdate | string {
  if (Object.keys(body).length === 0) return `say what to change: ${FIELDS.join(", ")}`;
  const problem = wordsProblem(body);
  if (problem) return problem;
  const checked = validateEmployeeUpdate(configOf(ctx), current, body);
  if (!checked.ok || !checked.updates) return checked.error ?? "invalid agent";
  const updates: EmployeeUpdate = {};
  for (const key of FIELDS) if (checked.updates[key] !== undefined) (updates as Record<string, unknown>)[key] = checked.updates[key];
  return updates;
}

async function make(ctx: MemberRouteContext): Promise<void> {
  const db = ctx.deps.accounts.getDb();
  const person = memberIdentity(ctx.principal.userId);
  const body = await readFields(ctx.req, ctx.res);
  if (!body) return;
  const missing = FIELDS.filter((key) => body[key] === undefined);
  if (missing.length > 0) return badRequest(ctx.res, `${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} required: all four of ${FIELDS.join(", ")} make an agent`);
  const problem = wordsProblem(body);
  if (problem) return badRequest(ctx.res, problem);
  const refusal = memberMakeRefusal(db, person);
  if (refusal) return json(ctx.res, { error: refusal.message, code: refusal.code }, 409);
  const host = hostOf(ctx);
  const department = personalBoard(host, memberActor(ctx.principal.userId)).body.department as string;
  const fields = checkedNewEmployee(configOf(ctx), department, body);
  if (typeof fields === "string") return badRequest(ctx.res, fields);
  const made = makeOwnEmployee(host, person, department, fields);
  if (!made.ok) return json(ctx.res, { error: made.error }, made.status ?? 500);
  json(ctx.res, { employee: viewOf(db, made.employee), ...makeStanding(db, configOf(ctx), person) }, 201);
}

/** The employee in the path if it is the member's own, else the answer for a name nobody made (written here); undefined then. */
function ownEmployee(ctx: MemberRouteContext): Employee | undefined {
  const name = ctx.params.name ?? "";
  const own = isOwnEmployeeOf(ctx.deps.accounts.getDb(), name, memberIdentity(ctx.principal.userId));
  const employee = own ? orgRegistry(configOf(ctx)).get(name) : undefined;
  if (!employee) notFound(ctx.res);
  return employee;
}

async function change(ctx: MemberRouteContext): Promise<void> {
  if (!ownEmployee(ctx)) return;
  const db = ctx.deps.accounts.getDb();
  const person = memberIdentity(ctx.principal.userId);
  const body = await readFields(ctx.req, ctx.res);
  if (!body) return;
  // The body took time: the employee is read again, as it is now, and the change is checked against that.
  const now = ownEmployee(ctx);
  if (!now) return;
  const updates = checkedChange(ctx, now, body);
  if (typeof updates === "string") return badRequest(ctx.res, updates);
  const changed = changeOwnEmployee(hostOf(ctx), person, now.name, updates);
  if (!changed.ok) return changed.gone ? notFound(ctx.res) : json(ctx.res, { error: changed.error }, changed.status);
  json(ctx.res, { employee: viewOf(db, changed.employee) });
}

/** Ends the session if it runs or waits now, as one whose employee was removed. */
function stopIfLive(ctx: MemberRouteContext, id: string): void {
  const live = getSession(id);
  if (live && (live.status === "running" || live.status === "waiting")) ctx.deps.chats?.stop(live, "member", "removed");
}

/** Whether the session is one of this member's scheduler runs. */
function isOwnSchedulerRun(ctx: MemberRouteContext, id: string): boolean {
  const hold = getHold(id);
  return hold?.toolset === "calendar-run" && hold.person === memberIdentity(ctx.principal.userId);
}

/**
 * Chats of this employee, after its removal: the ones that run or wait now are ended, so that none goes on as an employee that is gone, and every one
 * of them is announced as changed, so that a chat open in another tab reads closed without being asked (a closed chat says it is closed, and is read again for why).
 */
function endChatsOf(ctx: MemberRouteContext, name: string): void {
  const db = ctx.deps.accounts.getDb();
  const ids = db.prepare("SELECT id FROM sessions WHERE employee = ?").pluck().all(name) as string[];
  for (const id of ids) {
    // A scheduler run on the removed employee is its work as much as a chat is: it ends with it.
    if (isOwnSchedulerRun(ctx, id)) {
      stopIfLive(ctx, id);
      continue;
    }
    // By what it is, not by what they may still open: a chat kept from them by a note is stopped with the rest.
    const chat = heldChatOf(db, ctx.principal.userId, id);
    if (!chat) continue;
    stopIfLive(ctx, chat.id);
    ctx.deps.emit?.("session:updated", { sessionId: chat.id });
  }
}

async function remove(ctx: MemberRouteContext): Promise<void> {
  const name = ctx.params.name ?? "";
  const person = memberIdentity(ctx.principal.userId);
  // Theirs by its row, which is what is left of an employee whose file is gone or cannot be read; anything else answers as a name nobody made.
  if (personalEmployeeRowPerson(ctx.deps.accounts.getDb(), name) !== person) return notFound(ctx.res);
  const body = await readJsonBody(ctx.req, ctx.res, { allowEmpty: true, maxBytes: 1024 });
  if (!body.ok) return;
  const removed = removeOwnEmployee(hostOf(ctx), person, name);
  if (!removed.ok) return "gone" in removed ? notFound(ctx.res) : json(ctx.res, removed.body, removed.status);
  endChatsOf(ctx, name);
  json(ctx.res, { deleted: removed.deleted, todos: removed.todos, chatsKept: true });
}

export const MEMBER_EMPLOYEE_ROUTES: readonly MemberRoute[] = [
  { method: "GET", pattern: "/api/member/employees", run: list },
  { method: "GET", pattern: "/api/member/employee-allowance", run: allowance },
  { method: "POST", pattern: "/api/member/employees", run: make },
  { method: "PATCH", pattern: "/api/member/employees/:name", run: change },
  { method: "DELETE", pattern: "/api/member/employees/:name", run: remove },
];
