import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { managesBoard, ownsBoard } from "../calendar/privacy/board-move.js";
import { isPersonalBoard, personalBoardRefusal } from "../calendar/privacy/private-board.js";
import { isMember, privateBoards, Visibility, type Reader } from "../calendar/privacy/readable.js";
import { requestPerson } from "../accounts/request-account.js";
import { refuseNoAccount } from "./no-account-refusal.js";
import { initDb } from "../shared/db.js";
import { HUNDREDFOLD_HOME, resolveHundredfoldHome } from "../shared/paths.js";
import { isBuiltinMcpName } from "../mcp/builtin-name.js";
import { configuredMcpServerNames } from "../mcp/resolver.js";
import { skillRefusal } from "../shared/skill-inspection.js";
import type { DepartmentScope } from "../work-items/department-scope.js";
import {
  canBeDepartment, DepartmentNameRefusedError, departmentSpend, listDepartmentsWithCounts, skipUnnamableDepartment, type DepartmentSummary,
} from "../work-items/departments.js";
import { ensureDepartmentRegistered, resolveCompanyPrefix, resolveTodoDepartments } from "../work-items/store.js";
import { isDepartmentArchived, openTodoCount, setDepartmentArchived } from "../work-items/department-archive.js";
import { departmentRecord, departmentSlugsWithFiles, type DepartmentRecord } from "./department-registry.js";
import { DepartmentWriteError, readDepartmentPatch, writeDepartmentFile } from "./department-store.js";
import { readJsonBody } from "./http-helpers.js";
import { strandedByScopeChange, strandingMessage } from "./department-scope/stranding.js";
import { droppedByScopeChange } from "./department-scope/scope-change.js";
import { orgRegistry, refreshOrg } from "./org-registry.js";
import { projectsByDepartment, type DepartmentProject } from "./project-wire.js";
import { operatorActor, setBoardPrivacy, type BoardHost } from "./private-boards.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import type { ApiContext } from "./api.js";

/**
 * The department routes.
 *
 *   GET   /api/departments        the registry rows, each with its definition
 *   GET   /api/departments/:slug  one department in full
 *   PATCH /api/departments/:slug  rewrite that department's `department.yaml` (operator only), or, with
 *                                 `{private, confirm}` alone, set whether its board is private (private-boards.ts)
 *   POST  /api/departments/:slug/archive    archive it: no new Todos, out of the pickers (operator only)
 *   POST  /api/departments/:slug/unarchive  take it back (operator only)
 *
 * The listing leaves archived departments out unless `?includeArchived=true` asks for them.
 *
 * Writes are operator-only: `control-plane-routes.ts` lists them and api.ts
 * enforces that table before any module is asked. A scope change that would strand a
 * Todo's holder is refused, naming them (FR-015).
 */

export interface DepartmentDefinitionFields {
  scope: DepartmentScope;
  displayName: string | null;
  description: string | null;
  members: string[];
  definitionFile: string | null;
  definitionError: string | null;
}

/** A board's privacy, as every listing shows it (FR-075, FR-076). A board that is not private carries neither. */
export interface BoardPrivacyFields {
  private?: true;
  personal?: true;
}

/** A department's projects, without archived ones; `projectsHidden` in their place for a session that has to ask. */
export interface DepartmentProjectFields {
  projects?: DepartmentProject[];
  projectsHidden?: true;
}

export type DepartmentRow = DepartmentSummary & DepartmentDefinitionFields & BoardPrivacyFields & DepartmentProjectFields;

export type DepartmentDefinitionWire = DepartmentDefinitionFields & BoardPrivacyFields & DepartmentProjectFields & {
  slug: string;
  prefix: string | null;
  workdirs: string[];
  skills: string[];
  /** Instance MCP servers its scoped sessions get beside `hundredfold`. */
  mcp: string[];
  sharedNotes: string[];
  instructions: "department" | "department+company";
  todoCount: number;
  spendUsd: number;
  archived: boolean;
  archivedAt: string | null;
  /** Entries the scan dropped, each with its reason. */
  warnings: string[];
  /** Skills the allow-list names that the stage directory refuses (a symlink inside one, say), each with why. They are not in `skills`: no session is given them. */
  skillProblems: Array<{ skill: string; reason: string }>;
  /** MCP servers the allow-list names that this instance does not configure, each with why. They are not in `mcp`. */
  mcpProblems: Array<{ server: string; reason: string }>;
};

