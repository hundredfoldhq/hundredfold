import type { DelegatedActivity, Session, WorkItemLinkRole } from '../shared/types.js';
import { listComments } from '../work-items/comments.js';
import { listWorkItemEvents } from '../work-items/event-log.js';
import { toWorkItemLinkRole } from '../work-items/link-role.js';
import { getWorkItem, type WorkItem } from '../work-items/store.js';
import { openTodoDetachments, type TodoDetachment } from '../work-items/todo-detachments.js';
import { readTreeSessions, readWorkingSessions, type MayRead } from './session-tree-rows.js';
import { isTerminalSession } from '../terminals/session.js';
import { reportedSessionStatus } from './background-work.js';
import { isProbingLimit } from './limit-probe.js';

/**
 * The tree of sessions a Todo caused: the sessions linked to it, and beneath
 * each, the sessions delegated out of it.
 *
 * Both halves of this walk already existed and nothing joined them —
 * `listSessionsByWorkItem` gives the roots, `parent_session_id` gives the
 * edges, and the browser could reach each half one HTTP call at a time. Walking
 * it from the browser is one round trip per node with no bound on depth, so the
 * join lives here and the route answers in one response.
 *
 * The walk itself queries nothing: it is handed the sessions in play, which
 * makes it testable against a hand-built array instead of a database. What to
 * read for one Todo is session-tree-rows.ts.
 *
 * There are deliberately NO tombstone nodes in the tree. A session linked to a
 * work item cannot be hard-deleted — `deleteSession` and `deleteSessions` both
 * carry `WHERE ... work_item_id IS NULL` (registry.ts), and the route refuses
 * in bulk too — so every node reachable here is a row that still exists. The
 * only deletable session is an untracked spawn, and when one of those goes its
 * `parent_session_id` edge goes with it: nothing links its children back to
 * this Todo any more, so grafting them onto a placeholder root would attach
 * unrelated work rather than preserve provenance. A named-but-absent id is
 * still reported, in `directory`, where the Todo itself supplies the id.
 *
 * A session the operator detached from the Todo is not a root and not part of the
 * live tree wherever it hangs (under a live Dispatcher, say): the live walk prunes
 * it, and the `detached` group lists it with its own subtree, walked after the
 * live tree with the same `visited` set so no session appears twice. `totals`
 * count the live tree only.
 */

/** Deeper than a dispatcher → delegate → sub-delegate → reviewer chain with
 *  headroom. A tree past this is a runaway, and the truncation marker is how
 *  the operator gets told about it rather than shown a short tree. */
export const SESSION_TREE_MAX_DEPTH = 6;

/** Well above the 50-node interactivity target the spec measures, so the bound
 *  never fires in the case the success criteria care about. */
export const SESSION_TREE_MAX_NODES = 200;

export interface SessionTreeNode {
  id: string;
  employee: string | null;
  status: string | null;
  title: string | null;
  /** Why this session is attached to the Todo it tracks. A NULL column reads as
   *  `execute` — the meaning it already carries in `link-role.ts`. */
  role: WorkItemLinkRole;
  workItemId: string | null;
  /** True when this session is linked directly to the Todo being viewed. */
  isRootLink: boolean;
  archived: boolean;
  /** The department a scoped employee's session is bound to (FR-008); null otherwise. */
  scopeDepartment: string | null;
  /** The session's post-settle background work, exactly as the session list
   *  carries it. A finished turn with a monitor or sub-agent still running is
   *  not "finished" to the operator, and the chat says so; the tree reads the
   *  same activity rather than guessing from the stored status. */
  backgroundActivity: NonNullable<Session['backgroundActivity']> | null;
  /** Employee sessions still active anywhere below this one. */
  delegatedActivity: DelegatedActivity | null;
  truncated: { reason: 'depth' | 'count' } | null;
  children: SessionTreeNode[];
}

/** Where a node reads its runtime activity from. The caller owns it because
 *  the gateway's in-memory activity (and its staleness rule) lives behind the
 *  API context; the walk stays a pure function of what it is handed. */
export interface SessionTreeActivity {
  backgroundActivity(session: Session): SessionTreeNode['backgroundActivity'];
  delegatedActivity(session: Session): DelegatedActivity | null;
}

