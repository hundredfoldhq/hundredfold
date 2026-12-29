import { employeeStanding } from '../calendar/privacy/personal-employees.js';
import { isPrivateBoard } from '../calendar/privacy/private-board.js';
import { initDb } from '../shared/db.js';
import { isNonOpenDepartment, scopeDepartmentOfItem } from './department-scope.js';
import { canBeDepartment } from './departments.js';
import { projectIdOfTodo, settleProject } from './project-membership.js';
import { assertMayHold } from './department-guard.js';
import { isDepartmentArchived, usableDefaultDepartment } from './department-archive.js';
import { departmentBefore } from './board-of.js';
import { notifyTodoChanged } from './live-events.js';
import { announceTreeBelow } from './tree-announce.js';
import { actorSession, type WriteOrigin } from './origin.js';
import {
  appendWorkItemEvent,
  ensureDepartmentRegistered,
  getWorkItem,
  releaseSelfStartedLinks,
  resolveTodoDepartments,
  STICKY_STATUSES,
  type AppendWorkItemEventInput,
  type WorkItem,
} from './store.js';
import { planOwnership, writeOwnership } from './person-write.js';
import { fillBoardPerson, landingOwner, treeOf } from './board-person.js';
import { storedTodoPerson } from './todo-people.js';
import { todoProvenanceSnapshot, TransitionError, type TransitionResult } from './transitions.js';

/**
 * Assignment: granting ownership. It answers who owns a Todo, never where it
 * sits — the Todo keeps its status, and assigning one starts nothing (a dispatch
 * does). It borrows `transitions.ts`'s audit shape and its live listener rather
 * than inventing a second one. The ownership fields on their own stay separately
 * restorable by the operator pen.
 */

export { OPERATOR_ASSIGNEE } from './operator-assignee.js';

interface Assignment {
  assignee: string | null;
  department: string | null;
  actor?: string | null;
  /** The employee behind a `session:` actor, when the caller knows it. */
  actorEmployee?: string;
  /** The session behind the write, when the actor is not its own name (a board member's employee writes as its member). */
  actorSessionId?: string;
  origin?: WriteOrigin;
  /** Self-started sessions the reassignment took off the Todo. */
  releasedSessions?: string[];
}

/** Assignment leaves the Todo where it sits, so its audit row is a `note`, not
 *  a status change. */
function assignmentEvent(
  item: WorkItem,
  { assignee, department, actor, actorEmployee, actorSessionId, origin, releasedSessions = [] }: Assignment,
): AppendWorkItemEventInput {
  return {
    workItemId: item.id,
    kind: 'note',
    fromStatus: null,
    toStatus: null,
    actor: actor ?? null,
    detail: {
      assignee,
      department,
      ...(actorEmployee ? { actorEmployee } : {}),
      ...actorSession(actorSessionId),
      ...(origin ? { origin } : {}),
      ...(releasedSessions.length > 0 ? { releasedSessions } : {}),
      todoProvenance: todoProvenanceSnapshot({ source: item.source, department, assignee }),
    },
    versionEffect: 'companion',
  };
}

/** Assign a Todo to an employee, or to the operator, or clear its assignee with
 * `null` (back to the unassigned state; the Todo keeps its status and department). Sole owner of assignment: the assign route
 * and delegation are its only callers and carry the roster check. The operator pen instead restores
 * or clears the ownership fields, version-fenced, with no notification. */
export interface AssignWorkItemOptions {
  origin?: WriteOrigin;
  /** The employee behind a `session:` actor, when the caller knows it. */
  actorEmployee?: string;
  /** The session behind the write, when `actor` is not its own name (a board member's employee writes as its member): kept on the audit row. */
  actorSessionId?: string;
  /** The caller announces the Todo's change itself, with where its board was (the assign route does), so the move is not announced twice. */
  announcesMove?: boolean;
}

/**
 * A private board's Todo stays on it (FR-073): following an assignee granted on it would move it off. So does a root
 * in a project, or the assignment would undo its filing.
 */
function keepsItsBoard(db: ReturnType<typeof initDb>, item: WorkItem, rootDepartment: string | null): boolean {
  return isPrivateBoard(db, rootDepartment) || (item.id === item.rootId && projectIdOfTodo(db, item.id) !== null);
}

/** With open departments a Todo follows its assignee's org department, when the
 *  assignee has one. An assignee with none (`@operator`, an engine-only delegate)
 *  gives the Todo nothing to follow, so it stays on its board rather than leaving
 *  it for the company namespace; the Todo edit route (PATCH) already behaves this
 *  way for `@operator`. Under `gateway.todoDepartments` (JIN-1) the department is a
 *  classification, so assignment keeps it and only fills an empty one with the
 *  configured default. Whatever the mode, assignment never moves a Todo across a
 *  non-open department's boundary: a Todo whose ROOT sits in one keeps its
 *  department, for an employee elsewhere, `@operator` and an engine-only delegate
 *  alike. A root in a project keeps its department, which its project belongs to. */
