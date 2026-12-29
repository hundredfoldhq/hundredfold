import type { initDb } from '../shared/db.js';
import { DepartmentBoundaryError, employeeDepartment, holdRefusal, isNonOpenDepartment, LIVE_HOLD_LOOKUPS, mayAgentlessTakeOn, scopeDepartmentOfItem } from './department-scope.js';
import { getWorkItem, type AppendWorkItemEventInput, type UpdateWorkItemInput, type WorkItem } from './store.js';
import { notifyTodoChanged } from './live-events.js';
import { keepProjectMarks } from './project-marks.js';
import { SessionDetachedFromTodoError, TODO_ANCESTRY_CTE_SQL } from './todo-detachments-schema.js';

/**
 * FR-004 and FR-015 at the store's writers, so every caller of them is covered: the
 * operator's metadata pen, the internal update path, creates from any route, apps
 * and cron, and assignment. A Todo's scope is its ROOT's department (FR-002).
 *
 * The rules, for a write that touches a non-open department:
 *   - a sub-task stays in its root's department (no move out of a non-open root, and
 *     none into a non-open department under another root);
 *   - moving a root takes along the sub-tasks that share its department, so the tree
 *     stays whole; a sub-task that already sits elsewhere would straddle the boundary,
 *     so that move is refused and the sub-task named;
 *   - a move never strands a holder: every open Todo in the tree must still be one its
 *     assignee may hold in the new department, or the move is refused naming them;
 *   - a new assignee must be one who may hold the Todo (`mayHoldTodo`).
 * Between open departments nothing changes.
 */

type Db = ReturnType<typeof initDb>;
type Append = (input: AppendWorkItemEventInput) => unknown;

interface TreeRow {
  id: string;
  department: string | null;
  assignee: string | null;
  status: string;
}

function where(department: string | null | undefined): string {
  return department ? `department "${department}"` : 'the company';
}

function rootDepartment(db: Db, item: Pick<WorkItem, 'id' | 'rootId' | 'department'>): string | null {
  return scopeDepartmentOfItem(item, (rootId) => db.prepare('SELECT department FROM work_items WHERE id = ?').get(rootId) as { department: string | null } | undefined);
}

/** Refuses `assignee` on a Todo whose root sits in `rootDept`. */
export function assertMayHold(assignee: string | null | undefined, todoId: string, rootDept: string | null | undefined): void {
  const why = holdRefusal(assignee, todoId, rootDept);
  if (why) throw new DepartmentBoundaryError(why, [{ todo: todoId, assignee: assignee! }]);
}

/** Refuses a non-member (a session with no agent is one) a Todo of a dedicated department, whoever starts it, the operator included. */
export function assertAgentlessMayTakeOn(todo: string, rootDept: string | null | undefined): void {
  if (mayAgentlessTakeOn(rootDept)) return;
  throw new DepartmentBoundaryError(`${todo} is in dedicated department "${rootDept}", which only its own members can work on; delegate to one of them`);
}

/** The create-time hold check: the new Todo's root is its parent's root, or itself. */
export function assertCreateMayHold(db: Db, parent: WorkItem | undefined, department: string | null, held: { assignee?: string | null; workedByNonMember?: boolean }): void {
  const todo = parent ? `a sub-Todo of ${parent.id}` : 'the new Todo';
  const rootDept = parent ? rootDepartment(db, parent) : department;
  if (held.workedByNonMember) assertAgentlessMayTakeOn(todo, rootDept);
  if (held.assignee) assertMayHold(held.assignee, todo, rootDept);
}

function subtaskMoveRefusal(item: WorkItem, rootDept: string | null, next: string | null): DepartmentBoundaryError | null {
  if (next === rootDept || (!isNonOpenDepartment(rootDept) && !isNonOpenDepartment(next))) return null;
  return new DepartmentBoundaryError(
    `${item.id} is a sub-Todo of ${item.rootId} in ${where(rootDept)}, and a sub-Todo shares its root's department while either is not open: it cannot move to ${where(next)}`,
  );
}

