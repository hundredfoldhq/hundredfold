import type { Session } from '../shared/types.js';
import { getSession } from '../sessions/registry.js';
import { canMessageSession, isConsult } from './employee-sessions.js';
import { latestExecutingMove } from './event-log.js';
import { isHookConsultation } from './link-role.js';
import { listWorkItemRuns } from './runs.js';
import { isDetachedFromTodo } from './todo-detachments.js';
import type { WorkItem } from './store.js';

const IN_FLIGHT: ReadonlySet<Session['status']> = new Set(['running', 'waiting']);

/**
 * The session that is working an `executing` Todo without being linked to it:
 * the assignee's own, or a chat with no employee behind it.
 *
 * A session carries one Todo link, so one that is busy on another Todo and
 * starts this one by setting its status is linked to this one by nothing: a
 * scan of the Todo's linked sessions cannot see it. Two traces remain. Its run
 * on the Todo's ledger is the record a start now leaves; the newest move into
 * `executing` naming the session is the only one a Todo started before that
 * has. Either counts while the session is the assignee's and can still be
 * messaged.
 *
 * A chat that has no employee (an operator's own session) is not the assignee's,
 * yet it can create a Todo, hand it to an employee, move it to `executing` itself
 * and keep implementing it, in either order: that move is the only trace, and
 * the assignee's dispatch would start a second producer in the same work tree.
 * Such a session counts through the status move alone, whether or not the Todo
 * has an assignee yet, only while a turn is in flight (one idle between turns
 * has no producer to protect) and only until
 * somebody else changes the assignee: the operator or a manager handing the Todo
 * on releases it, the chat's own assignments do not. A session of another
 * employee still does not count: it has its own standing and its own Todo.
 *
 * Dispatch asks this before starting a Dispatcher beside the session already
 * doing the work. Delegation and a wake onto the Todo (a mention) ask through
 * {@link executorOverConsult}, for the employee's own session only.
 */
export function unlinkedExecutor(item: WorkItem): { session: Session; idle: boolean } | undefined {
  return liveFirst(unlinkedExecutors(item));
}

/** A link to this Todo is judged by the linked-session scan, review and consult links included. A board hook's link to
 *  the Todo it fired for is only a record, so that session is judged here like one with no link. */
function isJudgedByItsLink(session: Session, item: WorkItem): boolean {
  return session.workItemId === item.id && !isHookConsultation(session);
}

/** Every session that counts as working the Todo unlinked; see {@link unlinkedExecutor}. */
function unlinkedExecutors(item: WorkItem): Session[] {
  if (item.status !== 'executing') return [];
  const candidates = new Set(listWorkItemRuns(item.id).filter((run) => run.endedAt === null).map((run) => run.sessionId));
  const move = latestExecutingMove(item.id);
  if (move) candidates.add(move.sessionId);
  // A chat is the executor until somebody else hands the Todo on, assigned or not.
  const chatId = move && !move.handedOnByOther ? move.sessionId : undefined;
  return [...candidates]
    .map((id) => getSession(id))
    .filter((session): session is Session => !!session
      && !isJudgedByItsLink(session, item)
      && !isDetachedFromTodo(session.id, item.id) // the operator took it off this Todo: it was its worker, and is not any more
      && canMessageSession(session)
      && (session.employee
        ? !!item.assignee && session.employee === item.assignee && (IN_FLIGHT.has(session.status) || session.status === 'idle')
        // A chat between turns is the operator thinking, not a producer waiting on a review.
        : session.id === chatId && IN_FLIGHT.has(session.status)));
}

function liveFirst(sessions: Session[]): { session: Session; idle: boolean } | undefined {
  const live = sessions.find((session) => IN_FLIGHT.has(session.status));
  if (live) return { session: live, idle: false };
  return sessions[0] ? { session: sessions[0], idle: true } : undefined;
}

/**
 * The unlinked executor a linked session of `employee` on the Todo gives way to.
 *
 * A session linked to the Todo that works it (or no linked session at all)
 * decides on its own. One that only consults does not: it gives way to the
 * employee's session that is working the Todo without being linked, so a
 * mention reaches the work and a delegation is refused rather than handing the
 * brief and the claim to the consultation beside it. `live` is the employee's
 * live linked session, if any.
 */
export function executorOverConsult(
  item: WorkItem,
  employee: string,
  live: Session | undefined,
): { session: Session; idle: boolean } | undefined {
  if (live && !isConsult(live)) return undefined;
  // The employee's own session, even beside a chat that also holds the Todo.
  return liveFirst(unlinkedExecutors(item).filter((session) => session.employee === employee));
}
