import { hiddenSessionIds, sessionReader } from "../../calendar/privacy/session-access.js";
import {
  getSession,
  listChildSessions,
  listPinnedSessions,
  listSessionsByIdPrefix,
  listSessions,
  searchMessages,
  searchSessions,
  searchSessionsFiltered,
} from "../../sessions/registry.js";
import { initDb } from "../../shared/db.js";
import { getScheduledMessage } from "../../sessions/scheduled-messages.js";
import type { Session } from "../../shared/types.js";
import { departmentScopeOf } from "../department-registry.js";
import { listDepartmentRows } from "../departments-api.js";
import { employeePayload, orgPayload } from "../org-api.js";
import { projectList } from "../projects-api.js";
import { badRequest, json, notFound } from "../route-helpers.js";
import { messageSearchFilter, sessionSearchFilter } from "../search-api.js";
import { readIdPrefixQuery } from "../sessions-list-api.js";
import { readCleanSearchParam } from "../work-item-query.js";
import { refuseForeignAttachments } from "./attachments.js";
import { peekJsonObject } from "./body.js";
import { dropParentOutside, forbid, isMember, type GateRequest } from "./gate.js";
import type { ScopedRouteKind } from "./rules.js";

/**
 * The session, org and department rows of the scoped-caller table (FR-009, FR-012 to
 * FR-014, FR-016). Only sessions bound to D are visible or reachable; the one exception
 * is a live reply to the caller's own requester (FR-013). Org reads show D's members
 * and the department list shows D.
 */

const PER_GROUP = 50;

/** The department list shows D; the project list (`/api/projects`, the same kind) shows D's projects. */
function serveDepartments(g: GateRequest): boolean {
  const department = g.caller.department;
  const visibility = g.deps.visibility();
  if (g.route.pathname === "/api/projects") return json(g.res, projectList(visibility, g.route.url, department)), true;
  const rows = listDepartmentRows(g.deps.context, { reader: visibility.reader });
  return json(g.res, { departments: rows.filter((row) => row.slug === department) }), true;
}

const bound = (department: string) => (session: Pick<Session, "scopeDepartment"> | undefined) => session?.scopeDepartment === department;

/** An unknown session is left to the route; one outside D answers as unknown. */
function refuseSessionOutside(g: GateRequest, id: string): boolean {
  const session = getSession(id);
  if (!session || session.scopeDepartment === g.caller.department) return false;
  notFound(g.res);
  return true;
}

/** The sessions a private board leaves out of this caller's lists, given the ones the request names. */
const hidden = (g: GateRequest, named: string[]): string[] => hiddenSessionIds(initDb(), g.deps.visibility(), named);

/** The `?pinned`, `?q`, `?group` and `?limit=0` forms, read for D alone; undefined for the default listing. */
function selectedList(params: URLSearchParams, department: string, excludeIds: string[]): Session[] | undefined {
  const query = params.get("q")?.trim();
  const group = params.get("group");
  if (params.get("pinned") === "1") return listPinnedSessions(excludeIds).filter(bound(department));
  if (query) return searchSessions(query, 100, department, excludeIds);
  if (group) {
    // A bound session always has its employee, so D's group pages are its members' own sessions.
    const limit = Math.max(1, parseInt(params.get("limit") || "50", 10) || 50);
    const offset = Math.max(0, parseInt(params.get("offset") || "0", 10) || 0);
    return listSessions({ scopeDepartment: department, excludeIds }).filter((session) => session.employee === group).slice(offset, offset + limit);
  }
  return params.get("limit") === "0" ? listSessions({ scopeDepartment: department, excludeIds }) : undefined;
}

/** The default listing's counts: D's sessions per member, archived ones excluded as the list excludes them. */
function groupCounts(sessions: readonly Session[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const session of sessions) counts[session.employee ?? "__direct__"] = (counts[session.employee ?? "__direct__"] ?? 0) + 1;
  return counts;
}

