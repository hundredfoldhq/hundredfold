import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import { workItemActor, workItemActorEmployee, type WorkItemCaller } from "./work-item-arming.js";
import { closerOf, hasOperatorLane } from "./work-item-status-lane.js";
import { isOperatorCoordinatorTurn, isOperatorEmployeeTurn } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { isTodoId } from "../work-items/id.js";
import { writeDetail } from "../work-items/origin.js";
import { appendWorkItemEvent, getWorkItem, type UpdateWorkItemInput, type WorkItem } from "../work-items/store.js";
import type { WriteOrigin } from "../work-items/origin.js";
import { projectIdOfTodo } from "../work-items/project-membership.js";
import type { ProjectName } from "./project-events.js";
import { PROJECT_CHANGE_REFUSAL, writeProjectOf, type WriteProject } from "./project-ref-request.js";
import { mayRetagTodo } from "./work-item-standing.js";

/**
 * POST /api/work-items/:id/department  { department: <slug>, includeSubtasks?: boolean, confirm?: boolean }
 *
 * The operator's department move, for the Todo and, when asked, every sub-task
 * beneath it. It is the web edit pen's `department` edit (`PATCH
 * /api/work-items/:id`) with the same writer behind it — the closed-set policy,
 * archived departments, scope and dedicated boundaries, stranded holders — so
 * every refusal is the pen's own. What is added is who may ask and what is told back.
 *
 * `department` also takes a ref (project-ref-request.ts, which splits it before this runs). One into the Todo's own
 * department changes only its project and is open to whoever may change its labels. The answer says `project: {from, to}`.
 *
 * Authority is the operator's alone, as the pen has it: the operator's own
 * surface and remote connector, or a session the operator is talking through
 * right now — the coordinator chat, or an employee the operator has granted
 * `closeTodos` in a web chat the operator opened with it — on a turn the
 * operator's own message started, the standard of `update_work_item
 * { asOperator: true }`. An employee without the grant is refused, scoped ones
 * included, so no employee can export Todos across a scope boundary on its own. A cron run, a
 * delegated or spawned session, a mention, a send from another session and a
 * brief or report landing in the chat are never the operator, whatever the
 * assignee, the Todo's body or a quoted message says.
 *
 * Moving a Todo never renames it: an id keeps the prefix it was created with
 * (`departments.ts`), so there is no old id to redirect and every id in the
 * answer is the one the caller already holds.
 *
 * The Todo asked for is moved first and a refusal of it ends the call. Sub-tasks
 * follow one by one, each through the same writer: one that cannot move is
 * reported with the reason and the rest still move, so the answer says exactly
 * what moved, what was already there and what was refused. Without
 * `includeSubtasks` a root's sub-tasks stay where they are, except across a
 * scoped or dedicated department's boundary, where the store takes the ones in
 * its department along to keep the tree whole; the answer names those too.
 */

export interface DepartmentMoveOptions {
  /** api.ts's work-item caller resolution; undefined once it has answered. */
  resolveCaller: () => WorkItemCaller | undefined;
  /** The pen's write (`commitTodoMetadataPatch` in api.ts). */
  commit: (
    item: WorkItem,
    patch: UpdateWorkItemInput,
    opts: { expectedVersion: number; actor: string; origin?: WriteOrigin; caller: WorkItemCaller; confirmed: boolean },
  ) => { ok: true } | { ok: false; status: number; body: Record<string, unknown> };
  /** api.ts's refusal of a session detached from the Todo; true once answered. */
  refuseDetached: (caller: WorkItemCaller, id: string) => boolean;
  /** A project's id as the answer may name it to this caller (project-events.ts). */
  named: (projectId: string | null, todoId: string) => ProjectName | null;
}

/** Whether the operator is the one asking: their own surface, or a chat turn their message started
 *  (an employee's only when the operator has granted it `closeTodos`, read from the live roster). */
export function operatorIsAsking(caller: WorkItemCaller): boolean {
  if (hasOperatorLane(caller)) return true;
  if (caller.kind !== "session") return false;
  return isOperatorCoordinatorTurn(caller.session) || (closerOf(caller) !== undefined && isOperatorEmployeeTurn(caller.session));
}

function refusalFor(caller: WorkItemCaller, id: string): string {
  const employee = caller.kind === "session" ? caller.session.employee : undefined;
  const who = employee ? `agent "${employee}"` : `session ${caller.callerId ?? "unknown"}`;
  const standard = `moving Todo ${id} to another department is the operator's decision: it works only in a chat the operator opened, on a turn the operator's own message started `
    + `(the coordinator, or an agent the operator has granted closeTodos, in a web chat opened with it)`;
  if (employee && caller.kind === "session" && closerOf(caller) === undefined && isOperatorEmployeeTurn(caller.session)) {
    return `${standard}. ${who} is in such a chat, but it does not hold the closeTodos grant, which is what lets an agent act for the operator: `
      + `the operator grants it with \`closeTodos: true\` on the agent, or can move the Todo themselves`;
  }
  return `${standard}. ${who} is not that: this turn was started by something else (a cron run, a delegation or spawn, a message from another session, `
    + `a brief or a sub-Todo's report), or the agent has no closeTodos grant, so ask the operator to move it, or to say so in a chat of their own`;
}

