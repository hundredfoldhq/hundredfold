import type { Database as DatabaseType } from "better-sqlite3";
import { assertCollaborator, assertVisibleTodo, assertWritableTodo, boardOfTodo, NotMemberEditableError, NotVisibleError, RoleRefusedError, ROLE_REFUSAL, todoAccess } from "../../accounts/member-access.js";
import { getGrant } from "../../accounts/board-members.js";
import { keyDigest, parseCreate, parsePatch, readKey, scopedKey, type CreateInput, type Parsed, type PatchInput } from "../../accounts/member-input.js";
import { memberAttachments, memberCommentPage, memberDetailPayload, memberPagePayload, memberTreePayload, memberWorkItem, readFilterAsViewer } from "../../accounts/member-serialise.js";
import { personalBoardFor } from "../../calendar/privacy/boards.js";
import { memberProjectFields } from "../../accounts/member-projects.js";
import { sessionMayTell, type MayTell } from "../project-events.js";
import { projectErrorAnswer, splitMemberRef, splitProjectQuery, writeProjectOf } from "../project-ref-request.js";
import { ProjectError } from "../../work-items/project-model.js";
import { COMMENT_PAGE_DEFAULT_LIMIT, COMMENT_PAGE_MAX_LIMIT, WorkItemCommentError, addComment, listComments } from "../../work-items/comments.js";
import { isOwnEmployeeOf } from "../../calendar/privacy/personal-employees.js";
import { dispatchRefusal } from "../../calendar/privacy/dispatch-refusal.js";
import { withDateOnly } from "../../calendar/precision.js";
import { personSlots, visibleFilter, Visibility } from "../../calendar/privacy/readable.js";
import { ownerTimeZone } from "../../calendar/store.js";
import { initDb } from "../../shared/db.js";
import { writeAutoStartRow } from "../../work-items/auto-start.js";
import { assignWorkItem } from "../../work-items/assignment.js";
import { WorkItemCreateIdempotencyConflictError, createWorkItemIdempotent, priorIdempotentCreate } from "../../work-items/create-idempotency.js";
import { holdLiveSignalsUntilCommit } from "../../work-items/live-events.js";
import { isTodoId } from "../../work-items/id.js";
import { memberSourceRef } from "../../work-items/member-identity.js";
import { actorSession } from "../../work-items/origin.js";
import { writeTodoPerson } from "../../work-items/todo-people.js";
import {
  WorkItemIdempotencyConflictError, WorkItemVersionConflictError, createWorkItem, getWorkItem, getWorkItemBySourceRef, getWorkItemTree, queryWorkItems, updateWorkItemConditional,
  type CreateWorkItemInput, type ListWorkItemsFilter, type WorkItem,
} from "../../work-items/store.js";
import { BLOCK_KINDS } from "../../work-items/blocks.js";
import { TransitionError, transition } from "../../work-items/transitions.js";
import { DepartmentArchivedError } from "../../work-items/department-archive.js";
import { TodoDateOrderError } from "../../work-items/start-date.js";
import { workItemTreePayload } from "../work-item-payload.js";
import { readStartAtField, readStoredDate, readWorkItemQueryParams } from "../work-item-query.js";
import { readJsonBody } from "../http-helpers.js";
import { badRequest, json, notFound } from "../route-helpers.js";
import { preSpawnRefusal } from "../todo-dispatch.js";
import { BLOCKED_NEEDS_COMMENT, blockedNeedsTag, blockerCommentFor } from "../../work-items/blocker-comment.js";
import { blockerAddressee } from "../../work-items/blocker-addressee.js";
import { parseMentions } from "../../work-items/mentions.js";
import { memberStartRefusal, ownEmployeeRefusal, startPuttingInProgress } from "../member-start.js";
import { emitTodoProjectionEvent } from "../api.js";
import { heldSessionOfRef } from "../../sessions/held/author.js";
import { executorStanding, refuseUnreadableReplay, startOwed } from "../delegation-retry.js";
import { getHold } from "../../sessions/held/held-sessions.js";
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

const newest = (a: WorkItem, b: WorkItem): number => (a.updatedAt === b.updatedAt ? (a.id < b.id ? -1 : 1) : a.updatedAt < b.updatedAt ? 1 : -1);