function serveSessionList(g: GateRequest): boolean {
  const department = g.caller.department;
  const byIdPrefix = readIdPrefixQuery(g.route.url.searchParams);
  const named = byIdPrefix ? listSessionsByIdPrefix(byIdPrefix.prefix, byIdPrefix.limit).map((session) => session.id) : [];
  const excludeIds = hidden(g, named);
  const selected = byIdPrefix
    ? listSessionsByIdPrefix(byIdPrefix.prefix, byIdPrefix.limit, excludeIds).filter(bound(department))
    : selectedList(g.route.url.searchParams, department, excludeIds);
  const all = selected ? [] : listSessions({ scopeDepartment: department, excludeIds });
  const perMember = new Map<string, number>();
  const recent = all.filter((session) => {
    const key = session.employee ?? "__direct__";
    perMember.set(key, (perMember.get(key) ?? 0) + 1);
    return perMember.get(key)! <= PER_GROUP;
  });
  json(g.res, selected ? g.deps.serializeSessions(selected) : { sessions: g.deps.serializeSessions(recent), counts: groupCounts(all), perGroup: PER_GROUP });
  return true;
}

function serveSessionSearch(g: GateRequest): boolean {
  const filter = sessionSearchFilter(g.route.url);
  // An unusable or empty filter: the route answers it in its own words.
  if (!filter.ok || Object.keys(filter.value).length === 0) return false;
  const limit = Math.max(1, Math.min(parseInt(g.route.url.searchParams.get("limit") || "20", 10) || 20, 50));
  const excludeIds = hidden(g, filter.value.parentSessionId ? [filter.value.parentSessionId] : []);
  const sessions = searchSessionsFiltered({ ...filter.value, scopeDepartment: g.caller.department, excludeIds }, limit);
  json(g.res, { sessions: sessions.map(g.deps.compactSessionSummary) });
  return true;
}

function serveMessageSearch(g: GateRequest): boolean {
  const q = readCleanSearchParam(g.route.url, "q");
  if (!q) return false; // the route answers a missing or oversized query in its own words
  const filter = messageSearchFilter(g.route.url);
  if (!filter.ok) return badRequest(g.res, filter.error), true;
  const limit = Math.max(1, Math.min(parseInt(g.route.url.searchParams.get("limit") || "20", 10) || 20, 200));
  const excludeIds = hidden(g, filter.value.sessionId ? [filter.value.sessionId] : []);
  json(g.res, { query: q, results: searchMessages(q, limit, { ...filter.value, scopeDepartment: g.caller.department, excludeIds }) });
  return true;
}

function serveChildren(g: GateRequest): boolean {
  if (!getSession(g.rule.params.id)) return false;
  if (refuseSessionOutside(g, g.rule.params.id)) return true;
  const children = listChildSessions(g.rule.params.id).filter(bound(g.caller.department));
  json(g.res, g.deps.serializeSessions(children.filter(sessionReader(g.deps.visibility()))));
  return true;
}

/** FR-013: a live reply to the caller's own requester is the one send outside D; it too attaches only D's files. */
async function sendInDepartment(g: GateRequest): Promise<boolean> {
  if (g.rule.params.id !== g.caller.session.parentSessionId && refuseSessionOutside(g, g.rule.params.id)) return true;
  // No cap: the message routes set none, and reading the body here must not shorten what a scoped session may send.
  const body = await peekJsonObject(g.req, g.res, Infinity);
  if (body === null) return true;
  return !!body && refuseForeignAttachments(g, body);
}

/** A scheduled message is the scheduling session's own: another sender's reads as unknown (an unknown id is left to the route). */
function ownScheduledMessage(g: GateRequest): boolean {
  const sender = getScheduledMessage(g.rule.params.id)?.sender;
  if (!sender || (sender.kind === "session" && sender.sessionId === g.caller.session.id)) return false;
  notFound(g.res);
  return true;
}

