import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import { workItemActor, type WorkItemCaller } from "./work-item-arming.js";
import { refuseDetachedCaller } from "./detached-caller.js";
import { authorizeAssignOverSubTasks, authorizeWorkItemOwnerManagerOrRoot } from "./work-item-authority.js";
import { isTodoId } from "../work-items/id.js";
import { DepartmentBoundaryError } from "../work-items/department-scope.js";
import { DepartmentArchivedError } from "../work-items/department-archive.js";
import { ReparentSessionDetachedError } from "../work-items/todo-detachments-schema.js";
import { ReparentError, reparentWorkItem } from "../work-items/reparent.js";
import { boardOfTodo } from "../work-items/board-of.js";
import type { BoardMove, BoardMoveRefusal } from "../calendar/privacy/board-move.js";
import { getSession } from "../sessions/registry.js";
import { listWorkItemEvents } from "../work-items/event-log.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";

/**
 * PUT /api/work-items/:id/parent  { parentId: <Todo id> | null, confirm?: boolean }
 *
 * Make a Todo a sub-task of another, or detach it to a root; its own sub-tasks
 * move with it. The caller needs the standing that assigns a Todo (its owner,
 * the owner of a Todo above it, a manager over the owner, the org root, the
 * operator) over the Todo itself, and over the new parent when there is one:
 * hanging work under a Todo hands its owner that work's review. Two attaches
 * need only one end, so an employee's detach can be undone without the operator:
 * the employee who detached a Todo putting it back under the parent it left, and
 * that parent's owner taking back an unassigned Todo detached from it. A Todo the
 * operator detached, or that was never under the parent, needs both ends.
 *
 * The board is the root's, so a re-parent can change it: that is held to the
 * board-change rule (calendar/privacy/board-move.ts).
 */

export interface ReparentApiOptions {
  /** api.ts's work-item caller resolution; undefined once it has answered. */
  resolveCaller: () => WorkItemCaller | undefined;
  /** The board-change rule for a move the reparent would make. */
  boardMove: (caller: WorkItemCaller, move: BoardMove, confirmed: boolean) => BoardMoveRefusal | undefined;
  /** Whether the caller may read a board: a move onto one they may not would take the Todo out of their sight. */
  canReadBoard: (board: string) => boolean;
  /** Tell the live surfaces these Todos' projections changed. */
  emitProjection: (id: string, fromDepartment?: string | null, fromRootId?: string) => void;
}

interface ParentRequest { parentId: string | null; confirmed: boolean }

/** The new parent a body names: a Todo id, or null for none. Answers 400 itself. */
async function readParentId(req: HttpRequest, res: ServerResponse): Promise<ParentRequest | undefined> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return undefined;
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
    badRequest(res, "request body must be a JSON object");
    return undefined;
  }
  const { parentId: requested, confirm } = parsed.body as Record<string, unknown>;
  if (confirm !== undefined && typeof confirm !== "boolean") {
    badRequest(res, "confirm must be a boolean");
    return undefined;
  }
  if (requested === null) return { parentId: null, confirmed: confirm === true };
  if (typeof requested === "string" && isTodoId(requested.trim())) return { parentId: requested.trim(), confirmed: confirm === true };
  badRequest(res, "parentId is required: a Todo id to make this a sub-Todo of it, or null to detach it to a root");
  return undefined;
}

function refuse(res: ServerResponse, err: unknown): void {
  if (err instanceof ReparentError) return json(res, { error: err.message }, err.code === "not_found" ? 404 : err.code === "conflict" ? 409 : 400);
  if (err instanceof ReparentSessionDetachedError) return json(res, { error: err.message, code: err.code, workItemId: err.workItemId, sessionId: err.sessionId }, 409);
  if (err instanceof DepartmentBoundaryError) return json(res, { error: err.message, code: err.code, holders: err.holders }, 409);
  if (err instanceof DepartmentArchivedError) return json(res, { error: err.message, code: "todo_department_archived", department: err.department }, 409);
  throw err;
}

/** Where an orphaned Todo came from and who cut it loose: its latest detach, if it has no parent now. */
function lastDetach(item: WorkItem): { from: string; actor: string | null } | undefined {
  if (item.parentId !== null) return undefined;
  for (const event of [...listWorkItemEvents(item.id)].reverse()) {
    const moved = (event.detail as { reparented?: { from?: unknown; to?: unknown } } | null | undefined)?.reparented;
    if (!moved || !("to" in moved) || moved.to !== null) continue;
    return typeof moved.from === "string" ? { from: moved.from, actor: event.actor } : undefined;
  }
  return undefined;
}

/** The employee behind a recorded `session:<id>` actor; undefined for the operator or a session that is gone. */
function detacherEmployee(actor: string | null): string | undefined {
  const id = actor?.startsWith("session:") ? actor.slice("session:".length) : undefined;
  return id ? getSession(id)?.employee ?? undefined : undefined;
}

type Standing = ReturnType<typeof authorizeWorkItemOwnerManagerOrRoot>;

/** The employee who last detached `item` from exactly `parentId`, if it has no parent since. */
function detachedFromBy(item: WorkItem, parentId: string): string | undefined {
  const detach = lastDetach(item);
  return detach?.from === parentId ? detacherEmployee(detach.actor) : undefined;
}

/**
 * The two attaches that need standing over one end only, both undoing a detach
 * the operator did not make: the employee who detached a Todo putting it back
 * under the parent it left, and that parent's owner taking back an unassigned Todo
 * that was detached from it (who must also be able to hold what sits below it).
 * Undefined when neither applies; a refusal says which standing is missing.
 */
