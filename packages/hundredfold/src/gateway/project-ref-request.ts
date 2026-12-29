import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import type { Visibility } from "../calendar/privacy/readable.js";
import { initDb } from "../shared/db.js";
import { stripControlChars } from "../shared/sanitize.js";
import type { MatchFilter } from "../work-items/list-match-filters.js";
import { ProjectError, type Project } from "../work-items/project-model.js";
import { namedProjectId, readProjectRef, type ProjectRefTarget } from "../work-items/project-ref.js";
import { peekJsonObject, setPeekedBody } from "./department-scope/body.js";
import { resolveScopedCaller } from "./department-scope/caller.js";
import { hasDuplicateTopLevelObjectKeys, peekedBody } from "./http-helpers.js";
import { departmentProjects } from "./project-wire.js";
import { badRequest, json, matchRoute, type ParsedRoute } from "./route-helpers.js";
import type { CallerIdentity } from "./session-comm-guards.js";

/**
 * The one place a request's ref — `<department>`, `<department>:<project slug>` or `<department>:-` — is split
 * (specs/018-todo-projects/contracts/http.md). It runs before every gate: private boards, department scope and the
 * router of a board member's agent. A write's body keeps a plain department, and a list's URL loses its refs; the
 * project is held beside the request, where no client can put one, and nothing after this parses a ref.
 */

/** Whether the caller may read a department: a ref into one they may not read is as unknown. */
export type MayRead = (department: string) => boolean;

/**
 * A gateway caller's: a private board's members read it, and a session scoped to a department reads that one alone.
 * Undefined for a session that has lost its department binding: the scope gate refuses it whatever it asks, so none of
 * its refs is read.
 */
export function mayReadAs(visibility: Visibility, caller: CallerIdentity): MayRead | undefined {
  const scoped = resolveScopedCaller(caller);
  if (scoped?.lost) return undefined;
  return (department) => (!scoped || department === scoped.department) && visibility.canReadBoard(department);
}

/** What a write's ref said, beside the plain department left in its body. */
export interface WriteProject {
  department: string;
  /** null: `<department>:-`, explicitly no project. */
  projectId: string | null;
  project: Project | null;
}

/** What a list's refs said, beside what is left of its URL. */
export interface ListProjects {
  /** Project conditions, ANDed with the list's others. */
  match: MatchFilter[];
  /** The departments `department` and `is.project` name, for the private boards (spec 013). */
  boards: string[];
  /** How many refs of `is.project` and `not.project` did not resolve or may not be read. */
  unavailable: number;
}

const writes = new WeakMap<HttpRequest, WriteProject>();
const seriesAsked = new WeakMap<URL, WriteProject>();
const lists = new WeakMap<URL, ListProjects>();

export const writeProjectOf = (req: HttpRequest): WriteProject | undefined => writes.get(req);
export const listProjectsOf = (url: URL): ListProjects | undefined => lists.get(url);
/** What the ref in `board` of a list of repeating Todos asked for, when it named a project or `<department>:-`. */
export const seriesProjectAsked = (url: URL): WriteProject | undefined => seriesAsked.get(url);

/**
 * The one answer for an unknown project, an unknown department and a department the caller may not read, so the three
 * cannot drift. Only a department that is not private and that the caller may read has its projects listed with it:
 * a session is marked by successful answers alone, so a refusal never carries private content.
 */
export function projectUnknown(res: ServerResponse, ref: string, mayRead: MayRead): void {
  const colon = ref.lastIndexOf(":");
  const projects = colon < 0 ? undefined : openDepartmentProjects(ref.slice(0, colon), mayRead);
  json(res, { error: `No project ${ref}. List the department to see its projects`, code: "project_unknown", ...(projects ? { projects } : {}) }, 400);
}

function openDepartmentProjects(department: string, mayRead: MayRead) {
  const db = initDb();
  const registered = db.prepare("SELECT 1 FROM departments WHERE slug = ?").get(department) !== undefined;
  const isPrivate = db.prepare("SELECT 1 FROM board_privacy WHERE department = ? AND private = 1").get(department) !== undefined;
  return registered && !isPrivate && mayRead(department) ? departmentProjects(department) : undefined;
}

/** A ref as the caller may use it; undefined when it is to be refused as unknown. */
function resolve(text: string, mayRead: MayRead): ProjectRefTarget | undefined {
  const target = readProjectRef(initDb(), text);
  if (!target || target.project === "unnamed") return target;
  return mayRead(target.department) ? target : undefined;
}

function writeProject(target: ProjectRefTarget): WriteProject | undefined {
  const projectId = namedProjectId(target);
  if (projectId === undefined) return undefined;
  return { department: target.department, projectId, project: typeof target.project === "string" ? null : target.project };
}

/**
 * Split the ref in a body's `field`, leaving the plain department there. False once refused. A body that repeats a key
 * is left as it came: rewriting it would hide the repeat from the route that refuses it.
 */
