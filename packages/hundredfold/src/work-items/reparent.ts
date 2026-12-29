import { initDb } from '../shared/db.js';
import { holdRefusal, isNonOpenDepartment, LIVE_HOLD_LOOKUPS, DepartmentBoundaryError } from './department-scope.js';
import { fillBoardPerson } from './board-person.js';
import { parseTodoId } from './id.js';
import { holdLiveSignalsUntilCommit } from './live-events.js';
import type { WriteOrigin } from './origin.js';
import { addresseeOfParent } from './review-addressee.js';
import { assertDepartmentTakesNewTodos } from './department-archive.js';
import { getWorkItemSprint, holdSprintInTxn } from './sprint-membership.js';
import type { SprintRef } from './sprint-model.js';
import { ReparentSessionDetachedError, TODO_ANCESTRY_CTE_SQL } from './todo-detachments-schema.js';
import { appendWorkItemEvent, getWorkItem, MAX_SUBTASK_DEPTH, type WorkItem } from './store.js';
import { keepProjectMarks } from './project-marks.js';
import { projectIdOfTodo, settleProject } from './project-membership.js';

/**
 * Changing a Todo's parent after creation, in either direction: set it to
 * another Todo (make a sub-task) or clear it (detach to a root). The Todo's own
 * sub-tasks move with it, and `root_id` and `depth` are recomputed for the whole
 * subtree in one transaction.
 *
 * Refused, with nothing written:
 *   - a parent that is the Todo itself or one of its descendants (a cycle);
 *   - a closed parent, as at create: the roll-up gate must not be violable;
 *   - a subtree that would end deeper than the sub-task cap;
 *   - a root that still holds a sprint, unless the new parent's tree is in that
 *     same sprint (the undo of a detach): sub-tasks follow their root's sprint, so
 *     any other sprint has to be cleared first rather than dropped silently;
 *   - a finished Todo leaving a closed sprint's root, which keeps it as its
 *     record, and anything joining a root whose sprint is closed. Open work moving
 *     between sprinted roots follows its new root's sprint, and the event says so;
 *     work detached to a root keeps the open (planned or active) sprint it was
 *     following, so becoming top-level never drops it out of its sprint;
 *   - joining, or detaching into, an archived department, which takes no new Todos;
 *   - a move that would put part of the subtree across a non-open department's
 *     boundary, or strand an assignee in a department they may not hold Todos in
 *     (the department of a Todo is never changed implicitly);
 *   - an `in_review` Todo going under a parent whose owner is an employee: its
 *     review would be addressed to an owner who has not been told.
 *
 * Review state needs no migration. A Todo's review addressee is computed from
 * its parent on read and never stored, so a detached Todo is the operator's to
 * review and a Todo made a sub-task is its new parent owner's, from this write on.
 */

export type ReparentErrorCode = 'not_found' | 'invalid' | 'conflict';

export class ReparentError extends Error {
  constructor(message: string, readonly code: ReparentErrorCode) {
    super(message);
    this.name = 'ReparentError';
  }
}

interface TreeRow {
  id: string;
  parent_id: string | null;
  depth: number;
  department: string | null;
  assignee: string | null;
  status: string;
}

export interface ReparentResult {
  item: WorkItem;
  changed: boolean;
  /** Every Todo whose row moved: the Todo and its descendants. */
  moved: string[];
  /** The Todos whose children changed: the old and new parents. */
  parents: string[];
}

export interface ReparentOptions {
  actor?: string | null;
  origin?: WriteOrigin;
}

function isClosed(status: string): boolean {
  return status === 'done' || status === 'cancelled';
}

function where(department: string | null): string {
  return department ? `department "${department}"` : 'the company';
}

/** `item` and everything beneath it, found by walking parent links inside the
 *  old root's family (a root also holds sibling branches this must not touch). */
function subtreeOf(rows: readonly TreeRow[], itemId: string): TreeRow[] {
  const byParent = new Map<string, TreeRow[]>();
  for (const row of rows) {
    if (row.parent_id) byParent.set(row.parent_id, [...(byParent.get(row.parent_id) ?? []), row]);
  }
  const out: TreeRow[] = [];
  const self = rows.find((row) => row.id === itemId);
  const queue: TreeRow[] = self ? [self] : [];
  while (queue.length > 0) {
    const row = queue.shift()!;
    out.push(row);
    queue.push(...(byParent.get(row.id) ?? []));
  }
  return out;
}

/** Refuse a subtree that would straddle a non-open department boundary, or whose
 *  open holders may not hold Todos in the new root's department. */
