import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import fs from "node:fs";
import { ORG_DIR } from "../shared/paths.js";
import { compactEmployeeRole } from "../shared/employee-role.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import type { Employee, OrgNode } from "../shared/types.js";
import type { EmployeeUpdate } from "./org.js";
import type { RemoteExecutionConfig } from "../shared/config-types.js";
import { claudeProfileWire } from "../shared/claude-profile.js";
import type { ApiContext } from "./api.js";
import { departmentScopeOf } from "./department-registry.js";
import { withoutHiddenDepartment, withoutHiddenName, withoutHiddenWarnings } from "./org-hidden-boards.js";
import { departmentChangeRefusal, scopedEmployeeRefusal } from "./org-department-check.js";
import { strandedByEmployeeMove, strandingMessage } from "./department-scope/stranding.js";
import type { Starter } from "../calendar/privacy/personal-employees.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import type { PersonaReader } from "./org-personal.js";
import { memberEmployeeIsHidden, withoutMemberEmployees } from "../shared/personal-persona.js";
import { employeeUnservedProblems } from "../shared/fallback-chain-served.js";
import { getModelRegistry } from "../shared/models.js";
import { fallbackCascadeReports, planFallbackCascade, splitApplyToReports, writeFallbackCascade, type FallbackCascadeOutcome, type FallbackCascadeUpdates } from "./org-fallback-cascade.js";

/**
 * Who sees a board member's own employees in the roster: a person in the app (an owner, reading the company), and nobody else. A session reading
 * through its tools, a connector or a custom app is a turn that is not held, and the member chose those words (call C94).
 */
export interface ShownEmployees { memberEmployees: boolean }
const HIDE_MEMBER_EMPLOYEES: ShownEmployees = { memberEmployees: false };

/** Who asks: as a person's own employee judges it, and which private boards they are on. */
export interface OrgCaller {
  starter: () => Starter;
  visibility: () => Visibility;
}

/** Wire shape for the org list: the persona is replaced by its compact role. */
function employeeView(node: OrgNode, mayReadPersona: PersonaReader): Record<string, unknown> {
  const { persona, ...rest } = node.employee;
  const role = mayReadPersona(node.employee.name) ? compactEmployeeRole(persona) : undefined;
  return {
    ...rest,
    claudeProfile: claudeProfileWire(node.employee),
    ...(role ? { role } : {}),
    parentName: node.parentName,
    directReports: node.directReports,
    depth: node.depth,
    chain: node.chain,
  };
}

/**
 * The `GET /api/org` body, naming no private board `boards` says the reader is not on. The department-scope gate gives no
 * `boards`: it narrows the body to its own department's members.
 */
export async function orgPayload(context: ApiContext, readsPersona?: PersonaReader, shows: ShownEmployees = HIDE_MEMBER_EMPLOYEES, boards?: Visibility) {
  // Without a person behind the request nobody reads a personal employee's persona (call C81).
  const mayReadPersona = readsPersona ?? (await import("./org-personal.js")).NO_PERSONAL_PERSONAS;
  const entries = fs.existsSync(ORG_DIR)
    ? fs.readdirSync(ORG_DIR, { withFileTypes: true })
    : [];
  const departments = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((slug) => boards?.mayBeToldOf(slug) ?? true);

  const { orgRegistry } = await import("./org-registry.js");
  const { resolveOrgHierarchy } = await import("./org-hierarchy.js");
  const { virtualRootMention } = await import("./work-item-owner.js");
  const hierarchy = resolveOrgHierarchy(shows.memberEmployees ? orgRegistry(context.getConfig()) : withoutMemberEmployees(orgRegistry(context.getConfig())));

  return {
    departments,
    // The scope the department-change check reads, so the editor offers only moves it allows.
    departmentScopes: Object.fromEntries(departments.map((slug) => [slug, departmentScopeOf(slug)])),
    employees: hierarchy.sorted.map((name) => withoutHiddenDepartment(employeeView(hierarchy.nodes[name], mayReadPersona), boards)),
    hierarchy: {
      root: hierarchy.root,
      sorted: hierarchy.sorted,
      warnings: withoutHiddenWarnings(hierarchy.warnings, hierarchy.sorted.map((name) => hierarchy.nodes[name].employee.department), boards),
    },
    // The portal, when it is the org root, as a comment can `@mention` it; null otherwise.
    virtualRoot: virtualRootMention(),
  };
}

async function getOrg(res: ServerResponse, context: ApiContext, reads: OrgReads): Promise<void> {
  json(res, await orgPayload(context, reads.persona, reads.shows, reads.boards));
}