interface TreeNode { id: string; parent_id: string | null }

/** The Todo and every sub-task beneath it, each parent before its children. */
function treeOf(item: WorkItem): string[] {
  const rows = initDb().prepare("SELECT id, parent_id FROM work_items WHERE root_id = ? ORDER BY depth, rank, created_at, id").all(item.rootId) as TreeNode[];
  const children = new Map<string, string[]>();
  for (const row of rows) if (row.parent_id) children.set(row.parent_id, [...(children.get(row.parent_id) ?? []), row.id]);
  const ordered = [item.id];
  for (let at = 0; at < ordered.length; at++) ordered.push(...(children.get(ordered[at]) ?? []));
  return ordered;
}

/** The ID prefix the department's Todos are given from now on, once the move has registered it. */
function departmentPrefix(department: string): string | null {
  const row = initDb().prepare("SELECT prefix FROM departments WHERE slug = ?").get(department) as { prefix: string } | undefined;
  return row?.prefix ?? null;
}

async function readRequest(req: HttpRequest, res: ServerResponse): Promise<MoveRequest | undefined> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return undefined;
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
    badRequest(res, "request body must be a JSON object");
    return undefined;
  }
  const body = parsed.body as Record<string, unknown>;
  const unsupported = Object.keys(body).filter((key) => key !== "department" && key !== "includeSubtasks" && key !== "confirm");
  if (unsupported.length > 0) return badRequest(res, "request contains unsupported fields: only department, includeSubtasks and confirm"), undefined;
  const department = typeof body.department === "string" ? body.department.trim() : "";
  if (!department) return badRequest(res, "department must be a non-empty string: the slug of the department to move the Todo to"), undefined;
  const notBoolean = ["includeSubtasks", "confirm"].find((key) => body[key] !== undefined && typeof body[key] !== "boolean");
  if (notBoolean) return badRequest(res, `${notBoolean} must be a boolean`), undefined;
  return { department, includeSubtasks: body.includeSubtasks === true, confirmed: body.confirm === true };
}

interface MoveRequest { department: string; includeSubtasks: boolean; confirmed: boolean; projectId?: string | null }
interface MoveRefusal { id: string; title: string; error: unknown; code?: unknown; holders?: unknown }

/** What each Todo of the tree came to, after the moves: the report the caller is answered with. */
function moveReport(requested: WorkItem, tree: string[], before: Map<string, string | null>, request: MoveRequest, refused: MoveRefusal[]) {
  const { department, includeSubtasks } = request;
  const after = tree.map((id) => getWorkItem(id)).filter((item): item is WorkItem => !!item);
  const moved = after.filter((item) => item.department === department && before.get(item.id) !== department)
    .map((item) => ({ id: item.id, title: item.title, from: before.get(item.id) ?? null, to: department }));
  const unchanged = after.filter((item) => before.get(item.id) === department).map((item) => item.id);
  const refusedIds = new Set(refused.map((entry) => entry.id));
  const leftBehind = after.filter((item) => item.department !== department && !refusedIds.has(item.id))
    .map((item) => ({ id: item.id, title: item.title, department: item.department }));
  return {
    id: requested.id,
    department,
    departmentPrefix: departmentPrefix(department),
    includeSubtasks,
    moved,
    unchanged,
    refused,
    leftBehind,
    idsChanged: false,
    note: "Todo ids are never renamed: each keeps the prefix it was created with, so every id above is still the id to use and no alias is needed.",
  };
}

/** The note on a Todo that moved, naming the department it left and who carried the move out for the operator. */
function recordMove(caller: WorkItemCaller, requestedId: string, item: WorkItem, department: string): void {
  const employee = workItemActorEmployee(caller);
  appendWorkItemEvent({
    workItemId: item.id,
    kind: "note",
    actor: workItemActor(caller),
    detail: writeDetail({
      updatedFields: ["department"],
      departmentBefore: item.department,
      department,
      movedAsOperator: true,
      ...(item.id !== requestedId ? { movedWith: requestedId } : {}),
      ...(employee ? { actorEmployee: employee } : {}),
    }, caller.origin),
    versionEffect: "companion",
  });
}

/**
 * What a move writes to one Todo of the tree, or undefined for nothing. The project a ref named is the requested Todo's
 * alone; a sub-task an earlier move took along (a scoped boundary) is already there.
 */