/** The pages of each board as one: newest first, the totals added up. */
function mergedPage(pages: ReadonlyArray<ReturnType<typeof queryWorkItems>>, offset: number, limit: number) {
  const merged = pages.flatMap((page) => page.workItems).sort(newest);
  const totals: Record<string, number> = {};
  for (const page of pages) for (const [status, count] of Object.entries(page.totals)) totals[status] = (totals[status] ?? 0) + count;
  const total = pages.reduce((sum, page) => sum + page.total, 0);
  const slice = merged.slice(offset, offset + limit);
  return { workItems: slice, total, totals: totals as never, limit, offset, nextOffset: offset + slice.length < total ? offset + slice.length : null };
}

/** A list's filter as a personal list takes it, and as the member reads their rows. */
function personalFilter(held: HeldContext, filter: ListWorkItemsFilter) {
  const { kept: _kept, home: _home, needsAttentionFor: _attention, needsAttentionOperator: _operator, sprint: _sprint, match: _match, ...withoutMatch } = filter as ListWorkItemsFilter & { sprint?: unknown };
  // A sprint inside `match` is dropped like the `sprint` param: sprints are not something a personal list filters on.
  const kept = _match?.filter((entry) => entry.field !== "sprint");
  // What the member's rows hide, a filter cannot tell either.
  return readFilterAsViewer(kept && kept.length > 0 ? { ...withoutMatch, match: kept } : withoutMatch, held.viewer);
}

/** A list or a search over every board its person is on, by the member's own rules; one board only when it names one. */
export function listTodos(held: HeldContext): void {
  if (!splitProjectQuery(held.res, held.route.url, (department) => held.viewer.holdsBoard(department))) return;
  const parsed = readWorkItemQueryParams(held.route.url);
  if (!parsed.ok) return badRequest(held.res, parsed.error);
  const { filter, limit, offset } = parsed.value;
  const scoped = personalFilter(held, filter);
  const boards = boardsOfMember(held);
  const named = scoped.department ?? scoped.rootDepartment;
  if (named !== undefined && !boards.includes(named)) return json(held.res, memberPagePayload(queryWorkItems({ limit: 0, offset: 0, rootDepartment: "\0" } as never), held.viewer));
  const privacy = new Visibility(held.db, () => ({ kind: "person", slots: personSlots(held.db, held.userId) }));
  const { department: _department, rootDepartment: _root, ...rest } = scoped;
  const pages = (named !== undefined ? [named] : boards).map((board) => queryWorkItems(visibleFilter(privacy, { ...rest, rootDepartment: board, limit: offset + limit, offset: 0 })));
  const listed = onlyBoard(held, [named, ...(scoped.projectBoards ?? [])]);
  json(held.res, { ...memberPagePayload(mergedPage(pages, offset, limit), held.viewer), ...memberProjectFields(held.route.url, listed) });
}

/** The one board a list names, whose projects go beside it; undefined when it names none, several or one not held. */
function onlyBoard(held: HeldContext, named: Array<string | undefined>): string | undefined {
  const [only, ...others] = new Set(named.filter((board): board is string => !!board));
  return only !== undefined && others.length === 0 && held.viewer.holdsBoard(only) ? only : undefined;
}