/** The `GET /api/org/employees/:name` body, or null for an unknown name; the department-scope gate narrows it. */
export async function employeePayload(name: string, context: ApiContext, readsPersona?: PersonaReader, shows: ShownEmployees = HIDE_MEMBER_EMPLOYEES, boards?: Visibility): Promise<Record<string, unknown> | null> {
  const personal = await import("./org-personal.js");
  const mayReadPersona = readsPersona ?? personal.NO_PERSONAL_PERSONAS;
  const { orgRegistry } = await import("./org-registry.js");
  const { resolveOrgHierarchy } = await import("./org-hierarchy.js");
  const roster = orgRegistry(context.getConfig());
  const emp = roster.get(name);
  if (!emp || (!shows.memberEmployees && memberEmployeeIsHidden(name))) return null;

  // An employee the hierarchy never placed still reports its own edges.
  const node = resolveOrgHierarchy(shows.memberEmployees ? roster : withoutMemberEmployees(roster)).nodes[name];
  const { persona: _persona, ...visible } = emp;
  return {
    ...withoutHiddenDepartment(mayReadPersona(name) ? emp : visible, boards),
    ...withUnservedProblems(emp, context.getConfig()),
    claudeProfile: claudeProfileWire(emp),
    // Who `applyToReports` would write a changed fallback to.
    fallbackReports: fallbackCascadeReports(roster, name, personal.isPersonalEmployee),
    ...(node
      ? { parentName: node.parentName, directReports: node.directReports, depth: node.depth, chain: node.chain }
      : { parentName: null, directReports: [], depth: 0, chain: [name] }),
  };
}

