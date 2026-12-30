import type { Database as DatabaseType } from "better-sqlite3";
import { readTodoEditPrecondition } from "../gateway/todo-edit-precondition.js";
import { badRequest, json, notFound } from "../gateway/route-helpers.js";
import { projectErrorAnswer, writeProjectOf } from "../gateway/project-ref-request.js";
import { ProjectError } from "../work-items/project-model.js";
import { initDb } from "../shared/db.js";
import { writeAutoStartRow } from "../work-items/auto-start.js";
import { WorkItemCreateIdempotencyConflictError, createWorkItemIdempotent } from "../work-items/create-idempotency.js";
import { DepartmentArchivedError } from "../work-items/department-archive.js";
import { setWorkItemLabels } from "../work-items/labels.js";
import { holdLiveSignalsUntilCommit } from "../work-items/live-events.js";
import { memberIdentity, memberSourceRef } from "../work-items/member-identity.js";
import { writeTodoPerson } from "../work-items/todo-people.js";
import { TodoDateOrderError } from "../work-items/start-date.js";
import { TodoDepartmentNotAllowedError } from "../shared/todo-departments-config.js";
import {
  WorkItemIdempotencyConflictError, WorkItemVersionConflictError, createWorkItem, getWorkItem, updateWorkItemConditional,
  type CreateWorkItemInput, type WorkItem,
} from "../work-items/store.js";
import { TransitionError, transition } from "../work-items/transitions.js";
import {
  NotMemberEditableError, NotVisibleError, RoleRefusedError, assertCollaborator, assertVisibleTodo, assertWritableTodo,
  boardOfTodo, grantedBoard, grantedTodo, requireBoardRole, requireRole, ROLE_REFUSAL, type GrantedTodo,
} from "./member-access.js";
import type { MemberRouteContext } from "./member-context.js";
import { takeBoardRef } from "./member-projects.js";
import {
  keyDigest, parseCreate, parsePatch, patchKey, readObject, refuseUnsupported, scopedKey, type CreateInput, type PatchInput,
} from "./member-input.js";
import { memberWorkItem, viewerOf } from "./member-serialise.js";
import { withDateOnly } from "../calendar/precision.js";
import { isOwnSkipped } from "../calendar/series-reopen.js";
import { personalBoardFor } from "../calendar/privacy/boards.js";
import { dispatchRefusal } from "../calendar/privacy/dispatch-refusal.js";
import { isOwnEmployeeOf, type Starter } from "../calendar/privacy/personal-employees.js";
import { personSlots } from "../calendar/privacy/readable.js";
import type { MarkClose } from "../calendar/mark-close.js";
import { assignWorkItem } from "../work-items/assignment.js";
import { hasAttemptInFlight } from "../work-items/attempt-evidence.js";
import { gatewayOwesTurn } from "../sessions/owed-turns.js";
import { listSessionsByWorkItem } from "../sessions/registry.js";
import { ownEmployeeRefusal } from "../gateway/member-start.js";
import { itemForPress, settleArmedPress } from "../gateway/dispatch-schedule-routes.js";
import type { HundredfoldConfig } from "../shared/types.js";

export const actorOf = (ctx: MemberRouteContext): string => memberIdentity(ctx.principal.userId);
/** A member's own route takes their own words (notes/human/authors.ts). */
export const writersOfMember = (ctx: MemberRouteContext): string[] => [actorOf(ctx)];

/** Tell the gateway's listeners (the operator's browsers, and member sockets through their filter) that a Todo changed. */
export function announce(ctx: MemberRouteContext, id: string, action: string, withValue = false): void {
  const item = getWorkItem(id);
  if (!item || !ctx.deps.emit) return;
  ctx.deps.emit("company:changed", {
    entity: "todo", action, id, version: item.version,
    ...(withValue ? { value: withDateOnly(initDb(), item) as unknown as Record<string, never> } : {}),
  } as never);
}

type Answer = [new (...args: never[]) => Error, (ctx: MemberRouteContext, err: never) => void];