function assertSubtreeFits(item: WorkItem, subtree: readonly TreeRow[], rootDepartment: string | null, rootId: string): void {
  const straddling = subtree.filter((row) => row.department !== rootDepartment
    && (isNonOpenDepartment(row.department) || isNonOpenDepartment(rootDepartment)));
  if (straddling.length > 0) {
    const named = straddling.map((row) => `${row.id} (${where(row.department)})`).join(', ');
    throw new DepartmentBoundaryError(
      `${item.id} cannot join ${rootId} in ${where(rootDepartment)}: ${named} would sit across a non-open department's boundary. Move them into ${where(rootDepartment)} first`,
    );
  }
  const stranded = subtree
    .filter((row) => row.assignee && !isClosed(row.status) && holdRefusal(row.assignee, row.id, rootDepartment, LIVE_HOLD_LOOKUPS) !== null)
    .map((row) => ({ todo: row.id, assignee: row.assignee! }));
  if (stranded.length > 0) {
    const named = stranded.map((hold) => `${hold.todo} (held by ${hold.assignee})`).join(', ');
    throw new DepartmentBoundaryError(`${item.id} cannot join ${rootId} in ${where(rootDepartment)}: ${named} may not hold Todos there. Reassign them first`, stranded);
  }
}

function assertNoCycle(item: WorkItem, subtree: readonly TreeRow[], parent: WorkItem): void {
  if (!subtree.some((row) => row.id === parent.id)) return;
  throw new ReparentError(
    parent.id === item.id ? `${item.id} cannot be its own parent` : `${item.id} cannot become a sub-Todo of ${parent.id}, which is already beneath it`,
    'invalid',
  );
}

function assertParentOpen(parent: WorkItem): void {
  if (isClosed(parent.status)) {
    throw new ReparentError(`parent Todo ${parent.id} is ${parent.status} — sub-Todos cannot be added under a closed Todo`, 'invalid');
  }
}

function assertDepthFits(item: WorkItem, subtree: readonly TreeRow[], parent: WorkItem | undefined, shift: number): void {
  const deepest = Math.max(...subtree.map((row) => row.depth)) + shift;
  if (deepest > MAX_SUBTASK_DEPTH) {
    throw new ReparentError(`moving ${item.id} under ${parent?.id} would put a sub-Todo at depth ${deepest} — the sub-Todo tree is capped at depth ${MAX_SUBTASK_DEPTH}`, 'invalid');
  }
}

/** A root that holds its own sprint may only become a sub-task of a Todo whose tree
 *  is in that same open sprint (the undo of a detach); any other sprint has to be
 *  cleared first rather than dropped silently, and a closed sprint keeps its
 *  members as its record. Returns whether the root's own membership is to be
 *  dropped, since the sub-task follows its new root's. */
function ownSprintToDrop(db: ReturnType<typeof initDb>, item: WorkItem, parent: WorkItem): boolean {
  if (item.parentId !== null) return false;
  const own = db.prepare('SELECT sprint_id FROM work_item_sprints WHERE work_item_id = ?').get(item.id) as { sprint_id: string } | undefined;
  if (!own) return false;
  const target = getWorkItemSprint(parent.id);
  if (target?.id === own.sprint_id && target.status !== 'closed') return true;
  throw new ReparentError(`${item.id} is in a sprint, and sub-Todos follow their top-level Todo; take it out of its sprint first`, 'invalid');
}

function assertReviewReachesOwner(item: WorkItem, parent: WorkItem): void {
  if (item.status !== 'in_review') return;
  const next = addresseeOfParent(parent);
  if (next.kind !== 'employee') return;
  const current = addresseeOfParent(item.parentId ? getWorkItem(item.parentId) : undefined);
  if (current.kind === 'employee' && current.employee === next.employee) return;
  throw new ReparentError(
    `${item.id} is in review and ${parent.id} is worked by ${next.employee}, who would not be told: move ${item.id} back to executing, or detach it again, first`,
    'invalid',
  );
}

function assertMayLeaveSprint(item: WorkItem, subtree: readonly TreeRow[], from: SprintRef | null): void {
  if (from?.status === 'closed' && subtree.some((row) => isClosed(row.status))) {
    throw new ReparentError(`${item.id} or a sub-Todo of it is finished in closed sprint "${from.name}", which keeps it as its record`, 'invalid');
  }
}

function assertMayJoinSprint(item: WorkItem, parent: WorkItem | undefined, to: SprintRef | null): void {
  if (to?.status === 'closed') {
    throw new ReparentError(`sprint "${to.name}" is closed; ${item.id} cannot join ${parent?.id}, which is in it`, 'invalid');
  }
}

const sprintIdOf = (ref: SprintRef | null): string | null => (ref ? ref.id : null);