async function getEmployee(res: ServerResponse, name: string, context: ApiContext, reads: OrgReads): Promise<void> {
  const payload = await employeePayload(name, context, reads.persona, reads.shows, reads.boards);
  if (!payload) return notFound(res);
  json(res, payload);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Why an employee update is refused by the department rules, as the 409 body, or null:
 * a move that would strand a Todo's holder (FR-015), a move into or out of a non-open
 * department through the field (FR-007), or a scoped employee off claude, or on a
 * remote host with a work area over the mount or the stage directories (FR-026, FR-061).
 */
function employeeUpdateRefusal(name: string, current: Employee, updates: { department?: string; engine?: string }, remote: RemoteExecutionConfig | undefined, barred: Record<string, unknown> | null): Record<string, unknown> | null {
  // First: the refusals below spell out departments the asker may not be told of.
  if (barred) return barred;
  const next = updates.department;
  const holders = next !== undefined && next !== current.department ? strandedByEmployeeMove(name, next) : [];
  if (holders.length > 0) return { error: strandingMessage(`Moving ${name} to ${next}`, holders), code: "department-boundary", holders };
  const moved = departmentChangeRefusal(name, current.department, next, departmentScopeOf);
  if (moved) return { error: moved };
  const confined = scopedEmployeeRefusal({ ...current, department: next ?? current.department, engine: updates.engine ?? current.engine }, departmentScopeOf, remote);
  return confined ? { error: `${name} cannot be updated: ${confined}` } : null;
}

type PatchPlan =
  | { ok: false; status: number; body: Record<string, unknown> }
  | { ok: true; updates: EmployeeUpdate; cascade: FallbackCascadeUpdates | undefined };

const refusal = (status: number, error: string): PatchPlan => ({ ok: false, status, body: { error } });

/** Everything a PATCH checks before it writes a file: the body, the update, the department rules and, with `applyToReports`, each report's chain. */
async function planEmployeePatch(context: ApiContext, name: string, body: Record<string, unknown>, boards: Visibility): Promise<PatchPlan | "unknown"> {
  // `applyToReports` is a request flag, not an employee field: it writes the new
  // `fallback` to everyone below the employee too, and nothing else.
  const split = splitApplyToReports(body);
  if (!split.ok) return refusal(400, split.error);

  const { validateEmployeeUpdate } = await import("./org.js");
  const { orgRegistry } = await import("./org-registry.js");
  const registry = orgRegistry(context.getConfig());
  const current = registry.get(name);
  if (!current) return "unknown";

  const result = validateEmployeeUpdate(context.getConfig(), current, split.fields);
  if (!result.ok) return refusal(400, result.error || "invalid update");

  const { personalEmployeeUpdateRefusal, privateBoardMoveRefusal } = await import("./org-personal.js");
  const barred = personalEmployeeUpdateRefusal(name, current, result.updates!.department)
    ?? privateBoardMoveRefusal(current.department, result.updates!.department, boards.reader);
  const refused = withoutHiddenName(employeeUpdateRefusal(name, current, result.updates!, context.getConfig().remote, barred), current.department, boards);
  if (refused) return { ok: false, status: 409, body: refused };

  if (!split.apply) return { ok: true, updates: result.updates!, cascade: undefined };
  const cascade = planFallbackCascade(context.getConfig(), registry, name, result.updates!.fallback ?? null, (await import("./org-personal.js")).isPersonalEmployee);
  return cascade.ok ? { ok: true, updates: result.updates!, cascade: cascade.updates } : { ok: false, status: 400, body: cascade.body };
}

// Fields are whitelisted and validated by org.ts; this route only wires it up.
async function patchEmployee(
  req: HttpRequest,
  res: ServerResponse,
  name: string,
  context: ApiContext,
  boards: Visibility,
): Promise<void> {
  const _parsed = await readJsonBody(req, res);
  if (!_parsed.ok) return;
  const body = _parsed.body;
  if (!isJsonObject(body)) return badRequest(res, "update body must be a JSON object");

  const plan = await planEmployeePatch(context, name, body, boards);
  if (plan === "unknown") return notFound(res);
  if (!plan.ok) return json(res, plan.body, plan.status);

  const { updateEmployeeYaml } = await import("./org.js");
  const wrote = updateEmployeeYaml(name, plan.updates);
  if (!wrote) return notFound(res);
  const outcome = plan.cascade ? writeFallbackCascade(plan.cascade) : undefined;

  // G1: synchronously refresh the in-memory registry (and drop warm PTYs) so an
  // immediate session spawn sees the new persona/model — don't wait for the watcher.
  context.reloadOrg?.();

  await respondUpdated(res, context, name, { outcome, boards });
}

/** The employee's load problems with the links its chain names that their engine does not serve; nothing to add when there are none. */
function withUnservedProblems(employee: Employee, config: ReturnType<ApiContext["getConfig"]>): { fallbackProblems?: string[] } {
  const unserved = employeeUnservedProblems(employee, getModelRegistry(config));
  return unserved.length > 0 ? { fallbackProblems: [...new Set([...(employee.fallbackProblems ?? []), ...unserved])] } : {};
}

/** The PATCH answer: the employee as the roster now holds it, and what a cascade did (207 when a report's file could not be written). */
async function respondUpdated(res: ServerResponse, context: ApiContext, name: string, { outcome, boards }: { outcome: FallbackCascadeOutcome | undefined; boards: Visibility }): Promise<void> {
  const { refreshOrg } = await import("./org-registry.js");
  // The write announces itself to the read owner rather than trusting the
  // optional reloadOrg hook to have done it — otherwise the response echoes the
  // pre-write cache back to whoever just made the change.
  const registry = refreshOrg(context.getConfig()).registry;
  const updated = registry.get(name);
  const employee = updated ? { ...withoutHiddenDepartment(updated, boards), ...withUnservedProblems(updated, context.getConfig()), fallbackReports: fallbackCascadeReports(registry, name) } : null;
  if (!outcome) return json(res, { status: "ok", employee });
  const partial = outcome.failed.length > 0;
  json(res, { status: partial ? "partial" : "ok", employee, cascade: outcome }, partial ? 207 : 200);
}

/** What of the organisation this request may read. */
interface OrgReads {
  persona: PersonaReader;
  shows: ShownEmployees;
  boards: Visibility;
}

async function handleOrgReads(res: ServerResponse, route: ParsedRoute, context: ApiContext, caller: OrgCaller): Promise<boolean> {
  const { method, pathname } = route;
  if (method !== "GET") return false;
  // The person behind the request, from who the gateway verified it to be: a session reading through its tools is no person.
  const reads = async (): Promise<OrgReads> => {
    const who = caller.starter();
    const persona = (await import("./org-personal.js")).personaReaderFor(who.kind === "person" ? who.slots : undefined);
    return { persona, shows: { memberEmployees: who.kind === "person" }, boards: caller.visibility() };
  };
  if (pathname === "/api/org") {
    await getOrg(res, context, await reads());
    return true;
  }
  const employee = matchRoute("/api/org/employees/:name", pathname);
  if (employee) {
    await getEmployee(res, employee.name, context, await reads());
    return true;
  }
  return false;
}

/** Every route here is operator-only; api.ts gates them before delegating. */
async function handleOrgWrites(
  req: HttpRequest,
  res: ServerResponse,
  route: ParsedRoute,
  context: ApiContext,
  caller: OrgCaller,
): Promise<boolean> {
  const { method, pathname } = route;
  const employee = matchRoute("/api/org/employees/:name", pathname);
  if (method === "PATCH" && employee) {
    await patchEmployee(req, res, employee.name, context, caller.visibility());
    return true;
  }
  return false;
}

/** `/api/org*` routes. See route-helpers.ts for the domain-module contract. */
export async function handleOrgApi(
  req: HttpRequest,
  res: ServerResponse,
  route: ParsedRoute,
  context: ApiContext,
  caller: OrgCaller,
): Promise<boolean> {
  return (await handleOrgReads(res, route, context, caller)) || (await handleOrgWrites(req, res, route, context, caller));
}