const WRITE_ANSWERS: readonly Answer[] = [
  [NotMemberEditableError, (ctx, err: NotMemberEditableError) => void json(ctx.res, { error: err.message, code: "todo_not_member_editable" }, 403)],
  [NotVisibleError, (ctx) => notFound(ctx.res)],
  [RoleRefusedError, (ctx) => void json(ctx.res, { error: ROLE_REFUSAL }, 403)],
  [WorkItemVersionConflictError, (ctx, err: WorkItemVersionConflictError) => void json(ctx.res, { error: "Todo changed since it was loaded.", code: "todo_version_conflict", currentVersion: err.currentVersion }, 409)],
  [WorkItemIdempotencyConflictError, (ctx, err: WorkItemIdempotencyConflictError) => void json(ctx.res, { error: "This Todo edit key was already used for a different request.", code: "todo_idempotency_conflict", currentVersion: err.currentVersion }, 409)],
  [WorkItemCreateIdempotencyConflictError, (ctx, err: WorkItemCreateIdempotencyConflictError) => void json(ctx.res, { error: err.message, code: "todo_create_idempotency_conflict" }, 409)],
  [DepartmentArchivedError, (ctx, err: DepartmentArchivedError) => void json(ctx.res, { error: err.message, code: "todo_department_archived", department: err.department }, 409)],
  [TodoDateOrderError, (ctx, err: TodoDateOrderError) => void json(ctx.res, { error: err.message, code: "todo_invalid_patch" }, 400)],
  [TransitionError, (ctx, err: TransitionError) => void answerTransition(ctx, err)],
  [ProjectError, (ctx, err: ProjectError) => { const answer = projectErrorAnswer(err)!; json(ctx.res, answer.body, answer.status); }],
];

function answerTransition(ctx: MemberRouteContext, err: TransitionError): void {
  if (err.code === "not-found") return notFound(ctx.res);
  json(ctx.res, { error: err.message }, err.code === "human-required" || err.code === "self-review-banned" ? 403 : 409);
}

/** Answer a failure the write paths know how to answer; false for anything else, which the caller handles. */
export function answerWriteError(ctx: MemberRouteContext, err: unknown): boolean {
  const known = WRITE_ANSWERS.find(([type]) => err instanceof type);
  if (!known) return false;
  known[1](ctx, err as never);
  return true;
}

/** What a refused write says about the one thing the store's message would over-share: which labels exist, company-wide. */
const LABEL_REFUSAL = "One or more labels do not exist on this board";

/**
 * A failure that is the caller's to fix answers 400: a label that does not exist (without the list of those that do),
 * a department that takes no new Todos, a parent that is closed or too deep. Anything else is not the member's to read:
 * it is thrown to the router, which logs it and answers a plain 500.
 */
function answerOrBadRequest(ctx: MemberRouteContext, err: unknown): void {
  if (answerWriteError(ctx, err)) return;
  if (!(err instanceof Error)) throw err;
  if (/\blabel/i.test(err.message)) return badRequest(ctx.res, LABEL_REFUSAL);
  if (err instanceof TodoDepartmentNotAllowedError) return badRequest(ctx.res, "This board does not take new Todos");
  if (/^parent Todo /.test(err.message)) return badRequest(ctx.res, err.message);
  throw err;
}

const CREATE_FIELDS = new Set(["title", "body", "department", "parentId", "priority", "labels", "idempotencyKey"]);

/** The parent a sub-task is created under, on the board the route names; 404 (answered) for any other. `null` means no parent. */
function resolveParent(ctx: MemberRouteContext, parentId: string | null, department: string): { parent: WorkItem | null } | undefined {
  if (!parentId) return { parent: null };
  const granted = grantedTodo(ctx, parentId);
  if (!granted) return undefined;
  if (granted.board !== department) return void notFound(ctx.res);
  return { parent: granted.item };
}