export interface SessionDirectoryEntry {
  id: string;
  employee: string | null;
  status: string | null;
  title: string | null;
  archived: boolean;
  /** The Todo names this id but no session row answers to it. Only reachable
   *  for a directly named id (a `created_by`, a comment author): see the note
   *  on tombstones above. */
  missing: boolean;
}

/** What the Todo page may offer for Dispatch: allowed, or the refusal the server would answer with. */
export type SessionTreeDispatch =
  | { allowed: true }
  | { allowed: false; code: string; sessionId?: string; reason: string };

/** A detached root and its subtree, with when and by whom it was detached. */
export interface DetachedSessionNode {
  node: SessionTreeNode;
  detachment: { createdAt: string; createdBy: string; stopped: boolean; role: WorkItemLinkRole };
}

export interface SessionTreeResponse {
  roots: SessionTreeNode[];
  /** Sessions the operator detached from this Todo, each expanded like a root; they are not in `roots` or `totals`. */
  detached: DetachedSessionNode[];
  /** Whether Dispatch would start now: the rail renders this rather than guessing from session liveness. */
  dispatch: SessionTreeDispatch;
  /** Identity for every session id the Todo mentions, tree or not: a session
   *  that MINTED this Todo need not be linked to it, and the Todo page still
   *  has to render its name instead of a raw id. */
  directory: Record<string, SessionDirectoryEntry>;
  truncated: { depth: boolean; count: boolean };
  totals: { nodes: number; live: number };
}

export interface SessionTreeInput {
  todoId: string;
  /** Every session in play — the caller's already-loaded array, not a query. */
  sessions: readonly Session[];
  /** Runtime activity per session; omitted, every node reports none. */
  activity?: SessionTreeActivity;
  /** The Todo's open detachments (see `openTodoDetachments`); none by default. */
  detachments?: readonly Pick<TodoDetachment, 'sessionId' | 'role' | 'createdAt' | 'createdBy' | 'stopped'>[];
  /** The Dispatch answer to carry; the pure builder has no opinion and says allowed. */
  dispatch?: SessionTreeDispatch;
  /** Extra ids the Todo names elsewhere: its `created_by`, its comment authors,
   *  its audit actors. Bare ids, `session:` prefix already stripped. */
  referencedSessionIds?: readonly string[];
}

const LIVE_STATUSES = new Set(['running', 'waiting']);

function isArchived(session: Session): boolean {
  return Boolean(session.archivedAt);
}

/** Stored status, but a limit retry that has shown no output reads `waiting` (limit-probe.ts); background work is carried separately. */
const treeStatus = (s: Session): Session['status'] | null => (s.status === 'running' && isProbingLimit(s.id) ? 'waiting' : s.status ?? null);

function directoryEntry(session: Session): SessionDirectoryEntry {
  return {
    id: session.id,
    employee: session.employee ?? null,
    status: treeStatus(session),
    title: session.title ?? null,
    archived: isArchived(session),
    missing: false,
  };
}

function missingDirectoryEntry(id: string): SessionDirectoryEntry {
  return { id, employee: null, status: null, title: null, archived: false, missing: true };
}

function nodeFor(session: Session, todoId: string, activity: SessionTreeActivity | undefined): SessionTreeNode {
  return {
    id: session.id,
    employee: session.employee ?? null,
    status: treeStatus(session),
    title: session.title ?? null,
    role: toWorkItemLinkRole(session.workItemRole),
    workItemId: session.workItemId ?? null,
    isRootLink: session.workItemId === todoId,
    archived: isArchived(session),
    scopeDepartment: session.scopeDepartment ?? null,
    backgroundActivity: activity?.backgroundActivity(session) ?? null,
    delegatedActivity: activity?.delegatedActivity(session) ?? null,
    truncated: null,
    children: [],
  };
}

/** Children indexed by parent, ordered newest activity first so siblings read
 *  in the same order the session lists elsewhere use. A terminal is no child: its parent is the chat it was
 *  opened from (terminals/session.ts NOT_TERMINAL_SQL). */
