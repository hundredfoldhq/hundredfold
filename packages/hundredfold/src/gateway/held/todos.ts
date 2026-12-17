import type { Database as DatabaseType } from "better-sqlite3";
import { assertCollaborator, assertVisibleTodo, assertWritableTodo, boardOfTodo, NotMemberEditableError, NotVisibleError, RoleRefusedError, ROLE_REFUSAL, todoAccess } from "../../accounts/member-access.js";
import { getGrant } from "../../accounts/board-members.js";
import { keyDigest, parseCreate, parsePatch, scopedKey, type Parsed, type PatchInput } from "../../accounts/member-input.js";
import { memberAttachments, memberCommentPage, memberDetailPayload, memberPagePayload, memberTreePayload, memberWorkItem } from "../../accounts/member-serialise.js";
import { personalBoardFor } from "../../calendar/privacy/boards.js";
import { COMMENT_PAGE_DEFAULT_LIMIT, COMMENT_PAGE_MAX_LIMIT, WorkItemCommentError, addComment, listComments } from "../../work-items/comments.js";
import { isOwnEmployeeOf } from "../../calendar/privacy/personal-employees.js";
import { dispatchRefusal } from "../../calendar/privacy/dispatch-refusal.js";
import { withDateOnly } from "../../calendar/precision.js";
import { personSlots, visibleFilter, Visibility } from "../../calendar/privacy/readable.js";
import { ownerTimeZone } from "../../calendar/store.js";
import { initDb } from "../../shared/db.js";
import { writeAutoStartRow } from "../../work-items/auto-start.js";
import { assignWorkItem } from "../../work-items/assignment.js";
import { createWorkItemIdempotent } from "../../work-items/create-idempotency.js";
import { holdLiveSignalsUntilCommit } from "../../work-items/live-events.js";
import { isTodoId } from "../../work-items/id.js";
import { memberSourceRef } from "../../work-items/member-identity.js";
import { writeTodoPerson } from "../../work-items/todo-people.js";
import {
  WorkItemVersionConflictError, createWorkItem, getWorkItem, getWorkItemTree, queryWorkItems, updateWorkItemConditional,
  type WorkItem,
} from "../../work-items/store.js";
import { BLOCK_KINDS } from "../../work-items/blocks.js";
import { TransitionError, transition } from "../../work-items/transitions.js";
import { workItemTreePayload } from "../work-item-payload.js";
import { readWorkItemQueryParams } from "../work-item-query.js";
import { readJsonBody } from "../http-helpers.js";
import { badRequest, json, notFound } from "../route-helpers.js";
import { startTodoDispatcher } from "../todo-dispatch.js";
import { emitTodoProjectionEvent } from "../api.js";
import { actorOfHeld, behindOf, starterOf, type HeldContext } from "./context.js";

/**
 * A held session's Todo tools (call C93): reads by the member's own rules through the member's serialiser; writes as the
 * employee for its person, which every reader that is not told otherwise takes for the member's own (a member's writes wake
 * nobody, start nothing, set off no hook). Nothing here takes a path, a label, a sprint, a department of another's, or says who
 * an assignee is for a shared board.
 */

const NOT_ON_THE_LIST = "Not available to this assistant";

/** A body field it may send; anything else is refused by name, so a tool that grows a field is closed until it is named here. */
function refuseFields(held: HeldContext, body: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const stray = Object.keys(body).filter((name) => !allowed.has(name));
  if (stray.length === 0) return false;
  badRequest(held.res, `${stray.join(", ")} ${stray.length > 1 ? "are" : "is"} not available to this assistant`);
  return true;
}

async function readBody(held: HeldContext): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(held.req, held.res, { maxBytes: 64 * 1024, rejectDuplicateTopLevelKeys: true });
  if (!parsed.ok) return undefined;
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) return void badRequest(held.res, "request body must be a JSON object");
  return parsed.body as Record<string, unknown>;
}

/** The Todo in the path, if the member may read it: the 404 every unreadable or unknown one answers. */
function readable(held: HeldContext): { item: WorkItem } | undefined {
  const item = isTodoId(held.params.id) ? getWorkItem(held.params.id) : undefined;
  if (!item || !todoAccess(held.db, held.userId, item)) return void notFound(held.res);
  return { item };
}

