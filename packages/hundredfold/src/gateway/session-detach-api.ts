import type { IncomingMessage, ServerResponse } from "node:http";
import { UNIDENTIFIED_TOOL_CALL_ERROR } from "../mcp/identity.js";
import { initDb } from "../shared/db.js";
import type { Session } from "../shared/types.js";
import { releaseChildWatchAfterDetach } from "../heartbeats/child-watch.js";
import {
  activeDetachment,
  activeDetachments,
  detach,
  reattach,
  reportingChildrenOf,
  todoBelowChildren,
  withdrawDetachedOnlyQueueItems,
  type DetachmentActor,
  type WithdrawnQueueItems,
} from "../sessions/detachments.js";
import { releaseHeldReply } from "../sessions/held-replies.js";
import { getSession } from "../sessions/registry.js";
import { ownsOpenTodo } from "../work-items/todo-owner-session.js";
import { employeeSessionsTable } from "../work-items/employee-sessions.js";
import { reportingParentSessionId, reportsUpTo } from "../work-items/employee-session-delegation.js";
import { getWorkItem, listWorkItems, type WorkItem } from "../work-items/store.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import type { CallerIdentity } from "./session-comm-guards.js";
import type { ApiContext } from "./api.js";

/**
 * `POST /api/sessions/:id/detach` and `/reattach`: a session stops (or resumes)
 * hearing about its children. See specs/010-session-detach/contracts/http.md.
 *
 * Only the session itself or the operator may call them. Not `callerMayActOnSession`:
 * that lets any ancestor act, and a parent's detachments are its own to make.
 */
export interface SessionDetachApiOptions {
  /** The gateway's verified view of who is calling. */
  resolveCaller: () => CallerIdentity;
  /** Tell every view something changed. */
  emit: ApiContext["emit"];
  /** A session as readers see it (live status and last activity); the stored row when absent. */
  present?: (session: Session) => Pick<Session, "status" | "lastActivity">;
}

type DetachBody = { childSessionId?: unknown };

/** Whether `childId` reports up to `parentId`, by the walk every relay follows: it counts a delegation that has landed in a live session and not yet started. */
export function reportsUpToSession(parentId: string, childId: string): boolean {
  return childId !== parentId && reportsUpTo(childId, parentId);
}

/** Every Todo the session is linked to: its own, and the ones the employee-session record names for it. */
function linkedTodoIds(parent: Session): Set<string> {
  const ids = new Set<string>(parent.workItemId ? [parent.workItemId] : []);
  for (const id of employeeSessionsTable().prepare("SELECT work_item_id FROM work_item_employee_sessions WHERE session_id = ?").pluck().all(parent.id) as string[]) {
    ids.add(id);
  }
  return ids;
}

/**
 * The Todos the session relies on its children's wakes to finish: the open ones (executing, or blocked
 * on someone) whose child-settle wake would reach this session, judged by the owner-session
 * resolution the wake itself uses, so a Todo this session owns as its creator or delegator, or through
 * its employee-session record, with no execute link, counts as well.
 */
function todosWaitingOnWakes(parent: Session): WorkItem[] {
  const employee = parent.employee;
  if (!employee) return [];
  const candidates = new Map<string, WorkItem>();
  for (const id of linkedTodoIds(parent)) {
    const item = getWorkItem(id);
    if (item) candidates.set(item.id, item);
  }
  for (const status of ["executing", "blocked"] as const) {
    for (const item of listWorkItems({ status, assignee: employee })) candidates.set(item.id, item);
  }
  return [...candidates.values()].filter((item) => item.assignee === employee && ownsOpenTodo(item, parent.id));
}

/**
 * The child Todos that would stop waking `parentId` if it detached from `childIds`,
 * and that its own Todo still needs to hear about: children of a Todo it executes,
 * or holds blocked, that are not yet closed and run in the subtree being detached.
 * Evaluated before anything is written. Sorted, without repeats.
 */
export function blockingTodosForDetach(parentId: string, childIds: readonly string[]): string[] {
  const parent = getSession(parentId);
  if (!parent || childIds.length === 0) return [];
  const below = new Set(childIds);
  const blocking = new Set<string>();
  for (const todo of todosWaitingOnWakes(parent)) {
    for (const child of listWorkItems({ parentId: todo.id })) {
      if (child.status === "done" || child.status === "cancelled") continue;
      if (todoBelowChildren(parentId, child.id, below)) blocking.add(child.id);
    }
  }
  return [...blocking].sort();
}

/**
 * The same refusal for a child that does not exist yet, asked before a delegation
 * changes anything: the Todo it hands over would be executed by the new child, so
 * it blocks when it is an open child of a Todo the delegator waits on. A delegation
 * that lands in a live session also blocks on what that session's subtree already runs.
 */