function strandedHolders(rows: readonly TreeRow[], next: string | null): Array<{ todo: string; assignee: string }> {
  return rows
    .filter((row) => row.status !== 'done' && row.status !== 'cancelled' && holdRefusal(row.assignee, row.id, next, LIVE_HOLD_LOOKUPS) !== null)
    .map((row) => ({ todo: row.id, assignee: row.assignee! }));
}

interface RootMove {
  cascade: string[];
  tree: string[];
  from: string | null;
  to: string | null;
}

function planRootMove(db: Db, item: WorkItem, next: string | null, assignee: string | null | undefined): RootMove {
  const from = item.department;
  const subtasks = db.prepare('SELECT id, department, assignee, status FROM work_items WHERE root_id = ? AND id != ?').all(item.id, item.id) as TreeRow[];
  const straddling = subtasks.filter((row) => row.department !== from && row.department !== next
    && (isNonOpenDepartment(row.department) || isNonOpenDepartment(next)));
  if (straddling.length > 0) {
    const named = straddling.map((row) => `${row.id} (${where(row.department)})`).join(', ');
    throw new DepartmentBoundaryError(`moving ${item.id} to ${where(next)} would leave sub-Todo(s) ${named} on the other side of a non-open department's boundary. Sub-Todos in ${where(from)} move with ${item.id}; move these into ${where(from)} first`);
  }
  const self: TreeRow = { id: item.id, department: from, assignee: assignee === undefined ? item.assignee : assignee, status: item.status };
  const stranded = strandedHolders([self, ...subtasks], next);
  if (stranded.length > 0) {
    const named = stranded.map((hold) => `${hold.todo} (held by ${hold.assignee})`).join(', ');
    throw new DepartmentBoundaryError(`moving ${item.id} to ${where(next)} would strand Todos whose holders may not hold them there: ${named}. Reassign them first`, stranded);
  }
  return { cascade: subtasks.filter((row) => row.department === from).map((row) => row.id), tree: [item.id, ...subtasks.map((row) => row.id)], from, to: next };
}

function applyRootMove(db: Db, move: RootMove, rootId: string, actor: string | null | undefined, append: Append): void {
  const now = new Date().toISOString();
  const update = db.prepare('UPDATE work_items SET department = ?, updated_at = ?, version = version + 1 WHERE id = ?');
  for (const id of move.cascade) {
    update.run(move.to, now, id);
    append({ workItemId: id, kind: 'note', actor: actor ?? null, detail: { updatedFields: ['department'], department: move.to, movedWithRoot: rootId }, versionEffect: 'companion' });
  }
  // The route announces the Todo it edited; the sub-tasks that moved with it are announced
  // here, once the write has returned, from the row as it then stands (a rolled-back move
  // announces the unchanged row, which is still the truth).
  if (move.cascade.length > 0) {
    setImmediate(() => {
      for (const id of move.cascade) {
        const item = getWorkItem(id);
        if (item) notifyTodoChanged(item, 'metadata-updated', undefined, move.from);
      }
    });
  }
  if (!isNonOpenDepartment(move.from) || move.from === move.to) return;
  // A scoped session working one of these Todos loses sight of it on its next call (the
  // gateway answers 404). The turn finishes; the Todo records that it left the department.
  const placeholders = move.tree.map(() => '?').join(', ');
  const working = db.prepare(`SELECT id, work_item_id FROM sessions WHERE scope_department = ? AND work_item_id IN (${placeholders})`)
    .all(move.from, ...move.tree) as Array<{ id: string; work_item_id: string }>;
  const byTodo = new Map<string, string[]>();
  for (const row of working) byTodo.set(row.work_item_id, [...(byTodo.get(row.work_item_id) ?? []), row.id]);
  for (const [todo, sessions] of byTodo) {
    append({ workItemId: todo, kind: 'escalated', actor: actor ?? null, detail: { reason: 'left-department', department: move.from, movedTo: move.to, sessions }, versionEffect: 'audit' });
  }
}