// ---- reads ----------------------------------------------------------------------------------------------

function boardsOfMember(held: HeldContext): string[] {
  return (held.db.prepare("SELECT department FROM board_members WHERE user_id = ? ORDER BY department").pluck().all(held.userId) as string[]);
}

/** A list or a search over every board its person is on, by the member's own rules; one board only when it names one. */
export function listTodos(held: HeldContext): void {
  const parsed = readWorkItemQueryParams(held.route.url);
  if (!parsed.ok) return badRequest(held.res, parsed.error);
  const { filter, limit, offset } = parsed.value;
  const { kept: _kept, home: _home, needsAttentionFor: _attention, needsAttentionOperator: _operator, sprint: _sprint, ...scoped } = filter as typeof filter & { sprint?: unknown };
  const boards = boardsOfMember(held);
  const named = scoped.department ?? scoped.rootDepartment;
  if (named !== undefined && !boards.includes(named)) return json(held.res, memberPagePayload(queryWorkItems({ limit: 0, offset: 0, rootDepartment: "\0" } as never), held.viewer));
  const privacy = new Visibility(held.db, () => ({ kind: "person", slots: personSlots(held.db, held.userId) }));
  const wanted = named !== undefined ? [named] : boards;
  const { department: _department, rootDepartment: _root, ...rest } = scoped;
  const pages = wanted.map((board) => queryWorkItems(visibleFilter(privacy, { ...rest, rootDepartment: board, limit: offset + limit, offset: 0 })));
  const merged = pages.flatMap((page) => page.workItems).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? -1 : 1));
  const first = pages[0];
  const totals = { ...(first?.totals ?? {}) } as Record<string, number>;
  for (const page of pages.slice(1)) for (const [status, count] of Object.entries(page.totals)) totals[status] = (totals[status] ?? 0) + count;
  const total = pages.reduce((sum, page) => sum + page.total, 0);
  const slice = merged.slice(offset, offset + limit);
  json(held.res, memberPagePayload({ workItems: slice, total, totals: totals as never, limit, offset, nextOffset: offset + slice.length < total ? offset + slice.length : null }, held.viewer));
}

export function showTodo(held: HeldContext): void {
  const found = readable(held);
  if (found) json(held.res, memberDetailPayload(held.viewer, found.item));
}

export function showTree(held: HeldContext): void {
  const found = readable(held);
  if (!found) return;
  const tree = getWorkItemTree(found.item.id);
  if (!tree) return notFound(held.res);
  json(held.res, { tree: memberTreePayload(workItemTreePayload(tree), held.viewer) });
}

export function showComments(held: HeldContext): void {
  const found = readable(held);
  if (!found) return;
  let limit = COMMENT_PAGE_DEFAULT_LIMIT;
  let offset = 0;
  for (const name of ["limit", "offset"] as const) {
    const raw = held.route.url.searchParams.get(name);
    if (raw === null) continue;
    if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw.trim()))) return badRequest(held.res, `${name} must be a non-negative integer`);
    const value = Number(raw.trim());
    if (name === "limit") limit = Math.min(Math.max(value, 1), COMMENT_PAGE_MAX_LIMIT);
    else offset = value;
  }
  json(held.res, { ...memberCommentPage(listComments(found.item.id, { limit, offset }), held.viewer, found.item), limit, offset });
}

/** The names of a Todo's attachments and nothing that takes a path: not their bytes, not where they are kept. */
export function showAttachments(held: HeldContext): void {
  const found = readable(held);
  if (!found) return;
  const attachments = memberAttachments(found.item.id, ["1", "true"].includes(held.route.url.searchParams.get("includeSuperseded") ?? ""), held.viewer);
  json(held.res, { attachments: attachments.map(({ id, filename, mime, bytes, createdAt }) => ({ id, filename, mime, bytes, createdAt })) });
}

// ---- writes ---------------------------------------------------------------------------------------------