function childIndex(sessions: readonly Session[]): Map<string, Session[]> {
  const index = new Map<string, Session[]>();
  for (const session of sessions) {
    const parent = session.parentSessionId;
    if (!parent || isTerminalSession(session)) continue;
    const bucket = index.get(parent);
    if (bucket) bucket.push(session);
    else index.set(parent, [session]);
  }
  for (const bucket of index.values()) {
    bucket.sort((a, b) => String(b.lastActivity ?? '').localeCompare(String(a.lastActivity ?? '')));
  }
  return index;
}

/**
 * Breadth-first so that when a bound bites, what survives is the shallow part
 * of the tree — the part the operator can act on — rather than one deep branch
 * with its siblings missing.
 *
 * `visited` carries the same containment rule `buildDelegatedActivityIndex`
 * already applies to the ancestor walk: `parent_session_id` is a plain nullable
 * column with nothing stopping a cycle, and one tested answer to that is
 * better than two that can drift apart.
 */
interface WalkState {
  visited: Set<string>;
  truncated: { depth: boolean; count: boolean };
  nodes: number;
}

/** What one walk down the tree reads: who hangs under whom, the Todo, the shared state, and the sessions pruned from it. */
interface WalkContext {
  children: ReadonlyMap<string, Session[]>;
  todoId: string;
  state: WalkState;
  activity: SessionTreeActivity | undefined;
  pruned: ReadonlySet<string>;
}

/** One level down from `frontier`, returning the level it produced. Bounded by
 *  the node budget, which is reported on the parent whose children it withheld
 *  rather than applied as a silent slice. */
function expand(frontier: readonly SessionTreeNode[], walk: WalkContext): SessionTreeNode[] {
  const { children, todoId, state, activity, pruned } = walk;
  const next: SessionTreeNode[] = [];
  for (const node of frontier) {
    for (const child of children.get(node.id) ?? []) {
      // A cycle, or a session reachable by two paths: counting it twice would
      // let a node become its own descendant and the walk never finish. A
      // session the operator detached is not part of the live walk, wherever it hangs.
      if (state.visited.has(child.id) || pruned.has(child.id)) continue;
      if (state.nodes >= SESSION_TREE_MAX_NODES) {
        state.truncated.count = true;
        node.truncated = { reason: 'count' };
        break;
      }
      state.visited.add(child.id);
      state.nodes += 1;
      const childNode = nodeFor(child, todoId, activity);
      node.children.push(childNode);
      next.push(childNode);
    }
  }
  return next;
}

/** The depth ceiling, marked on every node that still had children below it. */
function markDepthBound(frontier: readonly SessionTreeNode[], children: ReadonlyMap<string, Session[]>, state: WalkState): void {
  state.truncated.depth = true;
  for (const node of frontier) {
    if (children.has(node.id)) node.truncated = { reason: 'depth' };
  }
}

/** Walk down from `frontier` to the depth bound, marking what the bounds withhold. */
function walkDown(frontier: SessionTreeNode[], walk: WalkContext): void {
  for (let depth = 1; frontier.length > 0; depth += 1) {
    if (depth > SESSION_TREE_MAX_DEPTH) {
      markDepthBound(frontier, walk.children, walk.state);
      break;
    }
    frontier = expand(frontier, walk);
  }
}

/** The live tree's totals, fixed before the detached group is walked. */
function liveTotals(visited: ReadonlySet<string>, byId: ReadonlyMap<string, Session>): SessionTreeResponse['totals'] {
  const live = [...visited].filter((id) => {
    const session = byId.get(id);
    return session ? LIVE_STATUSES.has(reportedSessionStatus(session)) : false;
  }).length;
  return { nodes: visited.size, live };
}

/**
 * The `detached` group: each detached root expanded like a root, after the live walk and with the same
 * `visited` set, so a session reached both ways appears once (in the live tree).
 */
function expandDetached(
  detachments: NonNullable<SessionTreeInput['detachments']>,
  byId: ReadonlyMap<string, Session>,
  walk: WalkContext,
): DetachedSessionNode[] {
  const { state, todoId, activity } = walk;
  const detached: DetachedSessionNode[] = [];
  for (const entry of detachments) {
    const session = byId.get(entry.sessionId);
    if (!session || state.visited.has(session.id)) continue;
    if (state.nodes >= SESSION_TREE_MAX_NODES) {
      state.truncated.count = true;
      break;
    }
    state.visited.add(session.id);
    state.nodes += 1;
    // Its own link is cleared: the role it had comes from the detachment, and it is no root link of the Todo.
    const node = { ...nodeFor(session, todoId, activity), role: entry.role, isRootLink: false };
    detached.push({ node, detachment: { createdAt: entry.createdAt, createdBy: entry.createdBy, stopped: entry.stopped, role: entry.role } });
    walkDown([node], walk);
  }
  return detached;
}