/**
 * Checks a metadata update against the department boundary, inside the writer's
 * transaction and before its own UPDATE, and moves a root's sub-tasks with it.
 * Throws {@link DepartmentBoundaryError}; the transaction then writes nothing.
 */
export function guardWorkItemUpdate(db: Db, current: WorkItem, input: UpdateWorkItemInput, actor: string | null | undefined, append: Append): void {
  let scopeDepartment = rootDepartment(db, current);
  const next = input.department;
  if (next !== undefined && next !== current.department) {
    if (current.rootId !== current.id) {
      const refusal = subtaskMoveRefusal(current, scopeDepartment, next);
      if (refusal) throw refusal;
    } else {
      // The move is refused or written whole: these marks are rolled back with it.
      keepProjectMarks(db, current.id);
      if (isNonOpenDepartment(current.department) || isNonOpenDepartment(next)) {
        applyRootMove(db, planRootMove(db, current, next, input.assignee), current.id, actor, append);
      }
      scopeDepartment = next;
    }
  }
  if (input.assignee !== undefined && input.assignee !== current.assignee) assertMayHold(input.assignee, current.id, scopeDepartment);
}

/** A system employee (the Dispatcher) runs a Todo's thread without holding it, and `system` is never scoped (FR-006). */
function holdsWhenExecuting(employee: string | null): employee is string {
  return !!employee && employeeDepartment(employee) !== 'system';
}

/**
 * FR-008 and FR-015 at the link, the backstop for every path that starts work on a
 * Todo: a session bound to a department links only to Todos in it, a session
 * linked to execute a Todo must belong to an employee who may hold it, and one with
 * no agent and no binding only consults on a dedicated department's Todo.
 */
export function assertSessionMayLink(db: Db, sessionId: string, todoId: string, role: string, opts: { exceptDetachmentId?: string } = {}): void {
  assertNotDetachedFromTree(db, sessionId, todoId, opts.exceptDetachmentId);
  const session = db.prepare('SELECT employee, scope_department FROM sessions WHERE id = ?').get(sessionId) as
    { employee: string | null; scope_department: string | null } | undefined;
  const item = db.prepare('SELECT id, root_id, department FROM work_items WHERE id = ?').get(todoId) as
    { id: string; root_id: string; department: string | null } | undefined;
  if (!session || !item) return;
  const rootDept = rootDepartment(db, { id: item.id, rootId: item.root_id, department: item.department });
  if (session.scope_department !== null && session.scope_department !== rootDept) {
    throw new DepartmentBoundaryError(`session ${sessionId} is bound to department "${session.scope_department}" and cannot be linked to ${todoId}, which is in ${where(rootDept)}`);
  }
  assertMayWork(session, todoId, rootDept, role);
}

/** Who may be linked to do more than consult: an employee who may hold the Todo, or a session with no agent outside a dedicated department. */
function assertMayWork(session: { employee: string | null; scope_department: string | null }, todoId: string, rootDept: string | null, role: string): void {
  if (role === 'consult') return;
  if (!session.employee && session.scope_department === null) assertAgentlessMayTakeOn(todoId, rootDept);
  if (role === 'execute' && holdsWhenExecuting(session.employee)) assertMayHold(session.employee, todoId, rootDept);
}

/**
 * A session the operator detached from a Todo is not linked to it again, nor to any Todo
 * below it, until it is re-attached: no detached session can become the worker of a Todo it
 * can no longer hear from. A Todo outside that tree is free to take it.
 */
function assertNotDetachedFromTree(db: Db, sessionId: string, todoId: string, exceptDetachmentId?: string): void {
  const held = db.prepare(
    `${TODO_ANCESTRY_CTE_SQL}
     SELECT d.work_item_id FROM work_item_session_detachments d
      WHERE d.session_id = ? AND d.reattached_at IS NULL AND d.id IS NOT ? AND d.work_item_id IN (SELECT id FROM todo_ancestry)
      ORDER BY d.created_at DESC LIMIT 1`,
  ).pluck().get(todoId, sessionId, exceptDetachmentId ?? null) as string | undefined;
  if (held) throw new SessionDetachedFromTodoError(sessionId, held);
}
