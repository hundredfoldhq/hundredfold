import { listProjectsOf, splitMemberRef, writeProjectOf } from "../gateway/project-ref-request.js";
import { departmentProjects, projectWire } from "../gateway/project-wire.js";
import { archiveFromBody, createFromBody, unarchiveFromBody, updateFromBody, type ProjectAnswer } from "../gateway/project-writes.js";
import { readJsonBody } from "../gateway/http-helpers.js";
import { badRequest, json, notFound } from "../gateway/route-helpers.js";
import { initDb } from "../shared/db.js";
import { withDateOnly } from "../calendar/precision.js";
import { holdLiveSignalsUntilCommit } from "../work-items/live-events.js";
import { findProject } from "../work-items/project-model.js";
import { setWorkItemProject } from "../work-items/project-membership.js";
import { listProjects } from "../work-items/projects.js";
import { getWorkItem } from "../work-items/store.js";
import { assertWritableTodo, grantedBoard, grantedTodo, requireBoardRole, requireRole } from "./member-access.js";
import type { MemberRouteContext } from "./member-context.js";
import { BODY_MAX_BYTES, readObject, refuseUnsupported } from "./member-input.js";
import { memberWorkItem, viewerOf } from "./member-serialise.js";
import { actorOf, announce, answerWriteError, writersOfMember } from "./member-writes.js";

/**
 * Projects on a board member's routes (specs/018-todo-projects/contracts/http.md): any member lists those of the boards
 * they hold, a board's owner manages them, and whoever may edit a Todo files it in one of its board's.
 */

/** `GET /api/member/projects?department=&includeArchived=`: the projects of the boards the member holds. */
export function listMemberProjects(ctx: MemberRouteContext): void {
  const viewer = viewerOf(ctx);
  const department = ctx.route.url.searchParams.get("department")?.trim() || undefined;
  const includeArchived = ctx.route.url.searchParams.get("includeArchived") === "true";
  const projects = listProjects({ department, includeArchived }).filter((project) => viewer.holdsBoard(project.department));
  json(ctx.res, { projects: projects.map(projectWire) });
}

/** A write's body; empty for an un-archive, which says nothing. */
async function readProjectBody(ctx: MemberRouteContext): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(ctx.req, ctx.res, { allowEmpty: true, maxBytes: BODY_MAX_BYTES });
  if (!parsed.ok) return undefined;
  const body = parsed.body ?? {};
  if (typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  badRequest(ctx.res, "request body must be a JSON object");
  return undefined;
}

/** 404 for a board the member does not hold, then the owner role. False once refused. */
function ownsAsMember(ctx: MemberRouteContext, department: string | undefined): boolean {
  const grant = grantedBoard(ctx, department);
  if (!grant) return false;
  if (viewerOf(ctx).holdsBoard(grant.department)) return requireRole(ctx, grant, "owner");
  notFound(ctx.res);
  return false;
}

/** One project write on a board: its owner's, asked before the body is read and again once it is in. */
async function answerWrite(ctx: MemberRouteContext, department: string | undefined, write: (body: Record<string, unknown>) => ProjectAnswer): Promise<void> {
  if (!ownsAsMember(ctx, department)) return;
  const body = await readProjectBody(ctx);
  // The role may have been lowered while the body was arriving.
  if (!body || !ownsAsMember(ctx, department)) return;
  const answer = write(body);
  json(ctx.res, answer.body, answer.status);
}

/** `POST /api/member/boards/:department/projects`: the board's owner. */
export async function createMemberProject(ctx: MemberRouteContext): Promise<void> {
  const department = ctx.params.department;
  await answerWrite(ctx, department, (body) => createFromBody(ctx.deps.emit, department!, body, actorOf(ctx), writersOfMember(ctx)));
}

/** A write to a project by id: a project that is not there is a 404, as one of a board the member does not hold is. */
const ownerOfProject = (write: typeof updateFromBody) => async (ctx: MemberRouteContext): Promise<void> => {
  const project = findProject(initDb(), ctx.params.id ?? "");
  if (!project) return notFound(ctx.res);
  await answerWrite(ctx, project.department, (body) => write(ctx.deps.emit, project.id, body, writersOfMember(ctx)));
};

export const patchMemberProject = ownerOfProject(updateFromBody);
export const archiveMemberProject = ownerOfProject(archiveFromBody);
export const unarchiveMemberProject = ownerOfProject(unarchiveFromBody);

/**
 * The ref a member's write names, held to one board: a ref into any other is a 404, as that board's Todos are. False
 * once refused.
 */
export function takeBoardRef(ctx: MemberRouteContext, ref: unknown, board: string): boolean {
  if (typeof ref !== "string" || !ref.trim()) {
    badRequest(ctx.res, "a ref is <department>, <department>:<project> or <department>:- for no project");
    return false;
  }
  return splitMemberRef(ctx.req, ctx.res, ref.trim(), (department) => department === board, { department: board, elsewhere: () => notFound(ctx.res) }) !== undefined;
}

/** `PUT /api/member/todos/:id/project { project: <ref> }`: whoever may edit the Todo, within its board. */
export async function setMemberTodoProject(ctx: MemberRouteContext): Promise<void> {
  const granted = grantedTodo(ctx, ctx.params.id);
  if (!granted || !requireBoardRole(ctx, granted, "collaborator")) return;
  const body = await readObject(ctx);
  if (!body || refuseUnsupported(ctx, body, new Set(["project"])) || !takeBoardRef(ctx, body.project, granted.board!)) return;
  const filed = writeProjectOf(ctx.req);
  if (!filed) return badRequest(ctx.res, "project names one: <department>:<project>, or <department>:- for none");
  const { id } = granted.item;
  const db = initDb();
  try {
    const { changed } = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      assertWritableTodo(db, ctx.principal.userId, id);
      return setWorkItemProject(id, filed.projectId, actorOf(ctx));
    }).immediate());
    if (changed) announce(ctx, id, "metadata-updated", true);
    json(ctx.res, { workItem: memberWorkItem(withDateOnly(db, getWorkItem(id)!), viewerOf(ctx)) });
  } catch (err) {
    if (!answerWriteError(ctx, err)) throw err;
  }
}

/**
 * What a member's list, or their agent's, says of projects beside its page: the refs that are not available, and the
 * projects of the one department it lists.
 */
export function memberProjectFields(url: URL, department: string | undefined): Record<string, unknown> {
  const unavailable = listProjectsOf(url)?.unavailable ?? 0;
  return { ...(unavailable > 0 ? { unavailable } : {}), ...(department ? { projects: departmentProjects(department) } : {}) };
}
