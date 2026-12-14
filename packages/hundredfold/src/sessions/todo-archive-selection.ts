import type { Session } from '../shared/types.js';
import { isTerminalSession } from '../terminals/session.js';

/**
 * Which sessions to archive when a top-level Todo is done: the sessions that
 * Todo (and every sub-Todo under it) caused, and the sessions delegated out of
 * them, minus the ones that are not the finished work's to retire.
 *
 * A pure function of what the caller hands over, in the style of
 * `session-tree.ts`: the caller has already read the whole session table once
 * (so one request costs one read however many Todos it covers), the extra
 * Todo links, the open detachments and the Todos still open. Nothing here
 * queries, which is also what makes every rule testable against a hand-built
 * array.
 *
 * The walk, per root Todo:
 *   - starts at the sessions linked to a Todo in the tree, minus the ones the
 *     operator detached from it, and goes down `parent_session_id`. That column
 *     is a plain nullable pointer nothing stops from forming a cycle, so the
 *     walk keeps a visited set and ends on one.
 *   - each session reached is judged, in this order:
 *       operator chat  no employee and no parent: the operator's own chat,
 *                      even when it is linked or minted the Todo. Never
 *                      archived and not descended.
 *   - an operator terminal is never reached: its parent is only the chat it
 *     was opened from, so it is no child to walk down to.
 *       detached       the operator detached it from a tree Todo. Skipped, not
 *                      descended: what hangs under it is not this Todo's.
 *       held           linked, by its own Todo link, the employee-session
 *                      record or any run, to a Todo OUTSIDE the tree that is
 *                      not done or cancelled. Another open Todo still needs
 *                      it. Skipped, not descended.
 *       archived       already archived: nothing to do, still descended.
 *       busy           running, waiting or holding queued work: `deferred`, and
 *                      still descended (what hangs under it is judged by the
 *                      same rules).
 *       otherwise      `archive`.
 *   - then a session with a held one anywhere beneath it is held too, and one
 *     with a busy one beneath it (of any verdict) is deferred (see
 *     `holdAboveActive`).
 */

export interface TodoArchiveRoot {
  /** The top-level Todo that is done. */
  rootId: string;
  /** The root and every descendant Todo. */
  treeIds: Iterable<string>;
  /** Sessions with an open detachment from any Todo in the tree. */
  detachedSessionIds: ReadonlySet<string>;
}

export interface TodoArchiveInput {
  roots: readonly TodoArchiveRoot[];
  /** Every session, archived ones included (`listSessions({ includeArchived: true })`). */
  sessions: readonly Session[];
  /** Todos a session is linked to beyond its own `workItemId`: employee-session records and runs. */
  extraLinks: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every Todo that is not done or cancelled. A Todo absent from the set holds nothing. */
  openTodoIds: ReadonlySet<string>;
  /** Running, waiting or holding queued work, as the caller reads it at the moment of asking. */
  isBusy: (session: Session) => boolean;
}

export interface TodoArchiveSkipped {
  operatorChat: number;
  detached: number;
  held: number;
  alreadyArchived: number;
}

export interface TodoArchiveSelection {
  rootId: string;
  /** Idle and unarchived: archive now. */
  archive: string[];
  /** Busy: archive once settled idle with nothing queued. */
  deferred: string[];
  skipped: TodoArchiveSkipped;
}

/** An operator's own chat: it has no employee and nothing it hangs under. */
export function isOperatorChat(session: Pick<Session, 'employee' | 'parentSessionId'>): boolean {
  return !session.employee && !session.parentSessionId;
}

function childIndex(sessions: readonly Session[]): Map<string, Session[]> {
  const index = new Map<string, Session[]>();
  for (const session of sessions) {
    const parent = session.parentSessionId;
    if (!parent || isTerminalSession(session)) continue;
    const bucket = index.get(parent);
    if (bucket) bucket.push(session);
    else index.set(parent, [session]);
  }
  return index;
}

/** Every Todo a session is linked to: its own link and the extra ones. */
function linkedTodoIds(session: Session, extraLinks: TodoArchiveInput['extraLinks']): string[] {
  const ids = new Set(extraLinks.get(session.id) ?? []);
  if (session.workItemId) ids.add(session.workItemId);
  return [...ids];
}

type Verdict = 'operator-chat' | 'detached' | 'held' | 'archived' | 'deferred' | 'archive';

interface RootScope {
  tree: ReadonlySet<string>;
  detached: ReadonlySet<string>;
}

function judge(session: Session, scope: RootScope, input: TodoArchiveInput): Verdict {
  if (isOperatorChat(session)) return 'operator-chat';
  if (scope.detached.has(session.id)) return 'detached';
  const held = linkedTodoIds(session, input.extraLinks).some((id) => !scope.tree.has(id) && input.openTodoIds.has(id));
  if (held) return 'held';
  if (session.archivedAt) return 'archived';
  return input.isBusy(session) ? 'deferred' : 'archive';
}

/** The sessions a verdict does not stop the walk below. */
const DESCENDS: ReadonlySet<Verdict> = new Set(['archived', 'deferred', 'archive']);

const SKIP_COUNTER: Record<Exclude<Verdict, 'archive' | 'deferred'>, keyof TodoArchiveSkipped> = {
  'operator-chat': 'operatorChat', detached: 'detached', held: 'held', archived: 'alreadyArchived',
};