function oneEndAttach(caller: WorkItemCaller, item: WorkItem, parent: WorkItem, overItem: Standing, overParent: Standing): Standing | undefined {
  const detacher = detachedFromBy(item, parent.id);
  if (!detacher) return undefined;
  if (overItem.ok && caller.kind === "session" && caller.session.employee === detacher) return overItem;
  return overParent.ok && !item.assignee ? authorizeAssignOverSubTasks(caller, item, "assign") : undefined;
}

/** Standing over the Todo and over its new parent, or one of the narrower
 *  re-attaches. A detach (no parent) needs the Todo only, and asking for the
 *  parent the Todo already has moves nothing. */
function reparentStanding(caller: WorkItemCaller, item: WorkItem, parent: WorkItem | undefined): Standing {
  const overItem = authorizeWorkItemOwnerManagerOrRoot(caller, item, "reparent");
  if (!parent || (overItem.ok && item.parentId === parent.id)) return overItem;
  const overParent = authorizeWorkItemOwnerManagerOrRoot(caller, parent, "reparent");
  if (overItem.ok && overParent.ok) return overItem;
  return oneEndAttach(caller, item, parent, overItem, overParent) ?? (overItem.ok ? overParent : overItem);
}

/** Whether the caller may re-parent; answers 403 itself. */
function mayReparent(res: ServerResponse, caller: WorkItemCaller, item: WorkItem, parent: WorkItem | undefined): boolean {
  const standing = reparentStanding(caller, item, parent);
  if (!standing.ok) json(res, { error: standing.error }, standing.status);
  return standing.ok;
}

/** Moving a Todo, or moving one into a subtree, is working that Todo: a session detached from either end may not (T5). */
function refuseDetachedEnd(res: ServerResponse, caller: WorkItemCaller, item: WorkItem, parent: WorkItem | undefined): boolean {
  return refuseDetachedCaller(res, caller, item.id) || (parent !== undefined && refuseDetachedCaller(res, caller, parent.id));
}

/** Whether the move takes the Todo across boards in a way the private-board rule refuses; answers it itself. */
function refuseBoardMove(
  res: ServerResponse,
  { boardMove, canReadBoard }: Pick<ReparentApiOptions, "boardMove" | "canReadBoard">,
  caller: WorkItemCaller,
  { item, parent, confirmed }: { item: WorkItem; parent: WorkItem | undefined; confirmed: boolean },
): boolean {
  // Detached, a Todo's own department becomes its board.
  const from = boardOfTodo(item);
  const to = parent ? boardOfTodo(parent) : item.department;
  const refused = boardMove(caller, { from, to }, confirmed);
  if (refused) json(res, refused.body, refused.status);
  return refused !== undefined || refuseOutOfSight(res, canReadBoard, from, to);
}

/**
 * A Todo given to an employee of a private board its giver is not on stays readable under its root (the assignment moves
 * the board of a root only), but detached it would be on that board and out of the giver's sight. So would any move onto a
 * board the caller may not read. Nothing is written, and the answer names no board: the caller may not know it is there.
 */
function refuseOutOfSight(res: ServerResponse, canReadBoard: ReparentApiOptions["canReadBoard"], from: string | null, to: string | null): boolean {
  if (to === from || to === null || canReadBoard(to)) return false;
  json(res, {
    error: "This moves the Todo to a board you are not on, and you could no longer see it", code: "private_board_move",
  }, 409);
  return true;
}

/** The Todo and its new parent (if any), both standing-checked. Answers every refusal itself. */
async function resolveReparent(
  req: HttpRequest,
  res: ServerResponse,
  caller: WorkItemCaller,
  id: string,
  options: Pick<ReparentApiOptions, "boardMove" | "canReadBoard">,
): Promise<{ item: WorkItem; parentId: string | null } | undefined> {
  if (!isTodoId(id)) return badRequest(res, "Invalid Todo ID; expected <AAA>-N with a positive safe-integer suffix"), undefined;
  const item = getWorkItem(id);
  if (!item) return notFound(res), undefined;
  const body = await readParentId(req, res);
  if (!body) return undefined;
  const parent = body.parentId === null ? undefined : getWorkItem(body.parentId);
  if (body.parentId !== null && !parent) return json(res, { error: `parent Todo ${body.parentId} not found` }, 404), undefined;
  if (refuseDetachedEnd(res, caller, item, parent)) return undefined;
  if (!mayReparent(res, caller, item, parent)) return undefined;
  if (refuseBoardMove(res, options, caller, { item, parent, confirmed: body.confirmed })) return undefined;
  return { item, parentId: body.parentId };
}

export async function handleReparentApi(
  req: HttpRequest,
  res: ServerResponse,
  route: ParsedRoute,
  options: ReparentApiOptions,
): Promise<boolean> {
  const params = route.method === "PUT" ? matchRoute("/api/work-items/:id/parent", route.pathname) : null;
  if (!params) return false;
  const caller = options.resolveCaller();
  const target = caller && (await resolveReparent(req, res, caller, params.id, options));
  if (!caller || !target) return true;
  try {
    // The board the moved Todos leave, read before the move: a board member's feed says the cards left it.
    const fromDepartment = boardOfTodo(target.item);
    // And the root they were under, so a member's feed can tell whether they could read them before this write.
    const fromRootId = target.item.rootId;
    const result = reparentWorkItem(target.item.id, target.parentId, { actor: workItemActor(caller), origin: caller.origin });
    if (result.changed) {
      for (const id of result.moved) options.emitProjection(id, fromDepartment, fromRootId);
      for (const id of result.parents) options.emitProjection(id);
    }
    const { id, parentId, rootId, depth, version } = result.item;
    json(res, { id, parentId, rootId, depth, version, changed: result.changed, moved: result.moved });
  } catch (err) {
    refuse(res, err);
  }
  return true;
}