/** The sprint the tree follows before and after, checked and read before the write moves the root. */
function planSprint(item: WorkItem, subtree: readonly TreeRow[], parent: WorkItem | undefined): SprintPlan {
  const from = getWorkItemSprint(item.id);
  // A sub-task detached to a root takes the open sprint it was following, so it
  // does not silently fall out of it. A closed sprint is history: nothing new joins it.
  if (!parent && from && from.status !== 'closed') return { keep: from };
  const to = parent ? getWorkItemSprint(parent.id) : null;
  if (sprintIdOf(from) === sprintIdOf(to)) return {};
  assertMayLeaveSprint(item, subtree, from);
  assertMayJoinSprint(item, parent, to);
  return { change: { from: from ? from.name : null, to: to ? to.name : null } };
}

interface SprintPlan {
  /** The sprint the tree follows before and after, when they differ. */
  change?: { from: string | null; to: string | null };
  /** The open sprint a detached Todo carries with it as its own membership. */
  keep?: SprintRef;
}

/** An archived department takes no new Todos, so a Todo cannot move into its scope either. */
function assertScopeTakesWork(db: ReturnType<typeof initDb>, item: WorkItem, parent: WorkItem | undefined, newRootDepartment: string | null): void {
  const oldRoot = item.rootId === item.id ? item : getWorkItem(item.rootId) ?? item;
  const next = parent ? newRootDepartment : item.department;
  if (next !== oldRoot.department) assertDepartmentTakesNewTodos(db, next);
}

interface Plan {
  subtree: TreeRow[];
  parent: WorkItem | undefined;
  newRootId: string;
  newDepth: number;
  shift: number;
  /** The sprint the tree follows before and after, when they differ. Read before the write moves the root. */
  sprint?: { from: string | null; to: string | null };
  /** An open sprint the detached Todo keeps, written once it is a root. */
  keepSprint?: SprintRef;
  /** The Todo's own sprint membership, dropped as it becomes a sub-task of a Todo in that same sprint. */
  dropOwnSprint?: boolean;
}

/**
 * A session linked to the Todo, or to a Todo in its subtree, that is detached from the new parent or a Todo above it
 * would end up working under work it was told to stop hearing about: refused, for every caller, as data consistency.
 */
function assertNoDetachedSessionMoves(db: ReturnType<typeof initDb>, item: WorkItem, subtree: readonly TreeRow[], parent: WorkItem): void {
  const ids = subtree.map((row) => row.id);
  const held = db.prepare(
    `${TODO_ANCESTRY_CTE_SQL}
     SELECT s.id AS sessionId, d.work_item_id AS workItemId
       FROM sessions s JOIN work_item_session_detachments d ON d.session_id = s.id AND d.reattached_at IS NULL
      WHERE s.work_item_id IN (${ids.map(() => '?').join(', ')}) AND d.work_item_id IN (SELECT id FROM todo_ancestry)
      ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1`,
  ).get(parent.id, ...ids) as { sessionId: string; workItemId: string } | undefined;
  if (held) throw new ReparentSessionDetachedError(held.sessionId, held.workItemId, item.id, parent.id);
}

/** Every refusal that depends on where the Todo lands, before anything is written. */
function assertParentAccepts(db: ReturnType<typeof initDb>, item: WorkItem, subtree: readonly TreeRow[], parent: WorkItem, shift: number): boolean {
  assertNoCycle(item, subtree, parent);
  assertNoDetachedSessionMoves(db, item, subtree, parent);
  assertParentOpen(parent);
  assertDepthFits(item, subtree, parent, shift);
  const dropOwnSprint = ownSprintToDrop(db, item, parent);
  const newRoot = parent.rootId === parent.id ? parent : getWorkItem(parent.rootId) ?? parent;
  assertSubtreeFits(item, subtree, newRoot.department, parent.rootId);
  assertScopeTakesWork(db, item, parent, newRoot.department);
  assertReviewReachesOwner(item, parent);
  return dropOwnSprint;
}

/** Every refusal, in one place, before anything is written. */
function planReparent(db: ReturnType<typeof initDb>, item: WorkItem, parent: WorkItem | undefined): Plan {
  const family = db.prepare('SELECT id, parent_id, depth, department, assignee, status FROM work_items WHERE root_id = ?')
    .all(item.rootId) as TreeRow[];
  const subtree = subtreeOf(family, item.id);
  const newDepth = parent ? parent.depth + 1 : 0;
  const shift = newDepth - item.depth;
  const dropOwnSprint = parent ? assertParentAccepts(db, item, subtree, parent, shift) : false;
  if (!parent) assertScopeTakesWork(db, item, parent, null);
  const sprint = planSprint(item, subtree, parent);
  return {
    subtree, parent, newRootId: parent ? parent.rootId : item.id, newDepth, shift,
    ...(sprint.change ? { sprint: sprint.change } : {}),
    ...(sprint.keep ? { keepSprint: sprint.keep } : {}),
    ...(dropOwnSprint ? { dropOwnSprint } : {}),
  };
}