export function blockingTodosForCreation(parentId: string, input: { workItem?: WorkItem; liveSessionId?: string }): string[] {
  const parent = getSession(parentId);
  if (!parent) return [];
  const blocking = new Set(input.liveSessionId ? blockingTodosForDetach(parentId, [input.liveSessionId]) : []);
  const handed = input.workItem;
  if (handed?.parentId && handed.status !== "done" && handed.status !== "cancelled"
    && todosWaitingOnWakes(parent).some((todo) => todo.id === handed.parentId)) {
    blocking.add(handed.id);
  }
  return [...blocking].sort();
}

export function refusalForBlockingTodos(blockingTodos: readonly string[]): { error: string; blockingTodos: string[] } {
  return {
    error: `Not detached: this session's own Todo waits on ${blockingTodos.join(", ")}, which wake it only when they settle, so it would stall. `
      + "Wait for them to settle, or move your Todo out of executing and blocked first.",
    blockingTodos: [...blockingTodos],
  };
}

/**
 * The refusal for a delegation that named no flag but lands in a session its delegator is already detached
 * from. The caller never asked to detach, so moving its own Todo is the wrong advice: the landing stays
 * detached until the caller re-attaches, and that is the step it is told to take.
 */
export function refusalForDetachedLanding(landingSessionId: string, blockingTodos: readonly string[]): { error: string; blockingTodos: string[] } {
  return {
    error: `Not delegated: you are detached from session ${landingSessionId}, which already works this Todo, so the brief would land there detached, `
      + `and your own Todo waits on ${blockingTodos.join(", ")}, which would then never wake you. `
      + `Re-attach first with stop_session { sessionId: "${landingSessionId}", detach: false }, then delegate again.`,
    blockingTodos: [...blockingTodos],
  };
}

function actorOf(caller: CallerIdentity): DetachmentActor | undefined {
  if (caller.kind === "operator") return "operator";
  return caller.kind === "session" ? `session:${caller.callerId}` : undefined;
}

/** The caller when it may change this session's detachments: the session itself, or the operator. */
function allowed(res: ServerResponse, caller: CallerIdentity, sessionId: string): boolean {
  if (caller.kind === "operator" || (caller.kind === "session" && caller.callerId === sessionId)) return true;
  json(res, {
    error: caller.kind === "unidentified-tool"
      ? UNIDENTIFIED_TOOL_CALL_ERROR
      : "Only the session itself, or the operator, can detach it from its children or re-attach it.",
  }, 403);
  return false;
}

const notChild = (res: ServerResponse, parentId: string, childId: string): void =>
  json(res, { error: `Session ${childId} is not a child of ${parentId}` }, 404);

async function readBody(req: IncomingMessage, res: ServerResponse): Promise<DetachBody | undefined> {
  const read = await readJsonBody(req, res);
  if (!read.ok) return undefined;
  if (read.body === undefined || read.body === null) return {};
  if (typeof read.body !== "object" || Array.isArray(read.body)) {
    badRequest(res, "The body must be a JSON object");
    return undefined;
  }
  return read.body as DetachBody;
}

function describeChild(child: Session, options: SessionDetachApiOptions): { status: string; lastActivity: string; workItem: { id: string; status: string } | null } {
  const shown = options.present?.(child) ?? child;
  const item = child.workItemId ? getWorkItem(child.workItemId) : undefined;
  return { status: shown.status, lastActivity: shown.lastActivity, workItem: item ? { id: item.id, status: item.status } : null };
}

/** The sessions a detach names: every current child, or the one child asked for. Undefined once it has answered a refusal. */
function detachTargets(res: ServerResponse, parentId: string, body: DetachBody): string[] | undefined {
  if (body.childSessionId !== undefined && typeof body.childSessionId !== "string") return badRequest(res, "childSessionId must be a string"), undefined;
  const childId = body.childSessionId;
  if (!childId || childId === parentId) return reportingChildrenOf(parentId);
  if (getSession(childId) && reportsUpToSession(parentId, childId)) return [childId];
  return notChild(res, parentId, childId), undefined;
}

/** What follows the commit: a reply a child held for its parent is dropped, and the heartbeat goes if nothing attached is left. */
function afterDetach(parent: Session, targets: readonly string[], withdrawn: WithdrawnQueueItems, options: SessionDetachApiOptions): "disarmed" | "armed" | "none" {
  for (const id of targets) {
    const child = getSession(id);
    if (child && reportingParentSessionId(child) === parent.id) releaseHeldReply(id);
  }
  const heartbeat = releaseChildWatchAfterDetach(parent.id);
  if (withdrawn.queueItemIds.length > 0) {
    options.emit("queue:updated", { sessionId: parent.id, sessionKey: parent.sessionKey || parent.sourceRef || parent.id });
  }
  for (const id of [parent.id, ...targets]) options.emit("session:updated", { sessionId: id });
  return heartbeat;
}