export function showTodo(held: HeldContext): void {
  const found = readable(held);
  if (found) json(held.res, memberDetailPayload(held.viewer, found.item, heldMayTell(held)));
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

/** A member's agent is told a project's name as its member would be, and as any session is. */
const heldMayTell = (held: HeldContext): MayTell => (department, todoId) =>
  held.viewer.holdsBoard(department) && sessionMayTell(held.session.id, department, todoId);

// ---- writes ---------------------------------------------------------------------------------------------

/** An edit of a Todo that is neither one the employee made nor one it holds. */
class NotMadeOrHeldError extends Error {
  constructor() { super("You may edit a Todo you made or hold"); }
}

/** A move into blocked without the comment that gives its reason. */
class BlockerRefusedError extends Error {}

type Answer = [new (...args: never[]) => Error, (held: HeldContext, err: never) => void];
const ANSWERS: readonly Answer[] = [
  [NotMemberEditableError, (held, err: NotMemberEditableError) => void json(held.res, { error: err.message, code: "todo_not_member_editable" }, 403)],
  [NotMadeOrHeldError, (held, err: NotMadeOrHeldError) => void json(held.res, { error: err.message, code: "todo_not_held" }, 403)],
  [BlockerRefusedError, (held, err: BlockerRefusedError) => badRequest(held.res, err.message)],
  [NotVisibleError, (held) => notFound(held.res)],
  [RoleRefusedError, (held) => void json(held.res, { error: ROLE_REFUSAL }, 403)],
  [WorkItemVersionConflictError, (held, err: WorkItemVersionConflictError) => void json(held.res, { error: "Todo changed since it was loaded.", code: "todo_version_conflict", currentVersion: err.currentVersion }, 409)],
  [WorkItemIdempotencyConflictError, (held, err: WorkItemIdempotencyConflictError) => void json(held.res, { error: "This Todo edit key was already used for a different request.", code: "todo_idempotency_conflict", currentVersion: err.currentVersion }, 409)],
  // Without the Todo the key first made: its person may no longer read it.
  [WorkItemCreateIdempotencyConflictError, (held, err: WorkItemCreateIdempotencyConflictError) => void json(held.res, { error: err.message, code: "todo_create_idempotency_conflict" }, 409)],
  [WorkItemCommentError, (held, err: WorkItemCommentError) => void json(held.res, { error: err.message }, err.code === "comment-not-found" ? 404 : 409)],
  [DepartmentArchivedError, (held, err: DepartmentArchivedError) => void json(held.res, { error: err.message, code: "todo_department_archived", department: err.department }, 409)],
  [TodoDateOrderError, (held, err: TodoDateOrderError) => void json(held.res, { error: err.message, code: "todo_invalid_patch" }, 400)],
  [ProjectError, (held, err: ProjectError) => { const answer = projectErrorAnswer(err)!; json(held.res, answer.body, answer.status); }],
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

/**
 * A retry key as this chat's own, for one kind of write: a retry comes from the chat that made the call. Another chat's
 * equal key, its member's own, and one this chat used for another kind of write are all different keys.
 */
const chatKey = (held: HeldContext, kind: "create" | "edit" | "delegate", key: string): string =>
  scopedKey(actorOfHeld(held), `held-${held.session.id}-${kind}:${key}`);

const CREATE_FIELDS = new Set(["title", "body", "department", "parentId", "priority", "idempotencyKey"]);

interface CreateRequest { input: CreateInput; parent: WorkItem | undefined; board: string }

/** The plain department a create names, its ref split (one of the boards its person holds); undefined once refused. */
function createDepartment(held: HeldContext, ref: unknown): { department: string | undefined } | undefined {
  if (ref !== undefined && typeof ref !== "string") return void badRequest(held.res, "department must be a string");
  if (!ref?.includes(":")) return { department: ref };
  return splitMemberRef(held.req, held.res, ref.trim(), (department) => held.viewer.holdsBoard(department));
}

/** What a create asks for, judged: its body, its parent and the board it lands on. Answers the refusal itself and gives undefined. */
function createRequest(held: HeldContext, body: Record<string, unknown>): CreateRequest | undefined {
  const { department: ref, ...own } = body;
  const named = createDepartment(held, ref);
  if (!named) return undefined;
  const { department } = named;
  const input = parseCreate(own);
  if (!input.ok) return void badRequest(held.res, input.error);
  const parentId = input.value.parentId;
  const parent = parentId && isTodoId(parentId) ? getWorkItem(parentId) : undefined;
  if (parentId && (!parent || !todoAccess(held.db, held.userId, parent))) return void notFound(held.res);
  const placed = boardMayBeWrittenOn(held, department, parent);
  if ("error" in placed) return void json(held.res, { error: placed.error }, 403);
  return { input: input.value, parent, board: placed.board };
}

/** The row a create writes: the session that wrote it is in the reference, which the label of its author is read from (held/annotation.ts). */
function createRow(held: HeldContext, { input, board }: CreateRequest): CreateWorkItemInput {
  const unique = input.key ? `create-${keyDigest(input.key)}` : Math.random().toString(36).slice(2, 10);
  const filed = writeProjectOf(held.req);
  return {
    ...(filed ? { projectId: filed.projectId } : {}),
    title: input.title, body: input.body,
    ...(input.parentId ? {} : { department: board, createdOnBoard: board }),
    source: "connector" as const, sourceRef: memberSourceRef(held.userId, `held-${held.session.id}-${unique}`),
    parentId: input.parentId, ...(input.priority !== undefined ? { priority: input.priority } : {}), createdBy: actorOfHeld(held),
    ...actorSession(held.session.id),
  };
}

/**
 * A keyed create, at most once. A receipt was once kept under the member's key alone, with the chat named only in the
 * Todo's reference, so a create retried from then is answered by it. It is asked only where such a Todo stands: the
 * member's own creates are still kept that way.
 */
function createOnce(held: HeldContext, row: CreateWorkItemInput, key: string) {
  const extras = { autoStart: false };
  const earlier = memberSourceRef(held.userId, `held-${held.session.id}-${keyDigest(key)}`);
  const made = getWorkItemBySourceRef("connector", earlier)
    && priorIdempotentCreate({ ...row, sourceRef: earlier }, scopedKey(actorOfHeld(held), key), extras);
  return made ? { item: made, replayed: true } : createWorkItemIdempotent(row, chatKey(held, "create", key), extras);
}

/** The write itself: the grant and the tree read again in its own transaction, and an auto-start row so the board walk can never take it up. */
function storeCreate(held: HeldContext, db: DatabaseType, request: CreateRequest) {
  const { input, parent, board } = request;
  const actor = actorOfHeld(held);
  if (parent) assertWritableTodo(db, held.userId, parent.id); else assertCollaborator(db, held.userId, board);
  const row = createRow(held, request);
  const result = input.key ? createOnce(held, row, input.key) : { item: createWorkItem(row), replayed: false };
  if (result.replayed) assertVisibleTodo(db, held.userId, result.item);
  else {
    writeAutoStartRow(db, result.item.id, false, result.item.createdAt);
    writeTodoPerson(db, result.item.id, actor, actor, result.item.createdAt);
  }
  return result;
}

/** A Todo on the personal board, or on a shared one where its person may: no assignee, never auto-started, no mention, no hook. */
export async function createTodo(held: HeldContext): Promise<void> {
  const body = await readBody(held);
  if (!body || refuseFields(held, body, CREATE_FIELDS)) return;
  const request = createRequest(held, body);
  if (!request) return;
  const db = initDb();
  try {
    const created = holdLiveSignalsUntilCommit(() => db.transaction(() => storeCreate(held, db, request)).immediate());
    if (!created.replayed) emitTodoProjectionEvent(held.context, created.item.id, "created");
    json(held.res, { workItem: memberWorkItem(withDateOnly(db, getWorkItem(created.item.id)!), held.viewer), ...(created.replayed ? { replayed: true } : {}) }, created.replayed ? 200 : 201);
  } catch (err) {
    answerFailure(held, err);
  }
}

const EDIT_FIELDS = new Set(["title", "body", "priority", "dueAt", "startAt", "expectedVersion", "idempotencyKey"]);

interface EditRequest {
  input: PatchInput;
  times: { dueAt?: string | null; startAt?: string | null; dueDateOnly?: boolean; startDateOnly?: boolean };
  expectedVersion: number;
}

const DUE_REFUSAL = "dueAt must be an ISO 8601 timestamp or null";

/** The due time an edit carries: an instant (a date with no time of day being a whole day), or null to clear; undefined for any other. */
function dueOf(raw: unknown, zone: () => string): { dueAt: string | null; dueDateOnly?: true } | undefined {
  if (raw === null) return { dueAt: null };
  const due = typeof raw === "string" ? readStoredDate(raw.trim(), zone) : undefined;
  return due ? { dueAt: due.instant, ...(due.dateOnly ? { dueDateOnly: true as const } : {}) } : undefined;
}

/**
 * The two times an edit may carry, each read as the ordinary edit reads one: a date or a date-time in its person's time zone,
 * stored as an instant, a date with no time of day being a whole day; null clears. Answers the refusal itself for any other.
 */
function editTimes(held: HeldContext, body: Record<string, unknown>): EditRequest["times"] | undefined {
  const zone = (): string => ownerTimeZone(held.db, held.person, held.context.getConfig());
  const times: EditRequest["times"] = {};
  if (Object.hasOwn(body, "dueAt")) {
    const due = dueOf(body.dueAt, zone);
    if (!due) return void badRequest(held.res, DUE_REFUSAL);
    Object.assign(times, due);
  }
  const start = readStartAtField(body, { zone });
  if (!start.ok) return void badRequest(held.res, start.error);
  if (start.value !== undefined) times.startAt = start.value;
  if (start.dateOnly) times.startDateOnly = true;
  return times;
}

/** What an edit asks for, judged. Answers the refusal itself and gives undefined. */
function editRequest(held: HeldContext, body: Record<string, unknown>): EditRequest | undefined {
  const { expectedVersion, dueAt: _due, startAt: _start, ...rest } = body;
  if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion)) return void json(held.res, { error: "expectedVersion is required", code: "todo_precondition_required" }, 428);
  const times = editTimes(held, body);
  if (!times) return undefined;
  const edits = ["title", "body", "priority"].some((name) => Object.hasOwn(rest, name));
  const key = readKey(rest);
  const timesAlone: Parsed<PatchInput> = key.ok ? { ok: true, value: { fields: {}, editsContent: false, labels: undefined, key: key.value } } : key;
  const input = edits ? parsePatch(rest) : timesAlone;
  if (!input.ok) return void json(held.res, { error: input.error, code: "todo_invalid_patch" }, 400);
  if (!input.value.editsContent && Object.keys(times).length === 0) return void json(held.res, { error: "Todo edit request must contain at least one editable field.", code: "todo_invalid_patch" }, 400);
  return { input: input.value, times, expectedVersion };
}