function createInput(ctx: MemberRouteContext, department: string, input: CreateInput): CreateWorkItemInput {
  const filed = writeProjectOf(ctx.req);
  return {
    ...(filed ? { projectId: filed.projectId } : {}),
    title: input.title,
    body: input.body,
    ...(input.parentId ? {} : { department, createdOnBoard: department }),
    // `connector` is a source no reader grants standing; the member is on `created_by` and the `user:` ref.
    source: "connector",
    sourceRef: memberSourceRef(ctx.principal.userId, input.key ? keyDigest(input.key) : undefined),
    parentId: input.parentId,
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    createdBy: actorOf(ctx),
  };
}

/** The create, its labels and its dispatch row, in one transaction with the tree check. */
function writeCreate(ctx: MemberRouteContext, db: DatabaseType, row: CreateWorkItemInput, input: CreateInput, parent: WorkItem | null) {
  const userId = ctx.principal.userId;
  return holdLiveSignalsUntilCommit(() => db.transaction(() => {
    // The grant, the parent and its whole tree are read again here, in the write's own transaction: the operator may
    // have moved, assigned or dispatched them since the request was routed.
    if (parent) {
      const live = assertWritableTodo(db, userId, parent.id);
      if (boardOfTodo(live) !== ctx.params.department) throw new NotVisibleError();
    } else {
      assertCollaborator(db, userId, ctx.params.department ?? null);
    }
    const result = input.key
      ? createWorkItemIdempotent(row, scopedKey(actorOf(ctx), input.key), { ...(input.labels ? { labels: input.labels } : {}), autoStart: false }, writersOfMember(ctx))
      : { item: createWorkItem(row, { writers: writersOfMember(ctx) }), replayed: false };
    // A replay hands back the stored Todo, which must still be on one of the member's boards.
    if (result.replayed) assertVisibleTodo(db, userId, result.item);
    if (!result.replayed) {
      if (input.labels) setWorkItemLabels(result.item.id, input.labels, actorOf(ctx));
      // Written with the create, so the board walk can never start it, whatever happens next.
      writeAutoStartRow(db, result.item.id, false, result.item.createdAt);
      // The creator is the person responsible until someone changes it, written with the create.
      writeTodoPerson(db, result.item.id, actorOf(ctx), actorOf(ctx), result.item.createdAt);
    }
    return result;
  }).immediate());
}

/** `department` is taken as a ref into this board and nothing else: the route's board is where the Todo is made. */
const takeCreateRef = (ctx: MemberRouteContext, body: Record<string, unknown>, board: string): boolean =>
  body.department === undefined || takeBoardRef(ctx, body.department, board);

/** `POST /api/member/boards/:department/todos`: a root Todo, or a sub-task of one in a member-only tree. Unassigned, never auto-started. */
export async function createTodo(ctx: MemberRouteContext): Promise<void> {
  const grant = grantedBoard(ctx, ctx.params.department);
  if (!grant || !requireRole(ctx, grant, "collaborator")) return;
  const body = await readObject(ctx);
  if (!body || refuseUnsupported(ctx, body, CREATE_FIELDS) || !takeCreateRef(ctx, body, grant.department)) return;
  const input = parseCreate(body);
  if (!input.ok) return badRequest(ctx.res, input.error);
  const resolved = resolveParent(ctx, input.value.parentId, grant.department);
  if (!resolved) return;
  try {
    const created = writeCreate(ctx, initDb(), createInput(ctx, grant.department, input.value), input.value, resolved.parent);
    if (created.replayed) return json(ctx.res, { workItem: memberWorkItem(withDateOnly(initDb(), created.item), viewerOf(ctx)), replayed: true });
    announce(ctx, created.item.id, "created", true);
    json(ctx.res, { workItem: memberWorkItem(withDateOnly(initDb(), getWorkItem(created.item.id)!), viewerOf(ctx)) }, 201);
  } catch (err) {
    answerOrBadRequest(ctx, err);
  }
}

const PATCH_FIELDS = new Set(["title", "body", "priority", "labels", "startAt", "expectedVersion", "idempotencyKey"]);