async function detachRoute(req: IncomingMessage, res: ServerResponse, parentId: string, options: SessionDetachApiOptions): Promise<void> {
  const parent = getSession(parentId);
  if (!parent) return notFound(res);
  const caller = options.resolveCaller();
  if (!allowed(res, caller, parentId)) return;
  const body = await readBody(req, res);
  const targets = body && detachTargets(res, parentId, body);
  if (!targets) return;

  // Refuse before anything is written, so a detach-all lands whole or not at all.
  const blocking = blockingTodosForDetach(parentId, targets.filter((id) => !activeDetachment(parentId, id)));
  if (blocking.length > 0) return json(res, refusalForBlockingTodos(blocking), 409);

  const by = actorOf(caller)!;
  const { detached, withdrawn } = initDb().transaction(() => ({
    detached: targets.map((id) => ({ id, ...detach(parentId, id, by) })),
    withdrawn: withdrawDetachedOnlyQueueItems(parentId),
  })).immediate();
  const heartbeat = afterDetach(parent, targets, withdrawn, options);
  json(res, {
    detached: detached.map(({ id, detachment, alreadyDetached }) => ({ childSessionId: id, createdAt: detachment.createdAt, alreadyDetached })),
    withdrawnQueueItems: withdrawn.queueItemIds.length,
    heartbeat,
  });
}

function reattachOne(parentId: string, childId: string, by: DetachmentActor, options: SessionDetachApiOptions) {
  const result = reattach(parentId, childId, by);
  const child = getSession(childId);
  return {
    childSessionId: childId,
    reattached: result.reattached,
    child: child ? describeChild(child, options) : null,
    suppressedWhileDetached: result.suppressed,
  };
}

/** Whether `childId` may be named in a re-attach: a session in the tree, or one whose record can still be closed. */
const mayReattach = (parentId: string, childId: string): boolean =>
  !!getSession(childId) && (reportsUpToSession(parentId, childId) || !!activeDetachment(parentId, childId));

/** Re-attach every child the session has detached from. */
function reattachAll(res: ServerResponse, parentId: string, by: DetachmentActor, options: SessionDetachApiOptions): void {
  const children = activeDetachments(parentId).map((row) => reattachOne(parentId, row.childSessionId, by, options));
  announceReattached(parentId, children, options);
  json(res, { reattached: children.length > 0, children });
}

function announceReattached(parentId: string, results: ReadonlyArray<{ childSessionId: string; reattached: boolean }>, options: SessionDetachApiOptions): void {
  const changed = results.filter((result) => result.reattached);
  for (const result of changed) options.emit("session:updated", { sessionId: result.childSessionId });
  if (changed.length > 0) options.emit("session:updated", { sessionId: parentId });
}

async function reattachRoute(req: IncomingMessage, res: ServerResponse, parentId: string, options: SessionDetachApiOptions): Promise<void> {
  if (!getSession(parentId)) return notFound(res);
  const caller = options.resolveCaller();
  if (!allowed(res, caller, parentId)) return;
  const body = await readBody(req, res);
  if (!body) return;
  const childId = body.childSessionId;
  if (typeof childId !== "string" || !childId) return badRequest(res, "childSessionId is required");
  const by = actorOf(caller)!;
  // The session's own id means every child it has detached from.
  if (childId === parentId) return reattachAll(res, parentId, by, options);
  if (!mayReattach(parentId, childId)) return notChild(res, parentId, childId);
  const result = reattachOne(parentId, childId, by, options);
  announceReattached(parentId, [result], options);
  json(res, result);
}

export async function handleSessionDetachApi(
  req: IncomingMessage,
  res: ServerResponse,
  route: ParsedRoute,
  options: SessionDetachApiOptions,
): Promise<boolean> {
  if (route.method !== "POST") return false;
  const detachParams = matchRoute("/api/sessions/:id/detach", route.pathname);
  if (detachParams) {
    await detachRoute(req, res, detachParams.id!, options);
    return true;
  }
  const reattachParams = matchRoute("/api/sessions/:id/reattach", route.pathname);
  if (reattachParams) {
    await reattachRoute(req, res, reattachParams.id!, options);
    return true;
  }
  return false;
}

/** The creation flag, shared by `POST /api/sessions` and `POST /api/delegations`: only `false` changes anything, any other non-boolean is a 400. */
export function parseNotifyParent(value: unknown): { ok: true; notifyParent: boolean | undefined } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, notifyParent: undefined };
  if (typeof value !== "boolean") return { ok: false, error: "notifyParent must be a boolean" };
  return { ok: true, notifyParent: value };
}

/**
 * Why `notifyParent: false` is refused for this caller, or undefined when it may be used. The flag detaches
 * a parent, and only that session itself or the operator may do that, so a session caller may use it only
 * with itself as the parent. Otherwise it could plant an unmonitorable child under another session.
 */
export function notifyParentRefusal(caller: CallerIdentity, parentSessionId: string | undefined): string | undefined {
  if (caller.kind !== "session" || parentSessionId === undefined || parentSessionId === caller.callerId) return undefined;
  return "notifyParent: false detaches the parent from the new session, and only the session itself, or the operator, can detach it. "
    + "Create the session with yourself as its parent.";
}