function movePatch(item: WorkItem, isRequested: boolean, { department, projectId }: MoveRequest): UpdateWorkItemInput | undefined {
  const project = isRequested && projectId !== undefined ? { projectId } : {};
  if (item.department !== department) return { department, ...project };
  return "projectId" in project ? project : undefined;
}

function moveStep(id: string, requestedId: string, request: MoveRequest): { item: WorkItem; patch: UpdateWorkItemInput } | undefined {
  const item = getWorkItem(id);
  const patch = item && movePatch(item, id === requestedId, request);
  return item && patch ? { item, patch } : undefined;
}

/** Move the Todo asked for and, when asked, each sub-task, parents first. A refusal of the Todo asked for is returned as the answer. */
function moveTree(
  options: DepartmentMoveOptions,
  caller: WorkItemCaller,
  requested: WorkItem,
  tree: string[],
  request: MoveRequest,
): { answer: { status: number; body: Record<string, unknown> } } | { refused: MoveRefusal[] } {
  const actor = workItemActor(caller);
  const refused: MoveRefusal[] = [];
  for (const id of request.includeSubtasks ? tree : [tree[0]]) {
    const step = moveStep(id, requested.id, request);
    if (!step) continue;
    const { item, patch } = step;
    const written = options.commit(item, patch, { expectedVersion: item.version, actor, caller, confirmed: request.confirmed, ...(caller.origin ? { origin: caller.origin } : {}) });
    if (!written.ok) {
      // The Todo asked for is the point of the call: its refusal is the answer, as the pen would give it.
      if (id === requested.id) return { answer: { status: written.status, body: written.body } };
      refused.push({ id, title: item.title, error: written.body.error, code: written.body.code, ...(written.body.holders ? { holders: written.body.holders } : {}) });
      continue;
    }
    if (patch.department !== undefined) recordMove(caller, requested.id, item, request.department);
  }
  return { refused };
}

/**
 * Who may ask. A ref into the Todo's own department changes only its project, which is open to whoever may change its
 * labels; every other move is the operator's. True once refused.
 */
function refusedMover(res: ServerResponse, caller: WorkItemCaller, requested: WorkItem, filed: WriteProject | undefined, options: DepartmentMoveOptions): boolean {
  if (operatorIsAsking(caller)) return false;
  if (!filed || filed.department !== requested.department) return json(res, { error: refusalFor(caller, requested.id) }, 403), true;
  if (!mayRetagTodo(caller, requested)) return json(res, { error: PROJECT_CHANGE_REFUSAL }, 403), true;
  return options.refuseDetached(caller, requested.id);
}

/** The move asked for, once the caller may make it; undefined once it has been refused. */
async function allowedRequest(req: HttpRequest, res: ServerResponse, caller: WorkItemCaller, requested: WorkItem, options: DepartmentMoveOptions): Promise<MoveRequest | undefined> {
  const filed = writeProjectOf(req);
  if (refusedMover(res, caller, requested, filed, options)) return undefined;
  const read = await readRequest(req, res);
  if (!read) return undefined;
  // Taking sub-tasks along moves their own departments, which is the operator's whatever the ref.
  if (read.includeSubtasks && !operatorIsAsking(caller)) return void json(res, { error: refusalFor(caller, requested.id) }, 403);
  return { ...read, ...(filed ? { projectId: filed.projectId } : {}) };
}

export async function handleDepartmentMoveApi(
  req: HttpRequest,
  res: ServerResponse,
  route: ParsedRoute,
  options: DepartmentMoveOptions,
): Promise<boolean> {
  const params = route.method === "POST" ? matchRoute("/api/work-items/:id/department", route.pathname) : null;
  if (!params) return false;
  const caller = options.resolveCaller();
  if (!caller) return true;
  if (!isTodoId(params.id)) return badRequest(res, "Invalid Todo ID; expected <AAA>-N with a positive safe-integer suffix"), true;
  // An unknown Todo answers 404 to everyone, ahead of the refusal, so the 403 never tells a Todo that exists from one that does not.
  const requested = getWorkItem(params.id);
  if (!requested) return notFound(res), true;
  const request = await allowedRequest(req, res, caller, requested, options);
  if (!request) return true;

  const tree = treeOf(requested);
  const before = new Map(tree.map((id) => [id, getWorkItem(id)?.department ?? null]));
  const projectBefore = projectIdOfTodo(initDb(), requested.id);
  const outcome = moveTree(options, caller, requested, tree, request);
  if ("answer" in outcome) return json(res, outcome.answer.body, outcome.answer.status), true;
  const project = {
    from: options.named(projectBefore, requested.id),
    to: options.named(projectIdOfTodo(initDb(), requested.id), requested.id),
  };
  json(res, { ...moveReport(requested, tree, before, request, outcome.refused), project });
  return true;
}
