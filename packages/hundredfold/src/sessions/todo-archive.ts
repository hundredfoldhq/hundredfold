import { initDb } from '../shared/db.js';
import type { GatewayEmit } from '../shared/gateway-events.js';
import type { Session } from '../shared/types.js';
import { getWorkItem } from '../work-items/store.js';
import { employeeSessionsTable } from '../work-items/employee-sessions.js';
import { countPendingQueueItemsByKey } from './queue-item-registry.js';
import { archiveSession, getSession, listSessions } from './registry.js';
import { reportedSessionStatus } from './background-work.js';
import { addPendingArchive, deletePendingArchive, getPendingArchive, listPendingArchives } from './todo-archive-pending.js';
import {
  selectTodoArchiveSessions, totalTodoArchiveSelections, type TodoArchiveRoot, type TodoArchiveSelection, type TodoArchiveTotals,
} from './todo-archive-selection.js';

/**
 * Archiving the session trees of finished top-level Todos: the reads that feed
 * the pure selection (`todo-archive-selection.ts`), the archive itself, and the
 * deferral of sessions that are busy when their Todo is done.
 *
 * Archive only, never delete. A busy session is never stopped or interrupted:
 * it is queued in `session_archive_pending` and archived by `archivePendingSession`
 * when it next settles idle with nothing queued.
 */

export interface TodoArchiveEnv {
  emit: GatewayEmit;
  /** Starts one request's busy check: it reads the durable queue once, then judges each session against it. */
  busyCheck: () => (session: Session) => boolean;
  /** How many turns the in-process queue holds for a session key, the running one excluded. */
  pendingInMemory: (sessionKey: string) => number;
}

/** Running or waiting (background work included), or holding queued work. */
export function createBusyCheck(env: Pick<TodoArchiveEnv, 'pendingInMemory'>): TodoArchiveEnv['busyCheck'] {
  return () => {
    const queued = countPendingQueueItemsByKey();
    return (session) => {
      const status = reportedSessionStatus(session);
      if (status === 'running' || status === 'waiting') return true;
      const key = session.sessionKey || session.sourceRef;
      return (queued.get(key) ?? 0) > 0 || env.pendingInMemory(key) > 0;
    };
  };
}

interface TodoRow { id: string; parent_id: string | null; status: string; department: string | null }

/** What the gateway knows about the Todos, read once: the trees, who is open, and the done roots. */
interface TodoGraph {
  children: Map<string, string[]>;
  open: Set<string>;
  doneRoots: Array<{ id: string; department: string | null }>;
}

function readTodoGraph(): TodoGraph {
  const rows = initDb().prepare('SELECT id, parent_id, status, department FROM work_items').all() as TodoRow[];
  const graph: TodoGraph = { children: new Map(), open: new Set(), doneRoots: [] };
  for (const row of rows) {
    if (row.status !== 'done' && row.status !== 'cancelled') graph.open.add(row.id);
    if (row.parent_id) {
      const bucket = graph.children.get(row.parent_id);
      if (bucket) bucket.push(row.id);
      else graph.children.set(row.parent_id, [row.id]);
    } else if (row.status === 'done') graph.doneRoots.push({ id: row.id, department: row.department });
  }
  return graph;
}

/** The root and every Todo beneath it. The visited set bounds a malformed parent loop. */
function treeOf(rootId: string, children: ReadonlyMap<string, string[]>): string[] {
  const seen = new Set([rootId]);
  const order = [rootId];
  for (let next = 0; next < order.length; next += 1) {
    for (const child of children.get(order[next]) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      order.push(child);
    }
  }
  return order;
}

/** Every open detachment, by the Todo it detaches from: one read for any number of Todos. */
function openDetachmentsByTodo(): Map<string, Set<string>> {
  const rows = initDb().prepare(
    'SELECT work_item_id AS todoId, session_id AS sessionId FROM work_item_session_detachments WHERE reattached_at IS NULL',
  ).all() as Array<{ todoId: string; sessionId: string }>;
  const byTodo = new Map<string, Set<string>>();
  for (const { todoId, sessionId } of rows) {
    const bucket = byTodo.get(todoId);
    if (bucket) bucket.add(sessionId);
    else byTodo.set(todoId, new Set([sessionId]));
  }
  return byTodo;
}

/** The Todos a session is tied to beyond its own link: its employee-session records and every run it made. */
function extraLinksBySession(): Map<string, Set<string>> {
  const db = employeeSessionsTable();
  const rows = db.prepare(
    `SELECT session_id AS sessionId, work_item_id AS todoId FROM work_item_employee_sessions
     UNION SELECT session_id, work_item_id FROM work_item_runs`,
  ).all() as Array<{ sessionId: string; todoId: string }>;
  const links = new Map<string, Set<string>>();
  for (const { sessionId, todoId } of rows) {
    const bucket = links.get(sessionId);
    if (bucket) bucket.add(todoId);
    else links.set(sessionId, new Set([todoId]));
  }
  return links;
}