/** Title, text, priority and times, on a Todo it made or holds, in a tree its person may edit. */
export async function editTodo(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, EDIT_FIELDS)) return;
  const request = editRequest(held, body);
  if (!request) return;
  const { input, times, expectedVersion } = request;
  const db = initDb();
  const actor = actorOfHeld(held);
  try {
    const updated = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      // Read again with the write: what it holds, and who made it, may have changed since the request was routed.
      const current = getWorkItem(found.item.id);
      if (!current || !(madeByOwn(held, current) || holds(held, current))) throw new NotMadeOrHeldError();
      assertWritableTodo(db, held.userId, found.item.id);
      const zone = ownerTimeZone(db, held.person, held.context.getConfig());
      return updateWorkItemConditional(found.item.id, { ...input.fields, ...times }, {
        expectedVersion, actor, sessionId: held.session.id, dateZone: () => zone,
        ...(input.key ? { idempotencyKey: chatKey(held, "edit", input.key) } : {}),
      });
    }).immediate());
    if (!updated) return notFound(held.res);
    if (!updated.replayed) emitTodoProjectionEvent(held.context, found.item.id, "metadata-updated");
    json(held.res, { workItem: memberWorkItem(withDateOnly(db, updated.item), held.viewer), replayed: updated.replayed });
  } catch (err) {
    answerFailure(held, err);
  }
}

