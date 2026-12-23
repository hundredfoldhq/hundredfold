import { isConfinedTurn } from "../calendar/runs/confine.js";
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
 * A turn refused for its login is written down against that exact login (the key the Engines page
 * lists it under), so that signing in can be followed by one press rather than a visit to every
 * session. Only a refusal of the login is recorded: a usage limit waits and resumes by itself.
 */

export interface LoginStop {
  id: number;
  sessionId: string;
  loginKey: string;
  /** The session's attempt when its login was last refused, or the last one since that got no answer. A session on another attempt has run since. */
  attemptToken: string;
  queueItemId: string | null;
  /** Kept for a turn that came with no queue row: a connector's, or a scheduled job's fire. */
  prompt: string | null;
  attachments: string[];
  /** The operator sent it themselves. */
  operatorTurn: boolean;
  stoppedAt: string;
  /** When it was last restarted without getting an answer. */
  triedAt?: string;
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
 * Turns nobody is owed again: a heartbeat tick (the next one looks for itself), and a board walk's or a scheduler run's
 * turn (their tools answer only while the tick or the run is open, and a refused login closed it; the next one plans from
 * what stands then). A session that also owes a real message keeps owing it.
 */
function isOwed(input: TurnInput): boolean {
  return !isConfinedTurn(input.session) && !isHeartbeatQueueItem(input.queueItemId);
}

/** The bookkeeping never fails a turn: it settles whether or not it could be kept for later. */
function quietly(sessionId: string, work: () => void): void {
  try {
    work();
  } catch (err) {
    logger.warn(`Could not keep what session ${sessionId} is owed after a sign-in: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * The login refused this turn: keep it. What the session already owed moves to this login and attempt with it,
 * since it was refused again. Called before the turn settles, while the attempt is still its own: a turn a stop or
 * a newer message has displaced records nothing. `session` is the row the turn ran on, when that is not the one it began on.
 */
export function recordLoginStop(input: TurnInput, session: Session = input.session, now: Date = new Date()): void {
  quietly(session.id, () => {
    const loginKey = sessionLoginKey(session, input.employee, input.config);
    const db = initDb();
    db.transaction(() => {
      const live = getSession(session.id);
      if (live?.attemptToken !== input.attemptToken) return;
      db.prepare("UPDATE login_stops SET login_key = ?, attempt_token = ? WHERE session_id = ?").run(loginKey, input.attemptToken, session.id);
      if (!isOwed(input)) return;
      const row = input.queueItemId && getQueueItem(input.queueItemId) ? input.queueItemId : null;
      db.prepare(
        `INSERT INTO login_stops (session_id, login_key, attempt_token, queue_item_id, prompt, attachments, operator_turn, stopped_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(queue_item_id) DO UPDATE SET stopped_at = excluded.stopped_at, restarted = 0`,
      ).run(session.id, loginKey, input.attemptToken, row, row ? null : input.prompt, JSON.stringify(input.attachments), live.attemptOperatorTurn ? 1 : 0, now.toISOString());
    }).immediate();
  });
}

/** A turn that has ended, and whether the provider answered it. */
export interface EndedTurn { sessionId: string; attemptToken: string; queueItemId?: string; answered: boolean }

/**
 * A turn ended: what its session is owed now.
 *
 * Answered, or stopped by somebody: the session has run since, so nothing it was owed before is. Failed without an
 * answer (its host was down, the engine would not start): it is owed what it was, this turn included if it was itself
 * a restart. Displaced by a newer turn: that one decides. Restarted turns still queued behind this one are their own turns' business.
 */
export function settleLoginStops({ sessionId, attemptToken, queueItemId = "", answered }: EndedTurn): void {
  quietly(sessionId, () => {
    const db = initDb();
    db.transaction(() => {
      const live = getSession(sessionId);
      const current = live?.attemptToken === attemptToken;
      if (!answered && current && live.attemptOutcome === "failed") {
        db.prepare("UPDATE login_stops SET attempt_token = ?, restarted = 0 WHERE session_id = ? AND (restarted = 0 OR queue_item_id = ?)").run(attemptToken, sessionId, queueItemId);
        return;
      }
      // A stand-in that answered for this login can itself have refused the turn after: that is on this attempt, and owed.
      const runSince = answered || (current && live.attemptOutcome !== null);
      if (runSince) db.prepare("DELETE FROM login_stops WHERE session_id = ? AND restarted = 0 AND attempt_token <> ?").run(sessionId, attemptToken);
      // With it, any restart whose row was withdrawn before its turn came.
      db.prepare(
        `DELETE FROM login_stops WHERE session_id = ? AND restarted = 1
           AND (queue_item_id = ? OR queue_item_id NOT IN (SELECT id FROM queue_items WHERE status IN ('pending', 'running')))`,
      ).run(sessionId, queueItemId);
    }).immediate();
  });
}

interface LoginStopRow {
  id: number; session_id: string; login_key: string; attempt_token: string; queue_item_id: string | null; prompt: string | null;
  attachments: string | null; operator_turn: number; stopped_at: string; tried_at: string | null;
}

function toLoginStop(row: LoginStopRow): LoginStop {
  return {
    id: row.id, sessionId: row.session_id, loginKey: row.login_key, attemptToken: row.attempt_token,
    queueItemId: row.queue_item_id, prompt: row.prompt, stoppedAt: row.stopped_at, operatorTurn: row.operator_turn === 1,
    attachments: row.attachments ? JSON.parse(row.attachments) as string[] : [],
    ...(row.tried_at ? { triedAt: row.tried_at } : {}),
  };
}

/** Every owed turn, in the order they were refused. Not one already restarted and waiting for its answer. */
export function listLoginStops(): LoginStop[] {
  return (initDb().prepare("SELECT * FROM login_stops WHERE restarted = 0 ORDER BY id").all() as LoginStopRow[]).map(toLoginStop);
}

export function hasLoginStop(sessionId: string): boolean {
  return initDb().prepare("SELECT 1 FROM login_stops WHERE session_id = ? AND restarted = 0").get(sessionId) !== undefined;
}

/** The restarted turn a queue row carries, until it is answered. */
export function restartedTurn(queueItemId: string | undefined): LoginStop | undefined {
  if (!queueItemId) return undefined;
  const row = initDb().prepare("SELECT * FROM login_stops WHERE queue_item_id = ? AND restarted = 1").get(queueItemId) as LoginStopRow | undefined;
  return row && toLoginStop(row);
}

/** Whether the turn came with no queue row: on a scheduled job's session, the fire itself and not a message sent to it since. */
export function isKeptPrompt(stop: LoginStop | undefined): boolean {
  return stop !== undefined && stop.prompt !== null;
}

/** Stop keeping a session's turns: they will not be asked for again. */
export function dropLoginStops(sessionId: string): void {
  initDb().prepare("DELETE FROM login_stops WHERE session_id = ? AND restarted = 0").run(sessionId);
}

/**
 * Put everything a session owes back in its queue, once, and return the rows to dispatch. Its own queue rows go back to
 * pending (the same message, bubble and sender), and a turn that had none gets one. Marking them restarted is in the same
 * transaction: a second caller finds nothing, and a gateway that dies right after replays the rows at boot.
 */
export function takeLoginStops(session: Pick<Session, "id" | "sessionKey" | "sourceRef">, now: Date = new Date()): string[] {
  const db = initDb();
  const lane = session.sessionKey || session.sourceRef || session.id;
  // The dedupe key bound the send while it was unsettled; a repeat sent since may hold it now.
  const rearm = db.prepare(
    `UPDATE queue_items SET status = 'pending', started_at = NULL, completed_at = NULL, dedupe_key = NULL,
       position = (SELECT COALESCE(MAX(position), 0) + 1 FROM queue_items WHERE session_key = ? AND status = 'pending')
     WHERE id = ? AND status = 'completed'`,
  );
  const restart = db.prepare("UPDATE login_stops SET queue_item_id = ?, restarted = 1, tried_at = ? WHERE id = ?");
  return db.transaction((): string[] => {
    const stops = (db.prepare("SELECT * FROM login_stops WHERE session_id = ? AND restarted = 0 ORDER BY id").all(session.id) as LoginStopRow[]).map(toLoginStop);
    const rows = stops.flatMap((stop): string[] => {
      if (stop.queueItemId !== null && rearm.run(lane, stop.queueItemId).changes !== 1) return [];
      const row = stop.queueItemId ?? enqueueQueueItem(session.id, lane, stop.prompt ?? "", {
        internal: true,
        // Its record does not say which of the words the sender wrote.
        dispatch: { attachments: stop.attachments, speechDerived: false, typed: false },
      });
      restart.run(row, now.toISOString(), stop.id);
      return [row];
    });
    dropLoginStops(session.id);
    return rows;
  }).immediate();
}