function fields(record: DepartmentRecord, members: string[]): DepartmentDefinitionFields {
  return {
    scope: record.scope,
    displayName: record.definition?.displayName ?? null,
    description: record.definition?.description ?? null,
    members,
    definitionFile: record.definitionFile,
    definitionError: record.definitionError,
  };
}

function membersByDepartment(context: ApiContext): Map<string, string[]> {
  const byDepartment = new Map<string, string[]>();
  for (const employee of orgRegistry(context.getConfig()).values()) {
    byDepartment.set(employee.department, [...(byDepartment.get(employee.department) ?? []), employee.name]);
  }
  for (const names of byDepartment.values()) names.sort();
  return byDepartment;
}

/** The rows as `reader` may see them (FR-073, FR-075): a private board the reader is not on is not listed, personal or shared. */
function forReader(rows: DepartmentRow[], reader: Reader | undefined): DepartmentRow[] {
  const db = initDb();
  const boards = privateBoards(db);
  if (!reader || boards.size === 0) return rows;
  const visibility = new Visibility(db, reader);
  return rows.flatMap((row) => {
    const board = boards.get(row.slug);
    if (!board) return [row];
    // `owned` is what offers a person the private setting on a board that is theirs.
    // The Dispatcher of a Todo there is told of the board and not of what is on it.
    if (!isMember(db, reader, board)) return visibility.mayBeToldOf(row.slug) ? [{ ...row, todoCount: 0 }] : [];
    return [reader.kind === "person" && ownsBoard(db, reader.slots, board) ? { ...row, owned: true } : row];
  });
}

/**
 * Each row with the projects its reader may be given. A listing nobody narrowed must not hand a session private
 * content and mark it for life (FR-073), so a session on a private board is told only that its projects are hidden,
 * until it names the department. `Visibility.hiddenBoards` decides which, as it does for Todos.
 */
function withProjects<T extends { slug: string }>(rows: T[], reader: Reader | undefined, named: string[] = []): Array<T & DepartmentProjectFields> {
  if (!reader) return rows;
  const visibility = new Visibility(initDb(), reader);
  const hidden = new Set(visibility.hiddenBoards(new Set(named)));
  const projects = projectsByDepartment();
  return rows.map((row) => {
    if (!hidden.has(row.slug) && visibility.canReadBoard(row.slug)) return { ...row, projects: projects.get(row.slug) ?? [] };
    return reader.kind === "session" && visibility.canReadBoard(row.slug) ? { ...row, projectsHidden: true as const } : row;
  });
}

/** Register a department a listing was told of, unless its name is one no new department may have. */
function registerListed(slug: string): void {
  if (!skipUnnamableDepartment(initDb(), slug)) ensureDepartmentRegistered(slug);
}

/** The `GET /api/departments` rows; the department-scope gate narrows them to one. */
export function listDepartmentRows(context: ApiContext, { includeArchived = true, reader }: { includeArchived?: boolean; reader?: Reader } = {}): DepartmentRow[] {
  const policy = resolveTodoDepartments();
  // A department that has been given a scope is on the board before its first Todo,
  // like a department a closed policy allows.
  for (const slug of policy?.allowed ?? []) registerListed(slug);
  // Not one whose file was refused: that is held dedicated until it loads, and a read does not mint it a permanent prefix.
  for (const slug of departmentSlugsWithFiles()) {
    const record = departmentRecord(slug);
    if (record.scope !== "open" && !record.definitionError) registerListed(slug);
  }
  const members = membersByDepartment(context);
  const boards = privateBoards(initDb());
  const rows = forReader(listDepartmentsWithCounts(initDb(), policy?.allowed).filter((row) => includeArchived || !row.archived).map((row) => ({
    ...row,
    ...fields(departmentRecord(row.slug), members.get(row.slug) ?? []),
    ...privacyFields(boards.get(row.slug)),
  })), reader);
  return withProjects(rows, reader);
}

function privacyFields(board: { personalOwner: string | null } | undefined): BoardPrivacyFields {
  if (!board) return {};
  return board.personalOwner == null ? { private: true } : { private: true, personal: true };
}