/** The words and the comment they reply to, judged; undefined (answered) for any other. */
function commentRequest(held: HeldContext, body: Record<string, unknown>): { text: string; parent: string | null } | undefined {
  const text = typeof body.body === "string" ? body.body : "";
  if (!text.trim()) return void badRequest(held.res, "body is required and must be a non-empty string");
  const parent = body.parentCommentId ?? null;
  if (parent !== null && (typeof parent !== "string" || !/^wic_[0-9a-f]{12}$/.test(parent))) return void badRequest(held.res, "parentCommentId must be a comment ID such as wic_0a1b2c3d4e5f");
  return { text, parent };
}

/** A comment as the employee, for its person: stored as the member's own, so it wakes nobody, mentions nobody and fires no hook. */
export async function commentOnTodo(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, new Set(["body", "parentCommentId"]))) return;
  const request = commentRequest(held, body);
  if (!request) return;
  const db = initDb();
  try {
    const comment = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      assertCommentRole(db, held, getWorkItem(found.item.id)!);
      return addComment({ workItemId: found.item.id, body: request.text, author: actorOfHeld(held), authorKind: "system", parentCommentId: request.parent, sessionId: held.session.id });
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

/** A held session of this member's wrote the Todo into being: any of their own employees', not only this one's. */
function madeByOwn(held: HeldContext, item: WorkItem): boolean {
  const maker = heldSessionOfRef(item.sourceRef);
  return maker !== undefined && getHold(maker)?.person === held.person;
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

/** Why this status may not be set on this Todo by this employee, or undefined: personal board only; held Todos move between executing, blocked, in_review and backlog; `done` is for a sub-Todo below its own. */
function statusRefusal(held: HeldContext, item: WorkItem, to: string): string | undefined {
  const personal = personalBoardFor(held.db, held.person);
  if (personal === undefined || boardOfTodo(item) !== personal) return "A status is changed on its person's personal board only";
  if (to === "done") return belowOwn(held, item) ? undefined : "done is for a sub-Todo below one you hold";
  return holds(held, item) ? undefined : "You may change the status of a Todo you hold";
}

/** The status a request asks for, with its block kind judged; undefined (answered) for any other. */
function statusWanted(held: HeldContext, body: Record<string, unknown>): string | undefined {
  const to = body.status;
  if (typeof to !== "string" || !STATUSES.has(to)) return void badRequest(held.res, "status must be backlog, executing, blocked, in_review or done");
  if (body.blockKind !== undefined && !(BLOCK_KINDS as readonly unknown[]).includes(body.blockKind)) return void badRequest(held.res, `blockKind must be one of ${BLOCK_KINDS.join(", ")}`);
  return to;
}

/**
 * A move into blocked rests on a comment the mover wrote first, which tags who the Todo waits on, as the ordinary route requires.
 * The comment's id (to be recorded with the move), or the refusal; nothing is asked of a Todo that is blocked already.
 */
function blockerFor(held: HeldContext, item: WorkItem, to: string, blockKind: unknown): { blockerCommentId?: string } | { error: string } {
  if (to !== "blocked" || item.status === "blocked") return {};
  const blocker = blockerCommentFor(item.id, { sessionId: held.session.id, employee: held.employee });
  if (!blocker) return { error: BLOCKED_NEEDS_COMMENT };
  if (blockKind !== "dependency") {
    const addressee = blockerAddressee(held.db, item);
    if (!parseMentions(blocker.body).includes(addressee.tag.slice(1))) return { error: blockedNeedsTag(addressee) };
  }
  return { blockerCommentId: blocker.id };
}

/** Status: on its person's personal board only; the Todo it holds goes between executing, blocked, in_review and back to backlog; `done` is for a sub-Todo below its own. */
export async function setStatus(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, new Set(["status", "blockKind"]))) return;
  const to = statusWanted(held, body);
  if (!to) return;
  const item = found.item;
  const refusal = statusRefusal(held, item, to);
  if (refusal) return json(held.res, { error: refusal }, 403);
  const db = initDb();
  try {
    const moved = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      assertWritableTodo(db, held.userId, item.id);
      const blocker = blockerFor(held, getWorkItem(item.id) ?? item, to, body.blockKind);
      if ("error" in blocker) throw new BlockerRefusedError(blocker.error);
      return transition(item.id, to as never, actorOfHeld(held), {
        agent: true, callerSessionId: held.session.id, detail: { ...(blocker.blockerCommentId ? { blockerCommentId: blocker.blockerCommentId } : {}), ...actorSession(held.session.id) },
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

/** Why this Todo may not be given to this employee by this session, or undefined: its own employees only, on the personal board, by the reach rule. */
function assignRefusal(held: HeldContext, item: WorkItem, assignee: unknown): { status: number; body: Record<string, unknown> } | undefined {
  if (typeof assignee !== "string" || !isOwnEmployeeOf(held.db, assignee, held.person)) return { status: 403, body: { error: "A Todo is given to the member's own agents only", code: "personal_employee" } };
  if (!onPersonalBoard(held, item)) return { status: 403, body: { error: "A Todo is given to an agent on its person's personal board only" } };
  const unreached = dispatchRefusal(held.db, item, assignee, starterOf(held));
  return unreached ? { status: 409, body: { error: unreached.message, code: unreached.code } } : undefined;
}

export async function assignTodo(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, new Set(["assignee"]))) return;
  const refusal = assignRefusal(held, found.item, body.assignee);
  if (refusal) return json(held.res, refusal.body, refusal.status);
  const db = initDb();
  try {
    const assigned = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      assertWritableTodo(db, held.userId, found.item.id);
      return assignWorkItem(found.item.id, body.assignee as string, boardOfTodo(found.item), actorOfHeld(held), { actorEmployee: held.employee, ...actorSession(held.session.id), announcesMove: false });
    }).immediate());
    if (!assigned) return notFound(held.res);
    emitTodoProjectionEvent(held.context, found.item.id, "assigned");
    json(held.res, { workItem: memberWorkItem(withDateOnly(db, assigned), held.viewer) });
  } catch (err) {
    answerFailure(held, err);
  }
}

