import type { Session } from '../shared/types.js';
import { listSessions, listSessionsIn } from './registry.js';

/**
 * The rows a Todo's session tree is built from, each read by an index. The registry keeps every session there has been,
 * archived ones included, so reading all of it for one Todo took seconds on a long-lived instance, and the gateway is one
 * thread: the rest of the Todo's page waited behind it.
 */

/** Whether the reader may see a session. One they may not is as if it were not there, and what hangs below it is not reached. */
export type MayRead = (session: Session) => boolean;

interface TreeQuery {
  todoId: string;
  /** Detached from the Todo, but drawn with what is below them. */
  detachedIds: readonly string[];
  /** Named by the Todo, for the directory alone: nothing is read below them. */
  namedIds: readonly string[];
  /** How far down to read. */
  levels: number;
}

/** The Todo's linked and detached sessions with everything `levels` below them, and the sessions it names. */
export function readTreeSessions({ todoId, detachedIds, namedIds, levels }: TreeQuery, mayRead: MayRead): Session[] {
  const found = new Map<string, Session>();
  /** Keeps what is new and may be read; the answer is what to read below. */
  const keep = (rows: readonly Session[]): string[] => {
    const added = rows.filter((session) => !found.has(session.id) && mayRead(session));
    for (const session of added) found.set(session.id, session);
    return added.map((session) => session.id);
  };
  let frontier = keep([...listSessionsIn('work_item_id', [todoId]), ...listSessionsIn('id', detachedIds)]);
  for (let level = 0; level < levels && frontier.length > 0; level += 1) frontier = keep(listSessionsIn('parent_session_id', frontier));
  keep(listSessionsIn('id', namedIds.filter((id) => !found.has(id))));
  return [...found.values()];
}

/**
 * Every session that may be working now, which a node's "agents working below it" is counted from: those that are not
 * archived, those whose stored status says so, and the tree's own. `find` reads one that such a session reports to.
 */
export function readWorkingSessions(tree: readonly Session[], mayRead: MayRead): { sessions: Session[]; find: (id: string) => Session | undefined } {
  const known = new Map<string, Session>();
  for (const session of [...listSessions(), ...listSessionsIn('status', ['running', 'waiting']), ...tree]) {
    if (!known.has(session.id) && mayRead(session)) known.set(session.id, session);
  }
  return { sessions: [...known.values()], find: (id) => listSessionsIn('id', [id]).find(mayRead) };
}