/** A department exists when it has a registry row, a directory under `org/`, a definition file, or an employee whose `department:` names it. */
function knownDepartment(slug: string, context: Pick<BoardHost, "getConfig">): boolean {
  if (initDb().prepare("SELECT 1 FROM departments WHERE slug = ?").get(slug)) return true;
  if (departmentSlugsWithFiles().includes(slug)) return true;
  // A department may exist only as an employee's `department:` field; the org tree groups it, so its panel must open.
  if ([...orgRegistry(context.getConfig()).values()].some((employee) => employee.department === slug)) return true;
  try {
    return fs.statSync(path.join(resolveHundredfoldHome(), "org", slug)).isDirectory();
  } catch {
    return false;
  }
}

/** Whether `slug` names a department the gateway knows: a well-formed slug that `knownDepartment` accepts. Board sharing asks this so it agrees with the departments API. */
export function isKnownDepartmentSlug(slug: string, context: Pick<BoardHost, "getConfig">): boolean {
  return SLUG.test(slug) && knownDepartment(slug, context);
}

/** What the registry knows of a department; a department with no row yet has no prefix and no Todos. */
function registryFields(row: DepartmentSummary | undefined): Pick<DepartmentDefinitionWire, "prefix" | "todoCount" | "archived" | "archivedAt"> {
  if (!row) return { prefix: null, todoCount: 0, archived: false, archivedAt: null };
  return { prefix: row.prefix, todoCount: row.todoCount, archived: row.archived, archivedAt: row.archivedAt };
}

function definitionWire(slug: string, context: ApiContext): DepartmentDefinitionWire {
  const record = departmentRecord(slug);
  const db = initDb();
  const row = listDepartmentsWithCounts(db).find((candidate) => candidate.slug === slug);
  const extras = record.definition ?? { workdirs: [], skills: [], mcp: [], sharedNotes: [], instructions: "department" as const };
  // Read from disk on every request: a skill changes while the gateway runs, and the panel should say so now.
  const skillProblems = extras.skills.flatMap((skill) => {
    const reason = skillRefusal(path.join(resolveHundredfoldHome(), "skills", skill));
    return reason ? [{ skill, reason }] : [];
  });
  // The built-in `hundredfold` server is always there; any other name must match a configured server.
  const configured = new Set(configuredMcpServerNames(context.getConfig().mcp));
  const mcpProblems = extras.mcp.flatMap((server) =>
    isBuiltinMcpName(server) || configured.has(server) ? [] : [{ server, reason: "no MCP server of that name is configured on this instance" }],
  );
  return {
    slug,
    ...registryFields(row),
    ...fields(record, membersByDepartment(context).get(slug) ?? []),
    ...privacyFields(privateBoards(db).get(slug)),
    workdirs: extras.workdirs,
    skills: extras.skills.filter((skill) => !skillProblems.some((problem) => problem.skill === skill)),
    mcp: extras.mcp.filter((server) => !mcpProblems.some((problem) => problem.server === server)),
    sharedNotes: extras.sharedNotes,
    instructions: extras.instructions,
    spendUsd: departmentSpend(db).get(slug) ?? 0,
    warnings: record.warnings,
    skillProblems,
    mcpProblems,
  };
}

/** Any directory name the registry reads, minus anything that could leave `org/`. */
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const WRITE_STATUS = { not_found: 404, conflict: 409, invalid: 400 } as const;

/**
 * Why a scope change is refused, as the 409 body, or null. An employee the next scan would
 * drop from the roster because of the change (FR-007, FR-026) is named, and the change
 * refused, rather than the employee vanishing. FR-015: a change that would leave a
 * Todo with a holder who may no longer hold it is refused naming them.
 */
function scopeChangeRefusal(slug: string, scope: DepartmentScope | undefined, context: ApiContext): Record<string, unknown> | null {
  if (scope === undefined || scope === departmentRecord(slug).scope) return null;
  const members = droppedByScopeChange(slug, scope, orgRegistry(context.getConfig()).values(), context.getConfig().remote);
  if (members.length > 0) {
    const named = members.map((member) => `${member.name} (${member.reason})`).join("; ");
    return { error: `Making ${slug} ${scope} would drop agent(s) from the roster: ${named}. Change them first`, code: "department-members", members };
  }
  const holders = strandedByScopeChange(slug, scope);
  if (holders.length === 0) return null;
  return { error: strandingMessage(`Making ${slug} ${scope}`, holders), code: "department-boundary", holders };
}