/** The version a patch is held to: required to change content (as on the operator's route); a labels-only call replaces a set and, like the operator's, needs none. */
function patchVersion(ctx: MemberRouteContext, body: Record<string, unknown>, input: PatchInput): { expected: number | undefined } | undefined {
  const precondition = readTodoEditPrecondition(ctx.req, body);
  if (precondition.ok) return { expected: precondition.expectedVersion };
  if (!input.editsContent && precondition.status === 428) return { expected: undefined };
  json(ctx.res, precondition.body, precondition.status);
  return undefined;
}

function writePatch(ctx: MemberRouteContext, granted: GrantedTodo, input: PatchInput, expected: number | undefined) {
  const db = initDb();
  const actor = actorOf(ctx);
  const id = granted.item.id;
  return holdLiveSignalsUntilCommit(() => db.transaction((): { item: WorkItem; replayed: boolean } => {
    assertWritableTodo(db, ctx.principal.userId, id);
    let outcome = { item: getWorkItem(id)!, replayed: false };
    if (expected !== undefined) {
      const updated = updateWorkItemConditional(id, input.fields, {
        expectedVersion: expected, ...(input.key ? { idempotencyKey: patchKey(actor, input.key, input.labels) } : {}), actor, writers: [actor],
      });
      if (!updated) throw new NotVisibleError();
      outcome = updated;
    }
    if (input.labels && !outcome.replayed) {
      setWorkItemLabels(id, input.labels, actor);
      outcome = { item: getWorkItem(id)!, replayed: false };
    }
    return outcome;
  }).immediate());
}

/** A start date in an edit is one a member may clear on their own personal board, and nothing else: answered when it is anything more. */
function refusedStartAt(ctx: MemberRouteContext, body: Record<string, unknown>, granted: GrantedTodo): boolean {
  if (body.startAt === undefined) return false;
  if (body.startAt !== null) {
    json(ctx.res, { error: "startAt can only be set by the operator; a member may clear it" }, 403);
    return true;
  }
  return !onOwnPersonalBoard(ctx, initDb(), granted, "Clearing a start date");
}

/**
 * `PATCH /api/member/todos/:id`: title, body, priority and labels, in a member-only tree; and on their own personal board, taking off the
 * start date a repeating Todo's next Todo was made with (the operator's own edit of it, `startAt: null`). Setting a date stays the operator's.
 */
export async function patchTodo(ctx: MemberRouteContext): Promise<void> {
  const granted = grantedTodo(ctx, ctx.params.id);
  if (!granted || !requireBoardRole(ctx, granted, "collaborator")) return;
  const body = await readObject(ctx, { strict: true });
  if (!body || refuseUnsupported(ctx, body, PATCH_FIELDS)) return;
  if (refusedStartAt(ctx, body, granted)) return;
  const input = parsePatch(body);
  if (!input.ok) return json(ctx.res, { error: input.error, code: "todo_invalid_patch" }, 400);
  const version = patchVersion(ctx, body, input.value);
  if (!version) return;
  try {
    const result = writePatch(ctx, granted, input.value, version.expected);
    if (!result.replayed) announce(ctx, granted.item.id, "metadata-updated", true);
    json(ctx.res, { workItem: memberWorkItem(withDateOnly(initDb(), result.item), viewerOf(ctx)), replayed: result.replayed });
  } catch (err) {
    answerOrBadRequest(ctx, err);
  }
}

/** Whether this member may open a closed Todo again: any done one, and of the cancelled ones only their own skipped (call C40). */
const mayReopen = (db: DatabaseType, userId: string, current: WorkItem): boolean =>
  current.status === "done" || isOwnSkipped(db, userId, current);

/** What a member may finish or take back on their own personal board: a Todo their employee holds or has finished or stopped on. */
const TAKEN_BACK = new Set(["executing", "in_review", "blocked"]);

/** The mark every move of the member's status route carries in its event: the reconciler counts it as a decision of a person, so a run that ended before it does not undo it. Only the gateway writes it. */
const MEMBER_MOVE = { detail: { memberMove: true } } as const;