/** The audit trail: the Todo, each Todo that moved with it, and both parents. */
function recordReparent(item: WorkItem, plan: Plan, options: ReparentOptions): string[] {
  const actor = options.actor ?? null;
  const newParentId = plan.parent?.id ?? null;
  const moved = plan.subtree.filter((row) => row.id !== item.id).map((row) => row.id);
  appendWorkItemEvent({
    workItemId: item.id,
    kind: 'note',
    actor,
    detail: {
      reparented: { from: item.parentId, to: newParentId, rootFrom: item.rootId, rootTo: plan.newRootId, depth: plan.newDepth },
      ...(moved.length > 0 ? { movedWith: moved } : {}),
      ...(plan.sprint ? { sprint: plan.sprint } : {}),
      ...(plan.keepSprint ? { sprintKept: plan.keepSprint.name } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
    },
    versionEffect: 'companion',
  });
  for (const id of moved) {
    appendWorkItemEvent({ workItemId: id, kind: 'note', actor, detail: { reparented: { with: item.id, rootFrom: item.rootId, rootTo: plan.newRootId } }, versionEffect: 'companion' });
  }
  // The old and new parents gain or lose a child, so tree views resort.
  const parents = [item.parentId, newParentId].filter((p): p is string => p !== null);
  for (const parentId of parents) {
    appendWorkItemEvent({
      workItemId: parentId,
      kind: 'note',
      actor,
      detail: { childReparented: { child: item.id, from: item.parentId, to: newParentId } },
      versionEffect: 'state',
    });
  }
  return parents;
}

/** The Todo's own membership once it has moved: kept as a root, or dropped as a sub-task of its sprint's tree. */
function writeOwnSprint(db: ReturnType<typeof initDb>, id: string, plan: Plan): void {
  if (plan.keepSprint) holdSprintInTxn(db, id, plan.keepSprint.id);
  if (plan.dropOwnSprint) db.prepare('DELETE FROM work_item_sprints WHERE work_item_id = ?').run(id);
}

/** The Todo's project once it has moved: its new root's, or as a root the one it was following, if it may keep it. */
function settleMovedProject(db: ReturnType<typeof initDb>, id: string, before: string | null, { actor, origin }: ReparentOptions): void {
  settleProject(db, { id, before, actor: actor ?? null, origin, reason: 'reparented', versionEffect: 'companion' });
}

/**
 * Set `workItemId`'s parent to `parentId`, or clear it with null. A call that
 * changes nothing writes nothing.
 */
export function reparentWorkItem(workItemId: string, parentId: string | null, options: ReparentOptions = {}): ReparentResult {
  const db = initDb();
  const id = parseTodoId(workItemId);
  const newParentId = parentId === null ? null : parseTodoId(parentId);
  const txn = db.transaction((): ReparentResult => {
    const item = getWorkItem(id);
    if (!item) throw new ReparentError(`Todo ${id} not found`, 'not_found');
    if ((item.parentId ?? null) === newParentId) return { item, changed: false, moved: [], parents: [] };
    const parent = newParentId === null ? undefined : getWorkItem(newParentId);
    if (newParentId !== null && !parent) throw new ReparentError(`parent Todo ${newParentId} not found`, 'not_found');

    const plan = planReparent(db, item, parent);
    const projectBefore = projectIdOfTodo(db, id);
    keepProjectMarks(db, id);
    const now = new Date().toISOString();
    const update = db.prepare('UPDATE work_items SET parent_id = ?, root_id = ?, depth = ?, updated_at = ?, version = version + 1 WHERE id = ?');
    for (const row of plan.subtree) {
      update.run(row.id === id ? newParentId : row.parent_id, plan.newRootId, row.depth + plan.shift, now, row.id);
    }
    writeOwnSprint(db, id, plan);
    settleMovedProject(db, id, projectBefore, options);
    // A subtree that lands on a personal board takes the owner as its person; one that leaves keeps what it had.
    fillBoardPerson(db, plan.subtree.map((row) => row.id), { setBy: options.actor ?? 'operator', skipClosed: true });
    const parents = recordReparent(item, plan, options);
    return { item: getWorkItem(id)!, changed: true, moved: plan.subtree.map((row) => row.id), parents };
  });
  return holdLiveSignalsUntilCommit(() => txn.immediate());
}