async function splitBody(
  req: HttpRequest, res: ServerResponse, mayRead: MayRead, body: Record<string, unknown>, field: "department" | "board" = "department",
): Promise<boolean> {
  const given = body[field];
  const text = typeof given === "string" ? given.trim() : "";
  if (!text.includes(":") || hasDuplicateTopLevelObjectKeys(peekedBody(req) ?? "")) return true;
  const target = resolve(text, mayRead);
  if (!target) {
    projectUnknown(res, text, mayRead);
    return false;
  }
  const project = writeProject(target);
  if (project) {
    writes.set(req, project);
    setPeekedBody(req, { ...body, [field]: target.department });
  }
  return true;
}

const BODY_ROUTES: ReadonlyArray<readonly [method: string, route: string]> = [
  ["POST", "/api/work-items"],
  ["PATCH", "/api/work-items/:id"],
  ["POST", "/api/work-items/:id/department"],
];

/** A create's body had no cap of its own, so reading it here must not give it a small one. */
const CREATE_PEEK_MAX_BYTES = 64 * 1024 * 1024;

async function splitWrite(req: HttpRequest, res: ServerResponse, route: ParsedRoute, reader: () => MayRead | undefined): Promise<boolean> {
  if (!BODY_ROUTES.some(([method, pattern]) => method === route.method && matchRoute(pattern, route.pathname) !== null)) return true;
  const mayRead = reader();
  if (!mayRead) return true;
  const body = await peekJsonObject(req, res, route.pathname === "/api/work-items" ? CREATE_PEEK_MAX_BYTES : undefined);
  if (body === null) return false;
  if (!body) return true;
  // The edit and the move refuse a field they do not take by themselves; a create takes what it knows and no `project`.
  if (route.pathname === "/api/work-items" && body.project !== undefined) {
    badRequest(res, "Unsupported field: project. Name it in department, as <department>:<project>");
    return false;
  }
  return splitBody(req, res, mayRead, body);
}

const FILTER_PARAMS = ["is.project", "not.project"] as const;
const MAX_REFS = 50;

/** The refs of one filter param that resolve, or why the param is unusable. */
function filterRefs(url: URL, name: string, mayRead: MayRead): { refs: string[]; boards: string[]; unavailable: number } | string {
  const given = [...new Set(url.searchParams.getAll(name).map((value) => stripControlChars(value).trim()))];
  if (given.includes("")) return `${name} must not be empty`;
  if (given.length > MAX_REFS) return `${name} takes at most ${MAX_REFS} values`;
  const refs: string[] = [];
  const boards: string[] = [];
  let unavailable = 0;
  for (const text of given) {
    const target = resolve(text, mayRead);
    // A department's own name is no project: the filter's values are projects and `<department>:-`.
    if (!target || target.project === "unnamed") unavailable += 1;
    else {
      refs.push(text);
      boards.push(target.department);
    }
  }
  return { refs, boards, unavailable };
}

/** `is.project` and `not.project`: a ref that does not resolve matches nothing, so a kept link still shows the rest. */
function splitFilters(res: ServerResponse, url: URL, mayRead: MayRead, into: ListProjects): boolean {
  for (const name of FILTER_PARAMS) {
    if (!url.searchParams.has(name)) continue;
    const read = filterRefs(url, name, mayRead);
    if (typeof read === "string") {
      badRequest(res, read);
      return false;
    }
    const not = name === "not.project";
    into.match.push({ field: "project", values: read.refs, not });
    into.unavailable += read.unavailable;
    if (!not) into.boards.push(...read.boards);
    url.searchParams.delete(name);
  }
  return true;
}

/** A project ref in `department` is that project's Todos through their root, so sub-Todos elsewhere stay in. */
function splitDepartment(res: ServerResponse, url: URL, mayRead: MayRead, into: ListProjects): boolean {
  const text = stripControlChars(url.searchParams.get("department") ?? "").trim();
  if (!text.includes(":")) return true;
  const target = resolve(text, mayRead);
  if (!target) {
    projectUnknown(res, text, mayRead);
    return false;
  }
  if (target.project === "unnamed") return true;
  url.searchParams.delete("department");
  into.match.push({ field: "project", values: [text], not: false });
  into.boards.push(target.department);
  return true;
}

/** A list or search URL, on the routes and for the routers that take refs in one. False once refused. */
export function splitProjectQuery(res: ServerResponse, url: URL, mayRead: MayRead): boolean {
  if (!url.searchParams.has("department") && !FILTER_PARAMS.some((name) => url.searchParams.has(name))) return true;
  const into: ListProjects = { match: [], boards: [], unavailable: 0 };
  if (!splitDepartment(res, url, mayRead, into) || !splitFilters(res, url, mayRead, into)) return false;
  if (into.match.length > 0) lists.set(url, into);
  return true;
}

