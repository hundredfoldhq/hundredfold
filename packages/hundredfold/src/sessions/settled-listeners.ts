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

/**
 * Listeners on a turn's cost that was recorded after the session had settled without it: a stop settles a session at
 * once, and the turn it cut off is priced when the engine has ended. They are told nothing about who has the session
 * now, so this is no sign that it is at rest.
 */
export type LateTurnCostListener = (sessionId: string) => void;

const lateCostListeners = new Set<LateTurnCostListener>();

export function addLateTurnCostListener(listener: LateTurnCostListener): () => void {
  lateCostListeners.add(listener);
  return () => {
    lateCostListeners.delete(listener);
  };
}

export function notifyLateTurnCost(sessionId: string): void {
  for (const listener of [...lateCostListeners]) {
    try {
      listener(sessionId);
    } catch {
      // Best-effort, as above.
    }
  }
}