type Answer = [new (...args: never[]) => Error, (held: HeldContext, err: never) => void];
const ANSWERS: readonly Answer[] = [
  [NotMemberEditableError, (held, err: NotMemberEditableError) => void json(held.res, { error: err.message, code: "todo_not_member_editable" }, 403)],
  [NotVisibleError, (held) => notFound(held.res)],
  [RoleRefusedError, (held) => void json(held.res, { error: ROLE_REFUSAL }, 403)],
  [WorkItemVersionConflictError, (held, err: WorkItemVersionConflictError) => void json(held.res, { error: "Todo changed since it was loaded.", code: "todo_version_conflict", currentVersion: err.currentVersion }, 409)],
  [WorkItemCommentError, (held, err: WorkItemCommentError) => void json(held.res, { error: err.message }, err.code === "comment-not-found" ? 404 : 409)],
  [TransitionError, (held, err: TransitionError) => (err.code === "not-found" ? notFound(held.res) : void json(held.res, { error: err.message }, err.code === "human-required" || err.code === "self-review-banned" ? 403 : 409))],
];

/** Answer a failure the Todo writes know; anything else is thrown to the router, which answers a plain 500. */
function answerFailure(held: HeldContext, err: unknown): void {
  const known = ANSWERS.find(([type]) => err instanceof type);
  if (known) return known[1](held, err as never);
  if (err instanceof Error && /^parent Todo |label|not allow|archived|department/i.test(err.message)) return badRequest(held.res, err.message);
  throw err;
}

/** The board a Todo is made on: its person's personal board, or a shared one where they may write. */
function boardMayBeWrittenOn(held: HeldContext, department: string | undefined, parent: WorkItem | undefined): { board: string } | { error: string } {
  const personal = personalBoardFor(held.db, held.person);
  const board = parent ? boardOfTodo(parent) ?? undefined : department ?? personal;
  if (!board) return { error: "its person has no personal board, and department names none" };
  if (department !== undefined && board !== department) return { error: "department must be the board of the parent Todo" };
  const grant = getGrant(held.db, held.userId, board);
  if (!grant || (board !== personal && grant.role === "viewer")) return { error: ROLE_REFUSAL };
  return { board };
}

const CREATE_FIELDS = new Set(["title", "body", "department", "parentId", "priority", "idempotencyKey"]);

/** A Todo on the personal board, or on a shared one where its person may: no assignee, never auto-started, no mention, no hook. */
export async function createTodo(held: HeldContext): Promise<void> {
  const body = await readBody(held);
  if (!body || refuseFields(held, body, CREATE_FIELDS)) return;
  const { department, ...own } = body;
  if (department !== undefined && typeof department !== "string") return badRequest(held.res, "department must be a string");
  const input = parseCreate(own);
  if (!input.ok) return badRequest(held.res, input.error);
  const parent = input.value.parentId ? (isTodoId(input.value.parentId) ? getWorkItem(input.value.parentId) : undefined) : undefined;
  if (input.value.parentId && (!parent || !todoAccess(held.db, held.userId, parent))) return notFound(held.res);
  const placed = boardMayBeWrittenOn(held, department as string | undefined, parent);
  if ("error" in placed) return json(held.res, { error: placed.error }, 403);
  const actor = actorOfHeld(held);
  const db = initDb();
  try {
    const created = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      if (parent) assertWritableTodo(db, held.userId, parent.id); else assertCollaborator(db, held.userId, placed.board);
      const row = {
        title: input.value.title, body: input.value.body,
        ...(input.value.parentId ? {} : { department: placed.board, createdOnBoard: placed.board }),
        source: "connector" as const,
        // The session that wrote it is in the reference, which the label of its author is read from (held/annotation.ts).
        sourceRef: memberSourceRef(held.userId, `held-${held.session.id}-${input.value.key ? keyDigest(input.value.key) : Math.random().toString(36).slice(2, 10)}`),
        parentId: input.value.parentId, ...(input.value.priority !== undefined ? { priority: input.value.priority } : {}), createdBy: actor,
      };
      const result = input.value.key ? createWorkItemIdempotent(row, scopedKey(actor, input.value.key), { autoStart: false }) : { item: createWorkItem(row), replayed: false };
      if (result.replayed) assertVisibleTodo(db, held.userId, result.item);
      else {
        writeAutoStartRow(db, result.item.id, false, result.item.createdAt);
        writeTodoPerson(db, result.item.id, actor, actor, result.item.createdAt);
      }
      return result;
    }).immediate());
    if (!created.replayed) emitTodoProjectionEvent(held.context, created.item.id, "created");
    json(held.res, { workItem: memberWorkItem(withDateOnly(db, getWorkItem(created.item.id)!), held.viewer), ...(created.replayed ? { replayed: true } : {}) }, created.replayed ? 200 : 201);
  } catch (err) {
    answerFailure(held, err);
  }
}