async function patchDepartment(req: HttpRequest, res: ServerResponse, target: DepartmentTarget): Promise<void> {
  const { slug, context } = target;
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return;
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) return badRequest(res, "update body must be a JSON object");
  if ("private" in parsed.body) return patchPrivacy(req, res, target, parsed.body as Record<string, unknown>);
  try {
    const patch = readDepartmentPatch(parsed.body as Record<string, unknown>);
    const refused = scopeChangeRefusal(slug, patch.scope, context);
    if (refused) return json(res, refused, 409);
    writeDepartmentFile(slug, patch);
  } catch (err) {
    if (!(err instanceof DepartmentWriteError)) throw err;
    return json(res, { error: err.message }, WRITE_STATUS[err.code]);
  }
  reloadAfterWrite(context);
  answerDefinition(res, target);
}

/** The department a route is about, and who is asking. */
interface DepartmentTarget {
  slug: string;
  context: ApiContext;
  reader: () => Reader;
}

/** One department in full, as `reader` may have it: naming it is how a session reads a private board's projects. */
function answerDefinition(res: ServerResponse, { slug, context, reader }: DepartmentTarget): void {
  json(res, { department: withProjects([definitionWire(slug, context)], reader(), [slug])[0] });
}

/**
 * Re-scan org/ before answering, through the gateway's own reload, so its employee list
 * and the clients (`org:changed`) see the write now rather than when the watcher catches
 * up, and the response and the next read never trail it. A context without the hook
 * (some tests) re-scans directly.
 */
function reloadAfterWrite(context: ApiContext): void {
  if (context.reloadOrg) context.reloadOrg();
  else refreshOrg(context.getConfig());
}

/** `{ private, confirm }`: whether the department's board is private (private-boards.ts). */
function patchPrivacy(req: HttpRequest, res: ServerResponse, target: DepartmentTarget, body: Record<string, unknown>): void {
  const { slug, context } = target;
  const person = requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken);
  if (refuseNoAccount(res, initDb(), person)) return;
  const actor = operatorActor(person);
  const answer = setBoardPrivacy({ getConfig: () => context.getConfig(), emit: context.emit }, actor, slug, body);
  if (answer.status !== 200) return json(res, answer.body, answer.status);
  answerDefinition(res, target);
}

/**
 * Why archiving needs the operator to say so again, as the 409 body, or null. A department
 * with members or open Todos keeps both — members can still work its Todos, and those Todos
 * stay open and editable — but nothing new can be filed there, so the operator confirms it
 * knowing who and what is left in it.
 */
function archiveConfirmation(slug: string, context: ApiContext): Record<string, unknown> | null {
  const members = membersByDepartment(context).get(slug) ?? [];
  const openTodos = openTodoCount(initDb(), slug);
  if (members.length === 0 && openTodos === 0) return null;
  const left = [
    ...(members.length > 0 ? [`${members.length} member(s) (${members.join(", ")})`] : []),
    ...(openTodos > 0 ? [`${openTodos} open Todo(s)`] : []),
  ].join(" and ");
  return {
    error: `${slug} still has ${left}. They stay as they are, but nothing new can be filed in ${slug} once it is archived. Send confirm: true to archive it anyway`,
    code: "department-archive-confirm",
    members,
    openTodos,
  };
}

/** Why an archive is refused as asked, as the 409 body, or null. */
function archiveRefusal(slug: string, confirmed: boolean, context: ApiContext): Record<string, unknown> | null {
  if (isDepartmentArchived(initDb(), slug)) return null;
  // Archiving registers the department first, which a new name with a colon cannot be.
  if (!canBeDepartment(initDb(), slug)) return { error: new DepartmentNameRefusedError(slug).message, code: "department-name" };
  // Every create that names no department lands in the configured default, so archiving
  // it would refuse them all.
  if (resolveTodoDepartments()?.defaultDepartment === slug) {
    return { error: `${slug} is gateway.todoDepartments.default: change the default before archiving it`, code: "department-default" };
  }
  return confirmed ? null : archiveConfirmation(slug, context);
}

