import type { Session } from '../shared/types.js';

/**
 * Listeners on a session settling: its turn ended and the receipt is written.
 * `settleTurn` is the one place every turn ends, so this is where work that
 * waits for a session to be at rest (archiving it, once its Todo is done)
 * hooks in. A listener never throws into the settle: one that does is dropped
 * on the floor, because the turn it observes is already over.
 */
export type SessionSettledListener = (session: Session) => void;

const listeners = new Set<SessionSettledListener>();

export function addSessionSettledListener(listener: SessionSettledListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifySessionSettled(session: Session): void {
  for (const listener of [...listeners]) {
    try {
      listener(session);
    } catch {
      // Best-effort: see above.
    }
  }
}
