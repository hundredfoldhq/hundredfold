import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { requestPerson } from "../accounts/request-account.js";
import type { TextWriters } from "../notes/human/authors.js";
import { ownsBoard } from "../calendar/privacy/board-move.js";
import { privateBoards, type Visibility } from "../calendar/privacy/readable.js";
import { initDb } from "../shared/db.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { findProject } from "../work-items/project-model.js";
import { listProjects } from "../work-items/projects.js";
import type { ApiContext } from "./api.js";
import { readJsonBody } from "./http-helpers.js";
import { operatorActor } from "./private-boards.js";
import { projectWire } from "./project-wire.js";
import { archiveFromBody, createFromBody, unarchiveFromBody, updateFromBody, type ProjectAnswer } from "./project-writes.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import { writersOfRequest } from "./starter.js";

/**
 * The project routes (specs/018-todo-projects/contracts/http.md).
 *
 *   GET   /api/projects?department=&includeArchived=  any caller, narrowed to what they may read
 *   POST  /api/departments/:slug/projects             operator; a private board's owner on it
 *   PATCH /api/projects/:id                           the same
 *   POST  /api/projects/:id/archive, …/unarchive      the same
 *
 * The writes are operator-only (control-plane-routes.ts), so no session reaches them.
 */

/**
 * The listing, narrowed to its reader. A private department's projects are left out of one that names no department,
 * as its Todos are (FR-073), so a session is marked only by asking. `only` is a scoped session's own department.
 */
export function projectList(visibility: Visibility, url: URL, only?: string): { projects: Array<ReturnType<typeof projectWire>> } {
  const department = url.searchParams.get("department")?.trim() || undefined;
  const hidden = new Set(visibility.hiddenBoards(new Set(department ? [department] : [])));
  const projects = listProjects({ department, includeArchived: url.searchParams.get("includeArchived") === "true" })
    .filter((project) => !hidden.has(project.department) && (only === undefined || project.department === only));
  return { projects: projects.map(projectWire) };
}

export interface ProjectsApiDeps {
  context: ApiContext;
  visibility: () => Visibility;
}

type Run = (department: string, body: Record<string, unknown>, createdBy: string, writers: TextWriters) => ProjectAnswer;

interface WriteTarget {
  /** The department the write is about, or undefined when there is none. */
  department: () => string | undefined;
  run: Run;
}

/** Registered already: making a project must never register a typed name as a department of its own. */
const registered = (slug: string) => initDb().prepare("SELECT slug FROM departments WHERE slug = ?").pluck().get(slug) as string | undefined;

const BY_ID = [
  ["PATCH", "/api/projects/:id", updateFromBody],
  ["POST", "/api/projects/:id/archive", archiveFromBody],
  ["POST", "/api/projects/:id/unarchive", unarchiveFromBody],
] as const;

function writeTarget(method: string, pathname: string, emit: ApiContext["emit"]): WriteTarget | undefined {
  const create = method === "POST" ? matchRoute("/api/departments/:slug/projects", pathname) : null;
  if (create) return { department: () => registered(create.slug!), run: (department, body, createdBy, writers) => createFromBody(emit, department, body, createdBy, writers) };
  for (const [verb, route, write] of BY_ID) {
    const id = verb === method ? matchRoute(route, pathname)?.id : undefined;
    if (id !== undefined) return { department: () => findProject(initDb(), id)?.department, run: (_department, body, _createdBy, writers) => write(emit, id, body, writers) };
  }
  return undefined;
}

async function readBody(req: HttpRequest, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(req, res, { allowEmpty: true, maxBytes: 64 * 1024 });
  if (!parsed.ok) return undefined;
  const body = parsed.body ?? {};
  if (typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  badRequest(res, "request body must be a JSON object");
  return undefined;
}

/** On a private board projects are its owner's to manage, as its privacy setting is (spec 013). */
function refusedAsNotOwner(res: ServerResponse, department: string, slots: readonly string[]): boolean {
  const board = privateBoards(initDb()).get(department);
  if (!board || ownsBoard(initDb(), slots, board)) return false;
  json(res, { error: "Only this private board's owner can change its projects", code: "not_board_owner" }, 403);
  return true;
}

export async function handleProjectsApi(req: HttpRequest, res: ServerResponse, { method, pathname, url }: ParsedRoute, deps: ProjectsApiDeps): Promise<boolean> {
  if (method === "GET" && pathname === "/api/projects") return json(res, projectList(deps.visibility(), url)), true;
  const { context } = deps;
  const target = writeTarget(method, pathname, context.emit);
  if (!target) return false;
  const department = target.department();
  if (department === undefined || !deps.visibility().canReadBoard(department)) return notFound(res), true;
  const person = requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken);
  const actor = operatorActor(person);
  if (refusedAsNotOwner(res, department, actor.slots)) return true;
  const body = await readBody(req, res);
  if (!body) return true;
  const answer = target.run(department, body, actor.by, writersOfRequest(req, context));
  json(res, answer.body, answer.status);
  return true;
}