/** Why the colleague this session would start could not take the turn: asked as the member's own Start asks it, before anything is made or moved. */
const cannotRun = (held: HeldContext, employee: string | null | undefined) =>
  (employee ? ownEmployeeRefusal(held.db, held.context.getConfig(), held.person, employee) : undefined);

/** Why this session may not start the Todo's employee now, or undefined: out of its reach, a Todo that is not started, or one that could not take the turn. */
function startRefused(held: HeldContext, item: WorkItem): { status: number; body: object } | undefined {
  const unreached = dispatchRefusal(held.db, item, item.assignee ?? null, starterOf(held));
  if (unreached) return { status: 409, body: { error: unreached.message, code: unreached.code } };
  return memberStartRefusal(held.db, held.userId, item) ?? cannotRun(held, item.assignee);
}

export async function startTodo(held: HeldContext): Promise<void> {
  const found = readable(held);
  const body = found && (await readBody(held));
  if (!found || !body || refuseFields(held, body, new Set(["at"]))) return;
  if (body.at !== undefined) return json(held.res, { error: "A later start is not available to this assistant" }, 403);
  const item = found.item;
  if (!onPersonalBoard(held, item)) return json(held.res, { error: "A Todo is started on its person's personal board only" }, 403);
  const refused = startRefused(held, item);
  if (refused) return json(held.res, refused.body, refused.status);
  const started = startPuttingInProgress(item, held.context, {
    actor: actorOfHeld(held), ...actorSession(held.session.id), by: starterOf(held), behind: behindOf(held), wordsOf: held.session.id,
    emitProjectionEvent: (id, action) => emitTodoProjectionEvent(held.context, id, action),
  });
  json(held.res, started.body, started.status);
}