const LIST_ROUTES = new Set(["/api/work-items", "/api/search/work-items"]);

const SERIES_WRITES: ReadonlyArray<readonly [method: string, route: string]> = [
  ["POST", "/api/calendar/series"],
  ["PATCH", "/api/calendar/series/:id"],
];

/** A calendar route's own body cap (calendar/request.ts), so reading the body here changes nothing about it. */
const SERIES_PEEK_MAX_BYTES = 64 * 1024;

/** `board` of the list of repeating Todos. False once refused. */
function splitSeriesList(res: ServerResponse, url: URL, mayRead: MayRead): boolean {
  const text = stripControlChars(url.searchParams.get("board") ?? "").trim();
  if (!text.includes(":")) return true;
  const target = resolve(text, mayRead);
  if (!target) {
    projectUnknown(res, text, mayRead);
    return false;
  }
  const project = writeProject(target);
  if (project) {
    seriesAsked.set(url, project);
    url.searchParams.set("board", target.department);
  }
  return true;
}

/**
 * The repeating Todo routes, which take a ref in `board` ahead of their own check of it: the gateway's and a board
 * member's alike. True once answered.
 */
export async function splitSeriesRefs(req: HttpRequest, res: ServerResponse, route: ParsedRoute, reader: () => MayRead | undefined): Promise<boolean> {
  const list = route.method === "GET" && route.pathname === "/api/calendar/series";
  if (!list && !SERIES_WRITES.some(([method, pattern]) => method === route.method && matchRoute(pattern, route.pathname) !== null)) return false;
  const mayRead = reader();
  if (!mayRead) return false;
  if (list) return !splitSeriesList(res, route.url, mayRead);
  const body = await peekJsonObject(req, res, SERIES_PEEK_MAX_BYTES);
  if (body === null) return true;
  return !!body && !await splitBody(req, res, mayRead, body, "board");
}

/** The gateway's own routes that take a ref. True once answered. */
export async function splitProjectRefs(req: HttpRequest, res: ServerResponse, route: ParsedRoute, reader: () => MayRead | undefined): Promise<boolean> {
  if (route.pathname.startsWith("/api/calendar/series")) return splitSeriesRefs(req, res, route, reader);
  if (route.method !== "GET") return !await splitWrite(req, res, route, reader);
  const mayRead = LIST_ROUTES.has(route.pathname) ? reader() : undefined;
  return !!mayRead && !splitProjectQuery(res, route.url, mayRead);
}

/** The department a ref that resolves to nothing names: all before its last colon, or the whole text without one. */
function departmentNamed(ref: string): string {
  const colon = ref.lastIndexOf(":");
  return colon < 0 ? ref : ref.slice(0, colon);
}

/**
 * The ref a board member's routes and a member's agent take, held beside the request. False once refused. `board`
 * narrows the refs to one department: a ref into any other answers as `elsewhere`.
 */
export function splitMemberRef(req: HttpRequest, res: ServerResponse, ref: string, mayRead: MayRead, board?: { department: string; elsewhere: () => void }): { department: string } | undefined {
  const target = resolve(ref, mayRead);
  if (board && (target?.department ?? departmentNamed(ref)) !== board.department) {
    board.elsewhere();
    return undefined;
  }
  if (!target) {
    projectUnknown(res, ref, mayRead);
    return undefined;
  }
  const project = writeProject(target);
  if (project) writes.set(req, project);
  return { department: target.department };
}

export const PROJECT_CHANGE_REFUSAL = "changing a Todo's project requires the operator, the item creator, or the assignee";

/**
 * Put what a ref said into an edit. True when it changes the project alone: a ref into the Todo's own department is no
 * department move, and needs the rights to change its labels. The department stays in the edit, where it writes
 * nothing, so that a retried move is the same request by its idempotency key after it has landed.
 */
export function applyRefToEdit(filed: WriteProject | undefined, item: { department: string | null }, patch: { projectId?: string | null }): boolean {
  if (!filed) return false;
  patch.projectId = filed.projectId;
  return filed.department === item.department;
}

const PROJECT_STATUS: Readonly<Record<ProjectError["code"], number>> = {
  project_invalid_name: 400,
  project_invalid_description: 400,
  project_name_taken: 409,
  project_has_open_todos: 409,
  project_not_found: 404,
  project_unknown: 400,
  project_archived: 409,
  project_on_subtask: 400,
  todo_not_found: 404,
};

/** A store refusal as the contract answers it; undefined for any other error. */
export function projectErrorAnswer(err: unknown): { status: number; body: Record<string, unknown> } | undefined {
  if (!(err instanceof ProjectError)) return undefined;
  const status = PROJECT_STATUS[err.code];
  if (status === 404) return { status, body: { error: "Not found" } };
  return { status, body: { error: err.message, code: err.code, ...(err.openTodos === undefined ? {} : { openTodos: err.openTodos }) } };
}