export function buildSessionTree(input: SessionTreeInput): SessionTreeResponse {
  const { todoId, sessions, activity } = input;
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const detachments = input.detachments ?? [];
  const pruned = new Set(detachments.map((entry) => entry.sessionId));

  const roots = sessions
    .filter((session) => session.workItemId === todoId && !pruned.has(session.id))
    .sort((a, b) => String(b.lastActivity ?? '').localeCompare(String(a.lastActivity ?? '')))
    .map((session) => nodeFor(session, todoId, activity));

  const state: WalkState = { visited: new Set(roots.map((node) => node.id)), truncated: { depth: false, count: false }, nodes: roots.length };
  const walk: WalkContext = { children: childIndex(sessions), todoId, state, activity, pruned };
  walkDown(roots, walk);
  const totals = liveTotals(state.visited, byId);
  const detached = expandDetached(detachments, byId, walk);

  const directory: Record<string, SessionDirectoryEntry> = {};
  for (const id of [...state.visited, ...(input.referencedSessionIds ?? [])]) {
    if (directory[id]) continue;
    const session = byId.get(id);
    directory[id] = session ? directoryEntry(session) : missingDirectoryEntry(id);
  }

  return { roots, detached, dispatch: input.dispatch ?? { allowed: true }, directory, truncated: state.truncated, totals };
}

/** Strip the `session:` actor prefix the Todo's comments and audit events carry.
 *  Anything that is not a session actor yields null and is ignored. */
export function sessionIdFromActor(actor: string | null | undefined): string | null {
  if (typeof actor !== 'string' || !actor.startsWith('session:')) return null;
  const id = actor.slice('session:'.length).trim();
  return id || null;
}

/**
 * The route-facing read: gather what the Todo names, then walk.
 *
 * It reads the sessions linked to the Todo, those below them and those the Todo names, and never the whole registry: this is
 * asked each time a Todo is opened, and while it runs the gateway answers nobody (session-tree-rows.ts).
 * Archived sessions are read too: archiving only hides a chat from the lists, and
 * a Todo's link to one must still resolve (flagged `archived`), not read as `missing`.
 */
export function readTodoSessionTree(
  todoId: string,
  /** Given every session that may be working now, and how to read one it reports to. */
  activityFor: ((sessions: readonly Session[], find: (id: string) => Session | undefined) => SessionTreeActivity) | undefined,
  dispatchFor: (item: WorkItem) => SessionTreeDispatch,
  /** Absent while every session is the reader's to see; one that is not goes, with all below it. */
  canSee: MayRead = () => true,
): SessionTreeResponse {
  const item = getWorkItem(todoId);
  const referenced = new Set<string>();
  const add = (actor: string | null | undefined) => {
    const id = sessionIdFromActor(actor);
    if (id) referenced.add(id);
  };
  add(item?.createdBy);
  for (const comment of listComments(todoId, { limit: 200 }).comments) {
    add(comment.author);
    if (comment.sessionId) referenced.add(comment.sessionId);
  }
  for (const event of listWorkItemEvents(todoId)) add(event.actor);
  const detachments = openTodoDetachments(todoId);
  const detachedIds = detachments.map((detachment) => detachment.sessionId);
  for (const id of detachedIds) referenced.add(id);
  // A node at the depth bound is marked when it has something below it, so one level more than is drawn is read.
  const sessions = readTreeSessions({ todoId, detachedIds, namedIds: [...referenced], levels: SESSION_TREE_MAX_DEPTH + 1 }, canSee);
  const working = activityFor && readWorkingSessions(sessions, canSee);
  return buildSessionTree({
    todoId, sessions, activity: working && activityFor(working.sessions, working.find), detachments, referencedSessionIds: [...referenced],
    ...(item ? { dispatch: dispatchFor(item) } : {}),
  });
}
