import { USER_STOP_INTERRUPTION_REASON } from "../sessions/interruption-reasons.js";
import { addSessionSettledListener } from "../sessions/settled-listeners.js";
import { logger } from "../shared/logger.js";
import type { Session } from "../shared/types.js";

/**
 * How a session's completion reaches the apps runtime. Its own small module, so the completion path imports nothing of
 * how apps are built and run.
 */

export interface SettledTurn {
  result?: string | null;
  error?: string | null;
}

export interface SideSessionHandler {
  settled(session: Session, turn: SettledTurn): void;
}

let handler: SideSessionHandler | null = null;

export function setSideSessionHandler(next: SideSessionHandler | null): void {
  handler = next;
}

/** A turn of a session ended with an answer or an error. Returns without waiting for the app, and never throws into the
 *  completion path. */
export function appSessionSettled(session: Session, turn: SettledTurn): void {
  if (session.source !== "app") return;
  try {
    handler?.settled(session, turn);
  } catch (err) {
    logger.error(`The result of side session ${session.id} could not be kept for its app: ${err instanceof Error ? err.message : err}`);
  }
}

// A stop ends a turn without the completion path, and a side session somebody stopped has failed.
addSessionSettledListener((session) => {
  if (session.status === "interrupted" && session.lastError === USER_STOP_INTERRUPTION_REASON) appSessionSettled(session, { error: "the session was stopped" });
});
