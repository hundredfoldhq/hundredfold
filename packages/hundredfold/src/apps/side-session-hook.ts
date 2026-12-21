import { USER_MESSAGE_INTERRUPTION_REASON, USER_STOP_INTERRUPTION_REASON } from "../sessions/interruption-reasons.js";
import { addSessionSettledListener } from "../sessions/settled-listeners.js";
import { SUPERSEDED_TURN_META_KEY } from "../sessions/turn/superseded.js";
import { ENGINE_SWITCHED_REASON } from "../shared/engine-switch.js";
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
  /** A quick session runs as a plain one, on an engine that cannot drop its tools. */
  ranPlain(session: Session, engine: string): void;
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

export function appQuickRanPlain(session: Session, engine: string): void {
  if (session.source === "app") handler?.ranPlain(session, engine);
}

/** The session was ended, or cut off, with nothing to carry it on: a side session has then failed. */
export function appSessionFailed(session: Session, reason: string | null | undefined): void {
  const error = reason === USER_STOP_INTERRUPTION_REASON ? "the session was stopped" : (reason ?? "the session was interrupted");
  appSessionSettled(session, { error });
}

/** Why an interrupted turn is not the end of the session: a newer message, a move to another engine, or a restart. */
function carriesOn({ lastError, transportMeta }: Session): boolean {
  const reason = lastError ?? "";
  if (reason === USER_MESSAGE_INTERRUPTION_REASON || reason === ENGINE_SWITCHED_REASON || reason.includes("gateway shutting down")) return true;
  return typeof transportMeta?.[SUPERSEDED_TURN_META_KEY] === "string";
}

// An interrupted turn skips the completion path.
addSessionSettledListener((session) => {
  if (session.status === "interrupted" && !carriesOn(session)) appSessionFailed(session, session.lastError);
});