/** Whether anything runs or waits on this Todo: a turn in flight or owed, or a message still queued, on any session linked to it. */
function somethingRunsOn(id: string): boolean {
  return hasAttemptInFlight(id) || listSessionsByWorkItem(id).some((session) => gatewayOwesTurn(session.id));
}

/**
 * Takes a Todo on their own personal board back to backlog, or on to done, from in progress or blocked; from in review it goes to done only (to send
 * it back they start the employee again: the declared edges have no In review to backlog). An employee may only hand a Todo to In review, so without
 * this one every Todo it finishes is stuck there. Only while nothing runs or waits on it, read in the transaction, since a running employee would go
 * on working on a Todo that has moved.
 */
function takeBack(ctx: MemberRouteContext, db: DatabaseType, current: WorkItem, target: "backlog" | "done", move: typeof MEMBER_MOVE | { detail: Record<string, unknown> }): WorkItem {
  const personal = personalBoardFor(db, memberIdentity(ctx.principal.userId));
  if (personal === undefined || boardOfTodo(current) !== personal) {
    throw new TransitionError("illegal-edge", `Board members can only move a Todo from backlog to done, or reopen a done Todo or a skipped one of their own repeating Todos to backlog (this one is ${current.status})`);
  }
  if (current.status === "in_review" && target === "backlog") {
    throw new TransitionError("illegal-edge", "A Todo in review is marked done. To send it back to its agent, start the agent again.");
  }
  if (somethingRunsOn(current.id)) {
    throw new TransitionError("conflict", "This Todo is being worked on. Stop its agent in their chat first, then move it.");
  }
  return transition(current.id, target, actorOf(ctx), move).item;
}

/**
 * The moves a member makes: `backlog → done`; on their own personal board, from in progress or blocked to backlog or done, and from in review to
 * done, while nothing runs on it; and a reopening to backlog (which carries `human: true`, never `cascade`, `manual` or `bounce`). Each is marked as a member's move.
 */
function moveStatus(ctx: MemberRouteContext, db: DatabaseType, current: WorkItem, target: string, detail: Record<string, unknown> = {}): WorkItem {
  if (current.status === target) return current;
  const actor = actorOf(ctx);
  const move = { detail: { ...detail, ...MEMBER_MOVE.detail } };
  if (current.status === "backlog" && target === "done") return transition(current.id, "done", actor, move).item;
  if (target === "backlog" && mayReopen(db, ctx.principal.userId, current)) return transition(current.id, "backlog", actor, { human: true, ...MEMBER_MOVE }).item;
  if (TAKEN_BACK.has(current.status) && (target === "backlog" || target === "done")) return takeBack(ctx, db, current, target, move);
  throw new TransitionError("illegal-edge", `Board members can only move a Todo from backlog to done, or reopen a done Todo or a skipped one of their own repeating Todos to backlog (this one is ${current.status})`);
}

/**
 * `POST /api/member/todos/:id/status`: the edges members get, in a member-only tree. `backlog → done` is refused
 * while the Todo has open children (members get no cascade). `transition()` writes no child-settle row for a `user:`
 * actor, so a close never queues a parent wake.
 */
export async function setStatus(ctx: MemberRouteContext): Promise<void> {
  const granted = grantedTodo(ctx, ctx.params.id);
  if (!granted || !requireBoardRole(ctx, granted, "collaborator")) return;
  const body = await readObject(ctx);
  if (!body || refuseUnsupported(ctx, body, new Set(["status"]))) return;
  if (body.status !== "done" && body.status !== "backlog") return badRequest(ctx.res, "Board members can set a Todo to done or backlog");
  const db = initDb();
  try {
    const item = holdLiveSignalsUntilCommit(() => db.transaction((): WorkItem => {
      const current = assertWritableTodo(db, ctx.principal.userId, granted.item.id);
      return moveStatus(ctx, db, current, body.status as string);
    }).immediate());
    json(ctx.res, { workItem: memberWorkItem(withDateOnly(initDb(), item), viewerOf(ctx)), escalated: false });
  } catch (err) {
    if (!answerWriteError(ctx, err)) throw err;
  }
}

