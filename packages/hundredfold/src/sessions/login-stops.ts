import { isBoardWalkTurn } from "../board-walk/started-sessions.js";
import { isHeartbeatQueueItem } from "../heartbeats/turn-origin.js";
import { initDb } from "../shared/db.js";
import { linkHealthKey } from "../shared/fallback-chain-health.js";
import { isLoginRefusal, remoteLoginKey } from "../shared/engine-logins.js";
import { logger } from "../shared/logger.js";
import { classifyOpencodeFailure } from "../shared/opencode-failure.js";
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import type { Employee, HundredfoldConfig, Session } from "../shared/types.js";
import { isClaudeAuthFailure } from "./claude-auth-watch.js";
import { enqueueQueueItem, getQueueItem } from "./queue-item-registry.js";
import { rateLimitAccount } from "./rate-limit-account.js";
import { getSession } from "./registry.js";
import type { TurnInput } from "./turn/types.js";

/**
 * Which turns a signed-out login stopped.
 *
 * A turn refused for its login is written down against that exact login (the key the Limits page
 * lists it under), so that signing in can be followed by one press rather than a visit to every
 * session. Only a refusal of the login is recorded: a usage limit waits and resumes by itself.
 */

export interface LoginStop {
  id: number;
  sessionId: string;
  loginKey: string;
  /** The session's attempt when its login was last refused. A session on another attempt has run since. */
  attemptToken: string;
  queueItemId: string | null;
  prompt: string | null;
  attachments: string[];
  stoppedAt: string;
}

type LoginSession = Pick<Session, "engine" | "model" | "transportMeta" | "claudeConfigDir">;

/** The key of the login a session's turns run under now, as the Logins list names it (`EngineLogin.key`). */
export function sessionLoginKey(session: LoginSession, employee: Employee | undefined, config: Pick<HundredfoldConfig, "engines">): string {
  const { engine } = session;
  const { account } = rateLimitAccount(engine, employee, session);
  if (engine === "claude") return account;
  const model = session.model ?? (config.engines as unknown as Record<string, { model?: string } | undefined>)[engine]?.model;
  const base = linkHealthKey({ engine, account, model });
  return isRemoteTarget(employee) ? remoteLoginKey(base, sshDestination(employee)) : base;
}

/** Whether a turn's error says its login was refused, in the words that engine uses for it. */
export function isSignedOutError(engine: string, error: string | null | undefined): boolean {
  if (engine === "claude") return isClaudeAuthFailure(error);
  return engine === "opencode" ? classifyOpencodeFailure(error)?.kind === "auth" : isLoginRefusal(error);
}

/**
 * Turns nobody is owed again: a heartbeat tick (the next one looks for itself) and a board walk's turn (its tools
 * answer only while its tick runs). A session that also owes a real message keeps owing it.
 */
function isOwed(input: TurnInput): boolean {
  return !isBoardWalkTurn(input.session) && !isHeartbeatQueueItem(input.queueItemId);
}

/**
 * The login refused this turn: keep it. What the session already owed moves to this login and attempt with it,
 * since it was refused again. Called before the turn settles, while the attempt is still its own: a turn a stop or
 * a newer message has displaced records nothing. `session` is the row the turn ran on, when that is not the one it began on.
 */