const EDIT_FIELDS = new Set(["title", "body", "priority", "dueAt", "startAt", "expectedVersion", "idempotencyKey"]);

/** Title, text, priority and times, on a Todo in a tree its person may edit. */
export async function editTodo(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, EDIT_FIELDS)) return;
  const { expectedVersion, dueAt, startAt, ...rest } = body;
  if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion)) return json(held.res, { error: "expectedVersion is required", code: "todo_precondition_required" }, 428);
  const times: { dueAt?: string | null; startAt?: string | null } = {};
  for (const [name, value] of [["dueAt", dueAt], ["startAt", startAt]] as const) {
    if (value === undefined) continue;
    if (value !== null && (typeof value !== "string" || Number.isNaN(Date.parse(value)))) return badRequest(held.res, `${name} must be an ISO 8601 time or null`);
    times[name] = value;
  }
  const edits = ["title", "body", "priority"].some((name) => Object.hasOwn(rest, name));
  const input: Parsed<PatchInput> = edits ? parsePatch(rest) : { ok: true, value: { fields: {}, editsContent: false, labels: undefined, key: typeof rest.idempotencyKey === "string" ? rest.idempotencyKey : undefined } };
  if (!input.ok) return json(held.res, { error: input.error, code: "todo_invalid_patch" }, 400);
  if (!input.value.editsContent && Object.keys(times).length === 0) return json(held.res, { error: "Todo edit request must contain at least one editable field.", code: "todo_invalid_patch" }, 400);
  const db = initDb();
  const actor = actorOfHeld(held);
  try {
    const updated = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      assertWritableTodo(db, held.userId, found.item.id);
      const zone = ownerTimeZone(db, held.person, held.context.getConfig());
      return updateWorkItemConditional(found.item.id, { ...input.value.fields, ...times }, {
        expectedVersion, actor, sessionId: held.session.id, dateZone: () => zone,
        ...(input.value.key ? { idempotencyKey: scopedKey(actor, input.value.key) } : {}),
      });
    }).immediate());
    if (!updated) return notFound(held.res);
    if (!updated.replayed) emitTodoProjectionEvent(held.context, found.item.id, "metadata-updated");
    json(held.res, { workItem: memberWorkItem(withDateOnly(db, updated.item), held.viewer), replayed: updated.replayed });
  } catch (err) {
    answerFailure(held, err);
  }
}

/** A comment as the employee, for its person: stored as the member's own, so it wakes nobody, mentions nobody and fires no hook. */
export async function commentOnTodo(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, new Set(["body", "parentCommentId"]))) return;
  const text = typeof body.body === "string" ? body.body : "";
  if (!text.trim()) return badRequest(held.res, "body is required and must be a non-empty string");
  const parent = body.parentCommentId;
  if (parent !== undefined && parent !== null && (typeof parent !== "string" || !/^wic_[0-9a-f]{12}$/.test(parent))) return badRequest(held.res, "parentCommentId must be a comment ID such as wic_0a1b2c3d4e5f");
  const db = initDb();
  try {
    const comment = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      const access = todoAccess(db, held.userId, getWorkItem(found.item.id)!);
      if (!access) throw new NotVisibleError();
      assertCommentRole(db, held, getWorkItem(found.item.id)!);
      return addComment({ workItemId: found.item.id, body: text, author: actorOfHeld(held), authorKind: "system", parentCommentId: (parent as string | null | undefined) ?? null, sessionId: held.session.id });
    }).immediate());
    emitTodoProjectionEvent(held.context, found.item.id, "commented");
    json(held.res, { comment: memberCommentPage({ comments: [comment], total: 1 }, held.viewer, found.item).comments[0] }, 201);
  } catch (err) {
    answerFailure(held, err);
  }
}