/**
 * Closing a Todo by marking its time done on their calendar (calendar/mark-close.ts), and taking that back: by the same
 * rules as the status route above. A refusal is answered in words, as the mark itself stands.
 */
export function memberMarkClose(ctx: MemberRouteContext): MarkClose {
  const write = (todoId: string, move: (db: DatabaseType, current: WorkItem) => void): string | undefined => {
    const db = initDb();
    try {
      holdLiveSignalsUntilCommit(() => db.transaction(() => move(db, assertWritableTodo(db, ctx.principal.userId, todoId))).immediate());
      return undefined;
    } catch (err) {
      if (err instanceof TransitionError || err instanceof RoleRefusedError || err instanceof NotVisibleError || err instanceof NotMemberEditableError) return err.message;
      throw err;
    }
  };
  return {
    close: (todoId, detail) => write(todoId, (db, current) => void moveStatus(ctx, db, current, "done", detail)),
    reopen: (todoId, to) => write(todoId, (_db, current) => void transition(current.id, to, actorOf(ctx), { human: true, undoClose: true, ...MEMBER_MOVE })),
  };
}

// ---- assign and start, on their own personal board, to their own employees ----------------------------------------------

/**
 * Who a start by this member is, as the rules for reaching an employee judge it: the person, with their own slots. The one
 * thing a member's hand has that a board walk or a hook has not.
 */
const starterOfMember = (db: DatabaseType, userId: string): Starter => ({ kind: "person", slots: personSlots(db, userId) });

/** The Todo is on the member's own personal board, where assigning and starting are theirs. Answers 403 itself when it is not. */
function onOwnPersonalBoard(ctx: MemberRouteContext, db: DatabaseType, granted: GrantedTodo, what: string): boolean {
  const personal = personalBoardFor(db, memberIdentity(ctx.principal.userId));
  if (personal !== undefined && granted.board === personal) return true;
  json(ctx.res, { error: `${what} is done on your personal board only`, code: "todo_not_member_editable" }, 403);
  return false;
}

/** Why this Todo may not be given to this employee by this member's hand, or undefined: their own employees only (or none), by the reach rule everybody is judged by. */
function assignRefusal(ctx: MemberRouteContext, db: DatabaseType, item: WorkItem, assignee: unknown): { status: number; body: Record<string, unknown> } | undefined {
  if (assignee === null) return undefined;
  if (typeof assignee !== "string" || !isOwnEmployeeOf(db, assignee, memberIdentity(ctx.principal.userId))) {
    return { status: 403, body: { error: "A Todo is given to your own agents only", code: "personal_employee" } };
  }
  const unreached = dispatchRefusal(db, item, assignee, starterOfMember(db, ctx.principal.userId));
  return unreached ? { status: 409, body: { error: unreached.message, code: unreached.code } } : undefined;
}

function answerAssignFailure(ctx: MemberRouteContext, err: unknown): void {
  if (err instanceof TransitionError) return void json(ctx.res, { error: err.message }, err.code === "conflict" ? 409 : 400);
  answerOrBadRequest(ctx, err);
}

/**
 * `POST /api/member/todos/:id/assign`: give a Todo on their own personal board to one of their own employees, or take it off
 * (`null`). Only there, and only to an employee that is held for them; the same refusal of who may reach an employee applies to a
 * member's hand as to anyone's. Assigning starts nothing.
 */