export { NOT_ON_THE_LIST };

// ---- delegating ----------------------------------------------------------------------------------------

interface DelegateRequest {
  task: string; employee: string; title: unknown; workItemId: unknown; key: string | undefined;
  /** A delegation sent again after its start failed, which goes on with the Todo it made: that Todo's body is the task. */
  resumed?: true;
}

/** What a delegation asks for, judged; undefined (answered) for any other. */
function delegateRequest(held: HeldContext, body: Record<string, unknown>): DelegateRequest | undefined {
  const { task, employee, title, workItemId } = body;
  if (typeof task !== "string" || !task.trim() || task.length > 64 * 1024) return void badRequest(held.res, "task is required and must be a non-empty string");
  if (typeof employee !== "string" || !isOwnEmployeeOf(held.db, employee, held.person)) {
    return void json(held.res, { error: "Work is delegated to the member's own agents only: name one", code: "personal_employee" }, 403);
  }
  const key = readKey(body);
  if (!key.ok) return void badRequest(held.res, key.error);
  return { task, employee, title, workItemId, key: key.value };
}

/** The Todo a delegation names, on the personal board and readable by its person; undefined (answered) when it is not. */
function namedTodo(held: HeldContext, workItemId: unknown): WorkItem | undefined {
  const item = typeof workItemId === "string" && isTodoId(workItemId) ? getWorkItem(workItemId) : undefined;
  if (!item || !todoAccess(held.db, held.userId, item)) return void notFound(held.res);
  if (!onPersonalBoard(held, item)) return void json(held.res, { error: "A Todo is delegated on its person's personal board only" }, 403);
  return item;
}

/** The row of a delegation's new Todo. It is what the request asked for, so its retry key answers that request and no other. */
function delegatedRow(held: HeldContext, { task, title, key }: DelegateRequest, personal: string): CreateWorkItemInput {
  const unique = key ? `delegation-${keyDigest(key)}` : Math.random().toString(36).slice(2, 10);
  return {
    title: (typeof title === "string" && title.trim() ? title : task.split("\n")[0]!).trim().slice(0, 200), body: task,
    department: personal, createdOnBoard: personal, source: "connector",
    sourceRef: memberSourceRef(held.userId, `held-${held.session.id}-${unique}`), createdBy: actorOfHeld(held),
  };
}

/** A new Todo on the personal board for the delegated work, in the member's name, never auto-started. */
function newDelegatedTodo(held: HeldContext, request: DelegateRequest, personal: string, db: DatabaseType): WorkItem {
  const actor = actorOfHeld(held);
  assertCollaborator(db, held.userId, personal);
  const row = delegatedRow(held, request, personal);
  const made = request.key
    ? createWorkItemIdempotent(row, chatKey(held, "delegate", request.key), { delegatee: request.employee }).item
    : createWorkItem(row);
  writeAutoStartRow(db, made.id, false, made.createdAt);
  writeTodoPerson(db, made.id, actor, actor, made.createdAt);
  return made;
}

/**
 * A delegation onto a Todo that exists is judged as the start it ends in, before the Todo is given to anybody: a closed Todo, a tree
 * that is not its member's, one that is already being worked or held back is refused and its assignee is left as it was. Answers
 * the refusal itself and gives false.
 */
function startJudged(held: HeldContext, item: WorkItem, employee: string): boolean {
  const barred = memberStartRefusal(held.db, held.userId, item);
  const refused = barred ?? preSpawnRefusal({ ...item, assignee: employee }, Date.now(), starterOf(held));
  if (!refused) return true;
  json(held.res, refused.body, refused.status);
  return false;
}