export function departmentAfterAssignment(item: WorkItem, assigneeDepartment: string | null, assignee?: string | null): string | null {
  const rootDepartment = scopeDepartmentOfItem(item, getWorkItem);
  // FR-003: never move a Todo across a non-open boundary, in either direction. A root in a
  // non-open department keeps its Todo there; an open root keeps its Todo out of the
  // assignee's non-open department. Whether that assignee may hold the Todo at all is
  // FR-015 (`mayHoldTodo`), which `assignWorkItem` checks before this.
  if (isNonOpenDepartment(rootDepartment)) return item.department;
  const db = initDb();
  if (keepsItsBoard(db, item, rootDepartment)) return item.department;
  // A Todo given to a person's own employee stays where it is: the employee's board is the person's, and nobody else's Todo
  // follows it there (call C83). The same for a file in a personal department that no row backs, which moves nothing in.
  if (assignee && employeeStanding(db, assignee).kind !== 'ordinary') return item.department;
  const policy = resolveTodoDepartments();
  // An archived department takes no Todos, so assignment never carries one into it: the
  // Todo stays where it is, and the assignee works it from there.
  // Under a closed policy the department is a classification: an empty one is filled with the default, even for a scoped assignee.
  if (policy) return item.department ?? usableDefaultDepartment(db, policy.defaultDepartment);
  if (assigneeDepartment === null) return item.department;
  return mayFollowInto(db, assigneeDepartment) ? assigneeDepartment : item.department;
}

/** Not across a confined department's boundary, into an archived one, or to a name no new department may have. */
function mayFollowInto(db: ReturnType<typeof initDb>, department: string): boolean {
  return !isNonOpenDepartment(department) && !isDepartmentArchived(db, department) && canBeDepartment(db, department);
}

/** Refuses what assignment may not do to `item`. Clearing the assignee has no holder to check, but an
 *  executing Todo has a live attempt and a watch that reads its assignee: clearing it would leave work
 *  running that nobody owns and nothing nudges, so it moves out of executing first. The operator's
 *  metadata pen clears assignees on its own path and is deliberately not held to this: the operator
 *  may take a running Todo off its owner. Otherwise (FR-015) the assignee must be one who may hold a
 *  Todo in its root's department. */
function assertAssignable(item: WorkItem, assignee: string | null): void {
  if (assignee !== null) {
    assertMayHold(assignee, item.id, scopeDepartmentOfItem(item, getWorkItem));
  } else if (item.assignee !== null && item.status === 'executing') {
    throw new TransitionError('conflict', `cannot unassign work item ${item.id} while it is executing — move it to backlog or blocked first`);
  }
}

/**
 * The agent slot's change settles the person with it: the operator kept as the person when an agent is set over
 * `@operator`, and an `@operator` row dropped when the Todo goes back to the operator; a user's row stays (person-write.ts).
 * Assigning can move a root onto another board, and its tree with it; a personal board's owner is every person on it.
 */
function settleOwnershipAfterAssign(db: ReturnType<typeof initDb>, item: WorkItem, assignee: string | null, department: string | null, actorName: string | null | undefined): void {
  const actor = actorName ?? 'operator';
  const owner = landingOwner(db, item, department);
  writeOwnership(db, item, planOwnership(item, storedTodoPerson(db, item.id), { assignee }, owner), { actor, effect: 'companion', append: appendWorkItemEvent });
  if (owner !== null && department !== item.department) {
    fillBoardPerson(db, treeOf(db, item.id), { setBy: actor, skipClosed: true, bumpVersion: true, except: item.id });
  }
}

export function assignWorkItem(
  id: string,
  assignee: string | null,
  assigneeDepartment: string | null,
  actor?: string | null,
  { origin, actorEmployee, actorSessionId, announcesMove }: AssignWorkItemOptions = {},
): WorkItem | undefined {
  const db = initDb();
  /** The department a root's board was in before this assignment moved it, for a board member's feed. */
  let leftBoard: string | null | undefined;
  const txn = db.transaction((): TransitionResult | undefined => {
    const item = getWorkItem(id);
    if (!item) return undefined;
    if (STICKY_STATUSES.has(item.status)) {
      throw new TransitionError('illegal-edge', `cannot assign work item ${id} while it is in terminal state ${item.status}`);
    }
    assertAssignable(item, assignee);
    const department = departmentAfterAssignment(item, assigneeDepartment, assignee);
    if (item.assignee === assignee && item.department === department) {
      return { item, escalated: false };
    }
    if (department !== null) ensureDepartmentRegistered(department); // review F2: same-transaction registry mint
    const now = new Date().toISOString();
    const projectBefore = projectIdOfTodo(db, id);
    const result = db
      .prepare('UPDATE work_items SET assignee = ?, department = ?, updated_at = ?, version = version + 1 WHERE id = ? AND status = ?')
      .run(assignee, department, now, id, item.status);
    if (result.changes === 0) {
      throw new TransitionError('conflict', `work item ${id} changed concurrently (expected status ${item.status})`);
    }
    // A chat that started this Todo for its own employee stops being its
    // executor once the Todo is somebody else's: left linked, its turns would
    // keep the new owner's dispatch refused and keep deriving the Todo's status.
    settleProject(db, { id, before: projectBefore, actor: actor ?? null, origin, versionEffect: 'companion' });
    settleOwnershipAfterAssign(db, item, assignee, department, actor);
    const releasedSessions = releaseSelfStartedLinks(db, id, { exceptEmployee: assignee ?? undefined });
    const event = appendWorkItemEvent(assignmentEvent(item, { assignee, department, actor, actorEmployee, actorSessionId, origin, releasedSessions }));
    leftBoard = departmentBefore(item) !== department ? departmentBefore(item) : undefined;
    return { item: getWorkItem(id)!, escalated: false, event };
  });
  const result = txn()?.item;
  // Whichever writer reached the assignment (the route, delegation), a card that left its board is announced
  // as having done so: the route's own event carries the same fact for the operator's browsers.
  if (result && leftBoard !== undefined && !announcesMove) notifyTodoChanged(result, 'board-moved', undefined, leftBoard);
  // The Todos below a root that changed board read differently too, and their pages are told by an event naming them.
  if (result && leftBoard !== undefined) announceTreeBelow(result.id, leftBoard);
  return result;
}