export interface TodoArchivePlan {
  selections: TodoArchiveSelection[];
  totals: TodoArchiveTotals;
}

/** The roots to consider and the graph they were read from. */
function rootsFor(graph: TodoGraph, rootIds: readonly string[], detachments: ReadonlyMap<string, ReadonlySet<string>>): TodoArchiveRoot[] {
  return rootIds.map((rootId) => {
    const treeIds = treeOf(rootId, graph.children);
    const detachedSessionIds = new Set<string>();
    for (const id of treeIds) for (const sessionId of detachments.get(id) ?? []) detachedSessionIds.add(sessionId);
    return { rootId, treeIds, detachedSessionIds };
  });
}

function planFor(graph: TodoGraph, rootIds: readonly string[], env: TodoArchiveEnv): TodoArchivePlan {
  const selections = selectTodoArchiveSessions({
    roots: rootsFor(graph, rootIds, openDetachmentsByTodo()),
    sessions: listSessions({ includeArchived: true }),
    extraLinks: extraLinksBySession(),
    openTodoIds: graph.open,
    isBusy: env.busyCheck(),
  });
  return { selections, totals: totalTodoArchiveSelections(selections) };
}

/** What archiving these done top-level Todos would do, with no writes. */
export function planTodoArchive(rootIds: readonly string[], env: TodoArchiveEnv): TodoArchivePlan {
  return planFor(readTodoGraph(), rootIds, env);
}

/** The top-level done Todos of a board (every board when none is named), and what archiving them would do. */
export function planDoneTodoArchive(env: TodoArchiveEnv, department?: string): TodoArchivePlan & { todos: number } {
  const graph = readTodoGraph();
  const rootIds = graph.doneRoots.filter((root) => department === undefined || root.department === department).map((root) => root.id);
  return { todos: rootIds.length, ...planFor(graph, rootIds, env) };
}

/** Archive one session and tell every browser. The one place a Todo-driven archive is written. */
export function archiveForTodoDone(sessionId: string, emit: GatewayEmit): boolean {
  if (!archiveSession(sessionId)) return false;
  emit('session:updated', { sessionId });
  emit('session:archived', { sessionId, reason: 'todo-done' });
  return true;
}

/** Archive what a plan selected now and queue what it deferred. Returns what it did. */
export function applyTodoArchive(plan: TodoArchivePlan, env: TodoArchiveEnv): { archived: string[]; deferred: string[] } {
  const archived = plan.totals.archive.filter((id) => archiveForTodoDone(id, env.emit));
  for (const id of archived) deletePendingArchive(id);
  for (const { sessionId, rootId } of plan.totals.deferred) addPendingArchive(sessionId, rootId);
  return { archived, deferred: plan.totals.deferred.map((entry) => entry.sessionId) };
}

/** A top-level Todo just became done: archive its tree. Never throws into the write that made it so. */
export function archiveDoneTodoTree(rootId: string, env: TodoArchiveEnv): void {
  try {
    applyTodoArchive(planTodoArchive([rootId], env), env);
  } catch {
    // A failed archive leaves the sessions where they were; the bulk action finds them later.
  }
}

/**
 * A queued session settled, or the gateway booted: archive it if it asked to be, once it
 * is idle with nothing queued, the Todo is still done and the session still selected.
 * The row goes either way, except while the session is still busy: the next settle asks again.
 */
export function archivePendingSession(sessionId: string, env: TodoArchiveEnv): 'archived' | 'dropped' | 'busy' | 'none' {
  const pending = getPendingArchive(sessionId);
  if (!pending) return 'none';
  const session = getSession(sessionId);
  if (!session) {
    deletePendingArchive(sessionId);
    return 'dropped';
  }
  if (env.busyCheck()(session)) return 'busy';
  const root = getWorkItem(pending.rootWorkItemId);
  if (!root || root.status !== 'done' || root.parentId !== null) {
    deletePendingArchive(sessionId);
    return 'dropped';
  }
  const selection = planTodoArchive([root.id], env).selections[0];
  deletePendingArchive(sessionId);
  if (!selection?.archive.includes(sessionId)) return 'dropped';
  archiveForTodoDone(sessionId, env.emit);
  return 'archived';
}

/** Every pending row, once: the gateway just booted, or a periodic sweep. */
export function recheckPendingArchives(env: TodoArchiveEnv): number {
  let archived = 0;
  for (const { sessionId } of listPendingArchives()) {
    try {
      if (archivePendingSession(sessionId, env) === 'archived') archived += 1;
    } catch {
      // One bad row does not stop the others.
    }
  }
  return archived;
}