async function spawnInDepartment(g: GateRequest): Promise<boolean> {
  const body = await peekJsonObject(g.req, g.res);
  if (body === null) return true;
  if (!body) return false;
  if (!isMember(body.employee, g.caller.department)) {
    const who = typeof body.employee === "string" && body.employee ? body.employee : "a session with no agent";
    return forbid(g, `${who} is not a member of department "${g.caller.department}"; a department-scoped session can spawn only its own department's members`);
  }
  if (refuseForeignAttachments(g, body)) return true;
  // A parent outside D reads as unknown, which the route answers by using the caller itself.
  dropParentOutside(g, body);
  return false;
}

/** An employee row with everyone outside `members` taken out of its reporting edges (including who a fallback change would reach): a manager or report outside D is not named. */
function narrowEmployee(view: Record<string, unknown>, members: ReadonlySet<string>): Record<string, unknown> {
  const inside = (name: unknown) => typeof name === "string" && members.has(name);
  const names = (value: unknown) => (Array.isArray(value) ? value.filter(inside) : value);
  const reportsTo = Array.isArray(view.reportsTo) ? view.reportsTo.filter(inside) : inside(view.reportsTo) ? view.reportsTo : undefined;
  return {
    ...view,
    reportsTo: Array.isArray(reportsTo) && reportsTo.length === 0 ? undefined : reportsTo,
    parentName: inside(view.parentName) ? view.parentName : null,
    directReports: names(view.directReports),
    fallbackReports: names(view.fallbackReports),
    chain: names(view.chain),
  };
}

async function serveOrg(g: GateRequest): Promise<boolean> {
  const payload = await orgPayload(g.deps.context, g.deps.visibility());
  const members = new Set(payload.employees.filter((employee) => isMember(employee.name, g.caller.department)).map((employee) => String(employee.name)));
  json(g.res, {
    departments: [g.caller.department],
    departmentScopes: { [g.caller.department]: departmentScopeOf(g.caller.department) },
    employees: payload.employees.filter((employee) => members.has(String(employee.name))).map((employee) => narrowEmployee(employee, members)),
    hierarchy: {
      root: payload.hierarchy.root && members.has(payload.hierarchy.root) ? payload.hierarchy.root : null,
      sorted: payload.hierarchy.sorted.filter((name) => members.has(name)),
      warnings: [],
    },
  });
  return true;
}

/** One member's row, narrowed as the list is; anyone else answers as unknown. */
async function serveOrgEmployee(g: GateRequest): Promise<boolean> {
  const payload = isMember(g.rule.params.name, g.caller.department) ? await employeePayload(g.rule.params.name, g.deps.context, g.deps.visibility()) : null;
  if (!payload) return notFound(g.res), true;
  const roster = (await orgPayload(g.deps.context, g.deps.visibility())).employees.map((employee) => String(employee.name));
  json(g.res, narrowEmployee(payload, new Set(roster.filter((name) => isMember(name, g.caller.department)))));
  return true;
}

const HANDLERS: Partial<Record<ScopedRouteKind, (g: GateRequest) => boolean | Promise<boolean>>> = {
  "sessions-list": serveSessionList,
  "session-search": serveSessionSearch,
  "message-search": serveMessageSearch,
  session: (g) => refuseSessionOutside(g, g.rule.params.id),
  "session-children": serveChildren,
  "session-message": sendInDepartment,
  "own-scheduled-message": ownScheduledMessage,
  "own-session": (g) => (g.rule.params.id === g.caller.session.id ? false : forbid(g, "a department-scoped session can publish attachments only to its own session")),
  spawn: spawnInDepartment,
  org: serveOrg,
  "org-employee": serveOrgEmployee,
  departments: serveDepartments,
};

export const SESSION_KINDS: ReadonlySet<ScopedRouteKind> = new Set(Object.keys(HANDLERS) as ScopedRouteKind[]);

export function handleSessionKind(g: GateRequest): boolean | Promise<boolean> {
  return HANDLERS[g.rule.kind]!(g);
}