/** Where its person may comment, it may: a collaborator of the board, or the creator whose role allowed it. */
function assertCommentRole(db: DatabaseType, held: HeldContext, item: WorkItem): void {
  const access = todoAccess(db, held.userId, item);
  if (!access) throw new NotVisibleError();
  if (access.via === "creator" ? !access.canComment : access.grant.role === "viewer") throw new RoleRefusedError();
}

const STATUSES = new Set(["backlog", "executing", "blocked", "in_review", "done"]);

/** The Todo is one it holds: assigned to this employee, or linked to this session. */
function holds(held: HeldContext, item: WorkItem): boolean {
  return item.assignee === held.employee || held.session.workItemId === item.id;
}

/** The Todo is below one it holds, in the same tree. */
function belowOwn(held: HeldContext, item: WorkItem): boolean {
  for (let parentId = item.parentId; parentId; ) {
    const parent = getWorkItem(parentId);
    if (!parent) return false;
    if (holds(held, parent)) return true;
    parentId = parent.parentId;
  }
  return false;
}

/** Status: on its person's personal board only; the Todo it holds goes between executing, blocked, in_review and back to backlog; `done` is for a sub-Todo below its own. */
export async function setStatus(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, new Set(["status", "blockKind"]))) return;
  const to = body.status;
  if (typeof to !== "string" || !STATUSES.has(to)) return badRequest(held.res, "status must be backlog, executing, blocked, in_review or done");
  if (body.blockKind !== undefined && !(BLOCK_KINDS as readonly unknown[]).includes(body.blockKind)) return badRequest(held.res, `blockKind must be one of ${BLOCK_KINDS.join(", ")}`);
  const personal = personalBoardFor(held.db, held.person);
  const item = found.item;
  if (personal === undefined || boardOfTodo(item) !== personal) return json(held.res, { error: "A status is changed on its person's personal board only" }, 403);
  if (to === "done" ? !belowOwn(held, item) : !holds(held, item)) {
    return json(held.res, { error: to === "done" ? "done is for a sub-Todo below one you hold" : "You may change the status of a Todo you hold" }, 403);
  }
  const db = initDb();
  try {
    const moved = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      assertWritableTodo(db, held.userId, item.id);
      return transition(item.id, to as never, actorOfHeld(held), {
        agent: true, callerSessionId: held.session.id,
        ...(typeof body.blockKind === "string" ? { blockKind: body.blockKind as never } : {}),
      });
    }).immediate());
    emitTodoProjectionEvent(held.context, item.id, "status-changed");
    json(held.res, { workItem: memberWorkItem(withDateOnly(db, moved.item), held.viewer), escalated: false });
  } catch (err) {
    answerFailure(held, err);
  }
}

// ---- assign and start, on the personal board, to its own department -----------------------------------------

/** The Todo is on its person's personal board and nowhere else: assigning and starting are done there. */
function onPersonalBoard(held: HeldContext, item: WorkItem): boolean {
  const personal = personalBoardFor(held.db, held.person);
  return personal !== undefined && boardOfTodo(item) === personal;
}

export async function assignTodo(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, new Set(["assignee"]))) return;
  const assignee = body.assignee;
  if (typeof assignee !== "string" || !isOwnEmployeeOf(held.db, assignee, held.person)) return json(held.res, { error: "A Todo is given to the member's own employees only", code: "personal_employee" }, 403);
  if (!onPersonalBoard(held, found.item)) return json(held.res, { error: "A Todo is given to an employee on its person's personal board only" }, 403);
  const unreached = dispatchRefusal(held.db, found.item, assignee, starterOf(held));
  if (unreached) return json(held.res, { error: unreached.message, code: unreached.code }, 409);
  const db = initDb();
  try {
    const assigned = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      assertWritableTodo(db, held.userId, found.item.id);
      return assignWorkItem(found.item.id, assignee, boardOfTodo(found.item), actorOfHeld(held), { actorEmployee: held.employee, announcesMove: false });
    }).immediate());
    if (!assigned) return notFound(held.res);
    emitTodoProjectionEvent(held.context, found.item.id, "assigned");
    json(held.res, { workItem: memberWorkItem(withDateOnly(db, assigned), held.viewer) });
  } catch (err) {
    answerFailure(held, err);
  }
}