export function recordLoginStop(input: TurnInput, session: Session = input.session, now: Date = new Date()): void {
  try {
    const loginKey = sessionLoginKey(session, input.employee, input.config);
    const db = initDb();
    db.transaction(() => {
      if (getSession(session.id)?.attemptToken !== input.attemptToken) return;
      db.prepare("UPDATE login_stops SET login_key = ?, attempt_token = ? WHERE session_id = ?").run(loginKey, input.attemptToken, session.id);
      if (!isOwed(input)) return;
      const row = input.queueItemId && getQueueItem(input.queueItemId) ? input.queueItemId : null;
      db.prepare(
        `INSERT INTO login_stops (session_id, login_key, attempt_token, queue_item_id, prompt, attachments, stopped_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(queue_item_id) DO UPDATE SET stopped_at = excluded.stopped_at`,
      ).run(session.id, loginKey, input.attemptToken, row, row ? null : input.prompt, JSON.stringify(input.attachments), now.toISOString());
    }).immediate();
  } catch (err) {
    // Bookkeeping: a turn settles whether or not it could be kept for later.
    logger.warn(`Could not keep session ${session.id}'s turn for after a sign-in: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A turn ended. Unless its login refused it (which moved what the session owes onto this attempt), the session has run since: nothing is owed. */
export function forgetLoginStopsBefore(input: Pick<TurnInput, "session" | "attemptToken">): void {
  try {
    initDb().prepare("DELETE FROM login_stops WHERE session_id = ? AND attempt_token <> ?").run(input.session.id, input.attemptToken);
  } catch (err) {
    logger.warn(`Could not clear session ${input.session.id}'s kept turns: ${err instanceof Error ? err.message : String(err)}`);
  }
}

interface LoginStopRow {
  id: number; session_id: string; login_key: string; attempt_token: string;
  queue_item_id: string | null; prompt: string | null; attachments: string | null; stopped_at: string;
}

function toLoginStop(row: LoginStopRow): LoginStop {
  return {
    id: row.id, sessionId: row.session_id, loginKey: row.login_key, attemptToken: row.attempt_token,
    queueItemId: row.queue_item_id, prompt: row.prompt, stoppedAt: row.stopped_at,
    attachments: row.attachments ? JSON.parse(row.attachments) as string[] : [],
  };
}

/** Every owed turn, in the order they were refused. */
export function listLoginStops(): LoginStop[] {
  return (initDb().prepare("SELECT * FROM login_stops ORDER BY id").all() as LoginStopRow[]).map(toLoginStop);
}

export function hasLoginStop(sessionId: string): boolean {
  return initDb().prepare("SELECT 1 FROM login_stops WHERE session_id = ?").get(sessionId) !== undefined;
}

/** Stop keeping a session's turns: they will not be asked for again. */
export function dropLoginStops(sessionId: string): void {
  initDb().prepare("DELETE FROM login_stops WHERE session_id = ?").run(sessionId);
}

/** One owed turn, back in its session's queue and ready to dispatch. */
export interface RearmedTurn { queueItemId: string; attachments: string[] }

/**
 * Take everything a session owes, once. Its own queue rows go back to pending (the same message, bubble and sender), a
 * turn that had none gets one, and the records go with them in the same transaction: a second caller finds
 * nothing, and a gateway that dies right after replays the rows at boot like any others.
 */
export function takeLoginStops(session: Pick<Session, "id" | "sessionKey" | "sourceRef">): RearmedTurn[] {
  const db = initDb();
  const lane = session.sessionKey || session.sourceRef || session.id;
  // The dedupe key bound the send while it was unsettled; a repeat sent since may hold it now.
  const rearm = db.prepare(
    `UPDATE queue_items SET status = 'pending', started_at = NULL, completed_at = NULL, dedupe_key = NULL,
       position = (SELECT COALESCE(MAX(position), 0) + 1 FROM queue_items WHERE session_key = ? AND status = 'pending')
     WHERE id = ? AND status = 'completed'`,
  );
  return db.transaction((): RearmedTurn[] => {
    const stops = (db.prepare("SELECT * FROM login_stops WHERE session_id = ? ORDER BY id").all(session.id) as LoginStopRow[]).map(toLoginStop);
    const turns = stops.flatMap((stop): RearmedTurn[] => {
      const { attachments } = stop;
      if (stop.queueItemId !== null) return rearm.run(lane, stop.queueItemId).changes === 1 ? [{ queueItemId: stop.queueItemId, attachments }] : [];
      return [{ queueItemId: enqueueQueueItem(session.id, lane, stop.prompt ?? "", { internal: true }), attachments }];
    });
    dropLoginStops(session.id);
    return turns;
  }).immediate();
}