export async function assignTodo(ctx: MemberRouteContext): Promise<void> {
  const granted = grantedTodo(ctx, ctx.params.id);
  if (!granted || !requireBoardRole(ctx, granted, "collaborator")) return;
  const body = await readObject(ctx, { strict: true });
  if (!body || refuseUnsupported(ctx, body, new Set(["assignee"]))) return;
  const db = initDb();
  if (!onOwnPersonalBoard(ctx, db, granted, "Giving a Todo to an agent")) return;
  const refusal = assignRefusal(ctx, db, granted.item, body.assignee);
  if (refusal) return void json(ctx.res, refusal.body, refusal.status);
  try {
    const assigned = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      const current = assertWritableTodo(db, ctx.principal.userId, granted.item.id);
      // Read here, in the transaction: while it is in progress, who holds it is not changed (nothing would start the new holder).
      if (current.status === "executing") throw new TransitionError("conflict", "This Todo is in progress. Put it back to To do before changing who holds it.");
      return assignWorkItem(granted.item.id, body.assignee as string | null, granted.board, actorOf(ctx), { announcesMove: false });
    }).immediate());
    if (!assigned) return notFound(ctx.res);
    announce(ctx, assigned.id, "assigned", true);
    json(ctx.res, { workItem: memberWorkItem(withDateOnly(db, assigned), viewerOf(ctx)) });
  } catch (err) {
    answerAssignFailure(ctx, err);
  }
}

/** Why this Todo's employee is not started by this member now, or undefined: not one of their own, not reachable, or assistants that cannot run it. */
function startRefusal(ctx: MemberRouteContext, db: DatabaseType, item: WorkItem): { status: number; body: Record<string, unknown> } | undefined {
  if (!item.assignee || !isOwnEmployeeOf(db, item.assignee, memberIdentity(ctx.principal.userId))) {
    return { status: 409, body: { error: "Give the Todo to one of your own agents first", code: "personal_employee" } };
  }
  const refused = dispatchRefusal(db, item, item.assignee, starterOfMember(db, ctx.principal.userId));
  if (refused) return { status: 409, body: { error: refused.message, code: refused.code } };
  const unrunnable = ownEmployeeRefusal(db, ctx.deps.getConfig() as HundredfoldConfig, memberIdentity(ctx.principal.userId), item.assignee);
  return unrunnable ? { status: unrunnable.status, body: { ...unrunnable.body } } : undefined;
}

/**
 * `POST /api/member/todos/:id/start`: start the employee a Todo on their own personal board is given to. The Todo Dispatcher is
 * never the one asked: it does not start a member's employee. Nothing is started for an employee that is not held for them.
 */
export async function startTodo(ctx: MemberRouteContext): Promise<void> {
  const granted = grantedTodo(ctx, ctx.params.id);
  if (!granted || !requireBoardRole(ctx, granted, "collaborator")) return;
  const body = await readObject(ctx, { strict: true });
  if (!body || refuseUnsupported(ctx, body, new Set())) return;
  const db = initDb();
  if (!onOwnPersonalBoard(ctx, db, granted, "Starting an agent")) return;
  const start = ctx.deps.startTodo;
  if (!start) return void json(ctx.res, { error: "Starting is not available here" }, 503);
  const item = granted.item;
  const refused = startRefusal(ctx, db, item);
  if (refused) return void json(ctx.res, refused.body, refused.status);
  const by = starterOfMember(db, ctx.principal.userId);
  // As the operator's press is: on a Todo armed to start on its day (a repeating Todo's), Start means now, and a started one is no longer armed
  // and has no start date left. A date nobody armed still holds it until they clear it.
  const press = itemForPress(item);
  const started = start(press.item, {
    actor: actorOf(ctx), userId: ctx.principal.userId, by,
    emitProjectionEvent: (id, action) => announce(ctx, id, action),
  });
  if (started.ok && press.armed) {
    settleArmedPress(item, press.armed, press.dateAhead, actorOf(ctx));
    announce(ctx, item.id, "dispatch-schedule-cancelled");
  }
  json(ctx.res, toldOfStart(started.body), started.status);
}

/** What became of a start, as a member is told: never which session it is, as no member route names one. */
function toldOfStart(body: object): Record<string, unknown> {
  const { sessionId: _sessionId, error, ...told } = body as Record<string, unknown>;
  // A run that is live: plain words, naming neither the employee's file nor a session, and pointing to where its chat is.
  if (told.code === "TODO_ALREADY_EXECUTING") return { ...told, error: "Your agent is already working on this Todo. To start it again, stop it in its chat under Agents first." };
  return typeof error === "string" ? { ...told, error: error.replace(/ in session [0-9a-f-]{36}/gi, "") } : told;
}
