import type { Session } from '../shared/types.js';
import { getSession } from '../sessions/registry.js';
import { canMessageSession } from './employee-sessions.js';
import { latestExecutingMoveSessionId } from './event-log.js';
import { listWorkItemRuns } from './runs.js';
import type { WorkItem } from './store.js';

const IN_FLIGHT: ReadonlySet<Session['status']> = new Set(['running', 'waiting']);

/**
 * The employee's session that is working an `executing` Todo without being
 * linked to it.
 *
 * A session carries one Todo link, so one that is busy on another Todo and
 * starts this one by setting its status is linked to this one by nothing: a
 * scan of the Todo's linked sessions cannot see it. Two traces remain. Its run
 * on the Todo's ledger is the record a start now leaves; the newest move into
 * `executing` naming the session is the only one a Todo started before that
 * has. Either counts while the session is the employee's (the assignee's,
 * unless the caller names another) and can still be messaged.
 *
 * Dispatch and delegation both start work on a Todo, so both ask this before
 * spawning a session beside the one already doing it.
 */
export function unlinkedExecutor(
  item: WorkItem,
  employee: string | null | undefined = item.assignee,
): { session: Session; idle: boolean } | undefined {
  if (item.status !== 'executing' || !employee) return undefined;
  const candidates = new Set(listWorkItemRuns(item.id).filter((run) => run.endedAt === null).map((run) => run.sessionId));
  const mover = latestExecutingMoveSessionId(item.id);
  if (mover) candidates.add(mover);
  const sessions = [...candidates]
    .map((id) => getSession(id))
    .filter((session): session is Session => !!session
      && session.employee === employee
      && session.workItemId !== item.id // a link to this Todo is judged by the linked-session scan, review and consult links included
      && canMessageSession(session)
      && (IN_FLIGHT.has(session.status) || session.status === 'idle'));
  const live = sessions.find((session) => IN_FLIGHT.has(session.status));
  if (live) return { session: live, idle: false };
  return sessions[0] ? { session: sessions[0], idle: true } : undefined;
}