export async function startTodo(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, new Set(["at"]))) return;
  if (body.at !== undefined) return json(held.res, { error: "A later start is not available to this assistant" }, 403);
  const item = found.item;
  if (!onPersonalBoard(held, item)) return json(held.res, { error: "A Todo is started on its person's personal board only" }, 403);
  const refused = dispatchRefusal(held.db, item, item.assignee ?? null, starterOf(held));
  if (refused) return json(held.res, { error: refused.message, code: refused.code }, 409);
  const started = startTodoDispatcher(item, held.context, {
    actor: actorOfHeld(held), by: starterOf(held), behind: behindOf(held),
    emitProjectionEvent: (id, action) => emitTodoProjectionEvent(held.context, id, action),
  });
  json(held.res, started.body, started.status);
}

export { NOT_ON_THE_LIST };

// ---- delegating ----------------------------------------------------------------------------------------

/**
 * Work for one of its person's own employees, tracked: a Todo on the personal board (the one named, or a new one), given to that
 * employee and started. Nothing of the company's is reached: the delegate is one of the member's own, and the Todo stays on their board.
 */
export async function delegateTodo(held: HeldContext): Promise<void> {
  const body = await readBody(held);
  if (!body || refuseFields(held, body, new Set(["task", "employee", "title", "workItemId", "idempotencyKey"]))) return;
  const { task, employee, title, workItemId, idempotencyKey } = body;
  if (typeof task !== "string" || !task.trim() || task.length > 64 * 1024) return badRequest(held.res, "task is required and must be a non-empty string");
  if (typeof employee !== "string" || !isOwnEmployeeOf(held.db, employee, held.person)) {
    return json(held.res, { error: "Work is delegated to the member's own employees only: name one", code: "personal_employee" }, 403);
  }
  const personal = personalBoardFor(held.db, held.person);
  if (personal === undefined) return json(held.res, { error: "its person has no personal board" }, 403);
  const db = initDb();
  const actor = actorOfHeld(held);
  let item: WorkItem | undefined;
  if (workItemId !== undefined) {
    item = typeof workItemId === "string" && isTodoId(workItemId) ? getWorkItem(workItemId) : undefined;
    if (!item || !todoAccess(db, held.userId, item)) return notFound(held.res);
    if (!onPersonalBoard(held, item)) return json(held.res, { error: "A Todo is delegated on its person's personal board only" }, 403);
  }
  const unreached = dispatchRefusal(db, item ?? { id: "", rootId: "", department: personal }, employee, starterOf(held));
  if (unreached) return json(held.res, { error: unreached.message, code: unreached.code }, 409);
  try {
    const key = typeof idempotencyKey === "string" && idempotencyKey.trim() ? keyDigest(idempotencyKey) : Math.random().toString(36).slice(2, 10);
    const target = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      if (item) {
        assertWritableTodo(db, held.userId, item.id);
        return item.assignee === employee ? item : assignWorkItem(item.id, employee, personal, actor, { actorEmployee: held.employee, announcesMove: false }) ?? item;
      }
      assertCollaborator(db, held.userId, personal);
      const made = createWorkItem({
        title: (typeof title === "string" && title.trim() ? title : task.split("\n")[0]!).trim().slice(0, 200), body: task,
        department: personal, createdOnBoard: personal, source: "connector",
        sourceRef: memberSourceRef(held.userId, `held-${held.session.id}-${key}`), createdBy: actor,
      });
      writeAutoStartRow(db, made.id, false, made.createdAt);
      writeTodoPerson(db, made.id, actor, actor, made.createdAt);
      return assignWorkItem(made.id, employee, personal, actor, { actorEmployee: held.employee, announcesMove: false }) ?? made;
    }).immediate());
    const started = startTodoDispatcher(target, held.context, {
      actor, by: starterOf(held), behind: behindOf(held), emitProjectionEvent: (id, action) => emitTodoProjectionEvent(held.context, id, action),
    });
    if (!started.ok) return json(held.res, started.body, started.status);
    json(held.res, { workItemId: target.id, sessionId: started.body.sessionId, employee, status: started.body.status, title: target.title }, 201);
  } catch (err) {
    answerFailure(held, err);
  }
}