/** The Todo a delegation works on (none for a new one), once the employee is judged reachable and able to take the turn; undefined (answered) when it is not. */
function delegatedAt(held: HeldContext, request: DelegateRequest, personal: string): { item: WorkItem | undefined } | undefined {
  const item = request.workItemId === undefined ? undefined : namedTodo(held, request.workItemId);
  if (request.workItemId !== undefined && !item) return undefined;
  const unreached = dispatchRefusal(held.db, item ?? { id: "", rootId: "", department: personal }, request.employee, starterOf(held));
  if (unreached) return void json(held.res, { error: unreached.message, code: unreached.code }, 409);
  if (item && !startJudged(held, item, request.employee)) return undefined;
  const unrunnable = cannotRun(held, request.employee);
  return unrunnable ? void json(held.res, unrunnable.body, unrunnable.status) : { item };
}

/** The Todo an earlier delegation with this key made, if one did; a key that delegation used for another request raises. */
function delegatedBefore(held: HeldContext, request: DelegateRequest, personal: string): WorkItem | undefined {
  const { workItemId, key, employee } = request;
  if (workItemId !== undefined || !key) return undefined;
  return priorIdempotentCreate(delegatedRow(held, request, personal), chatKey(held, "delegate", key), { delegatee: employee });
}

/** A delegation sent again with the key of one that was started is answered as the first was: the Todo it made and the session it started, and nothing more. */
function answerReplay(held: HeldContext, prior: WorkItem): void {
  if (!todoAccess(held.db, held.userId, prior)) return refuseUnreadableReplay(held.res);
  // The Todo was made by this delegation and started at once: the session it started is the first that worked it.
  const { sessionId, status } = executorStanding(prior.id);
  json(held.res, { workItemId: prior.id, sessionId, employee: prior.assignee, status, title: prior.title, replayed: true }, 200);
}

/** The delegation to carry out, which for one whose start failed is a delegation of the Todo it already made; undefined (answered) for a replay. */
function stillToMake(held: HeldContext, request: DelegateRequest, personal: string): DelegateRequest | undefined {
  const prior = delegatedBefore(held, request, personal);
  if (!prior) return request;
  if (!startOwed(prior, request.employee)) return void answerReplay(held, prior);
  return { ...request, workItemId: prior.id, resumed: true };
}

/** The task, for the brief of a Todo that was there before the delegation and is about something else. */
function taskOnTodo({ task, resumed }: DelegateRequest, named: WorkItem | undefined): { promptSuffix?: string } {
  return named && !resumed ? { promptSuffix: `The task you are delegated:\n${task}` } : {};
}

/**
 * Work for one of its person's own employees, tracked: a Todo on the personal board (the one named, or a new one), given to that
 * employee and started. Nothing of the company's is reached: the delegate is one of the member's own, and the Todo stays on their board.
 */
export async function delegateTodo(held: HeldContext): Promise<void> {
  const body = await readBody(held);
  if (!body || refuseFields(held, body, new Set(["task", "employee", "title", "workItemId", "idempotencyKey"]))) return;
  const asked = delegateRequest(held, body);
  if (!asked) return;
  const personal = personalBoardFor(held.db, held.person);
  if (personal === undefined) return json(held.res, { error: "its person has no personal board" }, 403);
  const db = initDb();
  const actor = actorOfHeld(held);
  try {
    const request = stillToMake(held, asked, personal);
    if (!request) return;
    const judged = delegatedAt(held, request, personal);
    if (!judged) return;
    const { item } = judged;
    const { employee } = request;
    const target = holdLiveSignalsUntilCommit(() => db.transaction(() => {
      if (item) assertWritableTodo(db, held.userId, item.id);
      const base = item ?? newDelegatedTodo(held, request, personal, db);
      return base.assignee === employee ? base : assignWorkItem(base.id, employee, personal, actor, { actorEmployee: held.employee, ...actorSession(held.session.id), announcesMove: false }) ?? base;
    }).immediate());
    const started = startPuttingInProgress(target, held.context, {
      actor, ...actorSession(held.session.id), by: starterOf(held), behind: behindOf(held), wordsOf: held.session.id, ...taskOnTodo(request, item), emitProjectionEvent: (id, action) => emitTodoProjectionEvent(held.context, id, action),
    });
    if (!started.ok) return json(held.res, started.body, started.status);
    json(held.res, { workItemId: target.id, sessionId: started.body.sessionId, employee, status: started.body.status, title: target.title }, 201);
  } catch (err) {
    answerFailure(held, err);
  }
}