/** The archive body's `confirm`, or null once a 400 has been sent. Empty means no confirmation. */
async function readConfirm(req: HttpRequest, res: ServerResponse): Promise<boolean | null> {
  const parsed = await readJsonBody(req, res, { allowEmpty: true });
  if (!parsed.ok) return null;
  const body = parsed.body ?? {};
  if (typeof body !== "object" || Array.isArray(body)) {
    badRequest(res, "body must be a JSON object");
    return null;
  }
  const { confirm } = body as { confirm?: unknown };
  if (confirm !== undefined && typeof confirm !== "boolean") {
    badRequest(res, "confirm must be a boolean");
    return null;
  }
  return confirm === true;
}

async function archiveDepartment(req: HttpRequest, res: ServerResponse, archived: boolean, target: DepartmentTarget): Promise<void> {
  const { slug, context } = target;
  if (archived && isPersonalBoard(initDb(), slug)) return json(res, personalBoardRefusal("archived"), 409);
  const confirmed = await readConfirm(req, res);
  if (confirmed === null) return;
  const refused = archived ? archiveRefusal(slug, confirmed, context) : null;
  if (refused) return json(res, refused, 409);
  if (setDepartmentArchived(initDb(), slug, archived, resolveCompanyPrefix())) {
    context.emit?.("company:changed", { entity: "department", action: archived ? "archived" : "unarchived", id: slug });
  }
  answerDefinition(res, target);
}

/** POST .../archive and .../unarchive; `false` when the path is neither. */
async function handleArchiveRoutes(req: HttpRequest, res: ServerResponse, { method, pathname }: ParsedRoute, context: ApiContext, reader: () => Reader): Promise<boolean> {
  if (method !== "POST") return false;
  const archive = matchRoute("/api/departments/:slug/archive", pathname);
  const target = archive ?? matchRoute("/api/departments/:slug/unarchive", pathname);
  if (!target) return false;
  if (!SLUG.test(target.slug) || !knownDepartment(target.slug, context) || hiddenBoard(target.slug, reader)) notFound(res);
  else if (!managesBoard(initDb(), reader(), target.slug)) notBoardOwner(res);
  else await archiveDepartment(req, res, archive !== null, { slug: target.slug, context, reader });
  return true;
}

/** Handles the department routes; `false` leaves the request to api.ts. */
export async function handleDepartmentsApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext, reader: () => Reader): Promise<boolean> {
  const { method, pathname } = route;
  if (method === "GET" && pathname === "/api/departments") {
    json(res, { departments: listDepartmentRows(context, { includeArchived: route.url.searchParams.get("includeArchived") === "true", reader: reader() }) });
    return true;
  }
  if (await handleArchiveRoutes(req, res, route, context, reader)) return true;
  return handleDepartmentRoute(req, res, route, context, reader);
}

/** Somebody on a private board who does not own it changes nothing of it, whatever else they own. */
const notBoardOwner = (res: ServerResponse): void => json(res, { error: "Only this private board's owner can change it", code: "not_board_owner" }, 403);

/** A private board the reader is not on is as unknown to them as a department that does not exist, on every route (FR-075). */
function hiddenBoard(slug: string, reader: () => Reader): boolean {
  return !new Visibility(initDb(), reader).mayBeToldOf(slug);
}

/** GET and PATCH /api/departments/:slug; `false` when the path is neither. */
async function handleDepartmentRoute(req: HttpRequest, res: ServerResponse, { method, pathname }: ParsedRoute, context: ApiContext, reader: () => Reader): Promise<boolean> {
  const params = matchRoute("/api/departments/:slug", pathname);
  if (!params || (method !== "GET" && method !== "PATCH")) return false;
  if (!SLUG.test(params.slug) || !knownDepartment(params.slug, context) || hiddenBoard(params.slug, reader)) {
    notFound(res);
    return true;
  }
  if (method === "GET") answerDefinition(res, { slug: params.slug, context, reader });
  else if (!managesBoard(initDb(), reader(), params.slug)) notBoardOwner(res);
  else await patchDepartment(req, res, { slug: params.slug, context, reader });
  return true;
}
