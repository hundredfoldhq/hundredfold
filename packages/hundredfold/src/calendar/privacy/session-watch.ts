import { getSession } from "../../sessions/registry.js";
import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";
import { Visibility, type Reader } from "./readable.js";
import { canReadSession } from "./session-access.js";

/**
 * A connection that goes on streaming one session after it was let in: a terminal, a voice call (FR-078, call C47). The
 * session can be given private content while it is open, and its viewer can lose the board, so each asks again here.
 */

/** A session that cannot be checked is closed. */
function orClosed(sessionId: string, check: () => boolean): boolean {
  try {
    return check();
  } catch (error) {
    logger.warn(`Could not check who may read session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Whether the reader may open the session as things stand. One that is gone is for its connection to end. */
export function sessionOpenTo(sessionId: string, reader: () => Reader): boolean {
  return orClosed(sessionId, () => {
    const session = getSession(sessionId);
    return !session || canReadSession(new Visibility(initDb(), reader), session);
  });
}

export interface SessionWatch {
  /** Asked before anything is sent or taken in. Once false it stays false, and `onClosed` has run. */
  open(): boolean;
  stop(): void;
}

/** How soon a connection that carries nothing is found closed; one that carries something is asked each time. */
export const SESSION_WATCH_SWEEP_MS = 1_000;

const watched = new Set<SessionWatch>();
let sweep: ReturnType<typeof setInterval> | undefined;

function keep(watch: SessionWatch): void {
  watched.add(watch);
  sweep ??= setInterval(() => { for (const each of [...watched]) each.open(); }, SESSION_WATCH_SWEEP_MS);
  sweep.unref?.();
}

function forget(watch: SessionWatch): void {
  watched.delete(watch);
  if (watched.size > 0) return;
  clearInterval(sweep);
  sweep = undefined;
}

/**
 * Moves with every write to the database, by this process or another. Who may read a session is all in there, so the
 * answer holds until this moves: a terminal sends many times a second, and the check itself is several queries.
 */
function writesSoFar(): string {
  const db = initDb();
  return `${db.prepare("SELECT total_changes()").pluck().get()}:${db.pragma("data_version", { simple: true })}`;
}

export function watchSession(sessionId: string, reader: () => Reader, onClosed: () => void): SessionWatch {
  let checkedAt: string | undefined;
  let closed = false;
  const stillOpen = (): boolean => orClosed(sessionId, () => {
    const now = writesSoFar();
    if (now === checkedAt) return true;
    checkedAt = now;
    return sessionOpenTo(sessionId, reader);
  });
  const watch: SessionWatch = {
    open() {
      if (closed || stillOpen()) return !closed;
      closed = true;
      forget(watch);
      onClosed();
      return false;
    },
    stop: () => forget(watch),
  };
  keep(watch);
  return watch;
}
