import type { Session } from '../shared/types.js';
import { getSession } from '../sessions/registry.js';
import { canMessageSession, isConsult } from './employee-sessions.js';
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
 * has. Either counts while the session is the assignee's and can still be
 * messaged.
 *
 * Dispatch, delegation and a wake onto the Todo (a mention) all start or reach
 * work on a Todo, so each asks this before spawning a session beside the one
 * already doing it.
 */
export function unlinkedExecutor(item: WorkItem): { session: Session; idle: boolean } | undefined {
  if (item.status !== 'executing' || !item.assignee) return undefined;
  const candidates = new Set(listWorkItemRuns(item.id).filter((run) => run.endedAt === null).map((run) => run.sessionId));
  const mover = latestExecutingMoveSessionId(item.id);
  if (mover) candidates.add(mover);
  const sessions = [...candidates]
    .map((id) => getSession(id))
    .filter((session): session is Session => !!session
      && session.employee === item.assignee
      && session.workItemId !== item.id // a link to this Todo is judged by the linked-session scan, review and consult links included
      && canMessageSession(session)
      && (IN_FLIGHT.has(session.status) || session.status === 'idle'));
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
  const unlinked = unlinkedExecutor(item);
  return unlinked?.session.employee === employee ? unlinked : undefined;
}