/** What each verdict adds to a root's result. */
function record(result: TodoArchiveSelection, session: Session, verdict: Verdict): void {
  if (verdict === 'archive') result.archive.push(session.id);
  else if (verdict === 'deferred') result.deferred.push(session.id);
  else result.skipped[SKIP_COUNTER[verdict]] += 1;
}

/** The sessions the walk starts from: linked to a Todo in the tree, and not detached from it. */
function walkRoots(input: TodoArchiveInput, scope: RootScope): Session[] {
  return input.sessions.filter((session) => !!session.workItemId && scope.tree.has(session.workItemId) && !scope.detached.has(session.id));
}

interface Reached {
  session: Session;
  verdict: Verdict;
  /** Running, waiting or holding queued work, whatever the verdict: its report still wakes its parent. */
  busy: boolean;
}

/** Whether a session the walk reached is busy. The operator's chat has no parent to wake, so it is never asked. */
function busyOf(session: Session, verdict: Verdict, input: TodoArchiveInput): boolean {
  if (verdict === 'deferred') return true;
  if (verdict === 'archive' || verdict === 'operator-chat') return false;
  return input.isBusy(session);
}

/** The walk, breadth first from `walkRoots`: every session reached, with its verdict. */
function walk(input: TodoArchiveInput, scope: RootScope, children: ReadonlyMap<string, Session[]>): Reached[] {
  const visited = new Set<string>();
  const queue: Session[] = [];
  const visit = (session: Session) => {
    if (visited.has(session.id)) return;
    visited.add(session.id);
    queue.push(session);
  };
  walkRoots(input, scope).forEach(visit);
  const reached: Reached[] = [];
  for (let next = 0; next < queue.length; next += 1) {
    const session = queue[next];
    const verdict = judge(session, scope, input);
    reached.push({ session, verdict, busy: busyOf(session, verdict, input) });
    if (DESCENDS.has(verdict)) (children.get(session.id) ?? []).forEach(visit);
  }
  return reached;
}

/** Every reached session above one of `from`, up `parentSessionId`, within the walk. */
function ancestorsOf(from: Iterable<Reached>, byId: ReadonlyMap<string, Reached>): Set<string> {
  const above = new Set<string>();
  for (const entry of from) {
    let parent = byId.get(entry.session.parentSessionId ?? '');
    // A session already marked has its ancestors marked too, which also ends the climb on a parent cycle.
    while (parent && !above.has(parent.session.id)) {
      above.add(parent.session.id);
      parent = byId.get(parent.session.parentSessionId ?? '');
    }
  }
  return above;
}

/**
 * A session's report wakes its parent, and a parent archived meanwhile would run that turn out of sight. So the
 * sessions above one that will still run are not archived with the tree:
 *   - above a held session, which keeps working for its own open Todo and reports up every turn: held too, and
 *     left alone. Archiving this Todo's sessions again once that Todo is closed picks them up.
 *   - above a busy session, whatever its verdict: deferred, and archived once the whole subtree is at rest.
 * The walk order says nothing about depth (a child linked to a sub-Todo can be a walk root reached before its
 * parent), so each such session marks its ancestors instead of relying on a pass in walk order.
 */
function holdAboveActive(reached: Reached[]): void {
  const byId = new Map(reached.map((entry) => [entry.session.id, entry]));
  const aboveHeld = ancestorsOf(reached.filter((entry) => entry.verdict === 'held'), byId);
  const aboveBusy = ancestorsOf(reached.filter((entry) => entry.busy), byId);
  for (const entry of reached) {
    if (entry.verdict !== 'archive' && entry.verdict !== 'deferred') continue;
    if (aboveHeld.has(entry.session.id)) entry.verdict = 'held';
    else if (aboveBusy.has(entry.session.id)) entry.verdict = 'deferred';
  }
}

function selectForRoot(root: TodoArchiveRoot, input: TodoArchiveInput, children: ReadonlyMap<string, Session[]>): TodoArchiveSelection {
  const scope: RootScope = { tree: new Set(root.treeIds), detached: root.detachedSessionIds };
  const result: TodoArchiveSelection = {
    rootId: root.rootId, archive: [], deferred: [],
    skipped: { operatorChat: 0, detached: 0, held: 0, alreadyArchived: 0 },
  };
  const reached = walk(input, scope, children);
  holdAboveActive(reached);
  for (const { session, verdict } of reached) record(result, session, verdict);
  return result;
}

/** The selection for each root, in the order given. */
export function selectTodoArchiveSessions(input: TodoArchiveInput): TodoArchiveSelection[] {
  const children = childIndex(input.sessions);
  return input.roots.map((root) => selectForRoot(root, input, children));
}

export interface TodoArchiveTotals {
  /** Distinct sessions to archive now. */
  archive: string[];
  /** Distinct busy sessions, each with the root that selected it first. */
  deferred: Array<{ sessionId: string; rootId: string }>;
}

/** Several roots' selections as one: a session two done Todos both reach is counted once. */
export function totalTodoArchiveSelections(selections: readonly TodoArchiveSelection[]): TodoArchiveTotals {
  const archive = new Set<string>();
  const deferred = new Map<string, string>();
  for (const selection of selections) {
    for (const id of selection.archive) archive.add(id);
    for (const id of selection.deferred) if (!deferred.has(id)) deferred.set(id, selection.rootId);
  }
  // A session one root can archive now is not also waiting on another root.
  for (const id of archive) deferred.delete(id);
  return { archive: [...archive], deferred: [...deferred].map(([sessionId, rootId]) => ({ sessionId, rootId })) };
}
