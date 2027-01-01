import { getSession, getSessionDeliveryByQueueItemId, RESTART_ACK_META_KEY, RESTART_RESUME_META_KEY, updateSession } from "./registry.js";
import { RESTART_RESUME_DELIVERY_KIND, restartWakeIsComing } from "./restart-resume-window.js";
import { initDb } from "../shared/db.js";
import type { JsonObject, Session } from "../shared/types.js";

/**
 * A scheduled job's run that a gateway restart cuts off, and the turn that finishes it.
 *
 * Only the run's answer goes where the job delivers; anything else said in the job's chat stays there. Each turn
 * carrying the run stamps its attempt, and the restart records a stamped attempt it cut off. While that is still the
 * chat's latest attempt the run is owed an answer. Every turn mints a new attempt, so a turn on someone else's words
 * ends it by itself. What the gateway brings the chat does not:
 *
 * - The resume wake finishes the run.
 * - Any other notice finishes it only when no wake is coming, which is known once its turn is over: a boot plans no wake
 *   for a chat a notice is already running in. With a wake still to come the run stays owed, to the wake.
 *
 * A run the boot leaves to nobody is not owed any more, or some later notice would post its answer.
 */
const ATTEMPT_META_KEY = "cronFireAttempt";
const CUT_OFF_META_KEY = "cronFireCutOff";

/**
 * The gateway's own notices. Not the deliveries that hand the chat someone else's words (a Todo reply or mention, a
 * decision's answer, an app's message): what it answers to them is not the job's. A sub-task's reply is the run's own
 * work coming back, whichever way it was relayed.
 */
const NOTICE_KINDS = [
  "parent-completion",
  "parent-external-turn",
  "delegation-completion-recovery",
  "delegation-completion-nudge",
  "rate-limited",
  "rate-limit-resumed",
  "todo-child-settled",
  "todo-quiet-nudge",
  "todo-quiet-escalation",
  "manager-visibility",
  "lateral-send-stalled",
  "lost-background-tasks",
  "heartbeat",
];

/** Record that the session's current attempt is carrying the job's run. */
export function markCronFireAttempt(session: Session): Session {
  const transportMeta = { ...(session.transportMeta as JsonObject | null), [ATTEMPT_META_KEY]: session.attemptToken ?? null };
  return updateSession(session.id, { transportMeta }) ?? session;
}

/**
 * Record the runs this restart cut off. Only a session the restart marked for resuming (or that asked for it) counts,
 * so a run a person stopped is not one.
 *
 * Both sides of a restart call this. A stopping gateway's queue can still start a message that waited behind the run,
 * and that turn has to know; a killed gateway recorded nothing, so the next boot does, before it accepts a message.
 */
export function recordCutOffCronFires(): void {
  initDb().prepare(
    `UPDATE sessions SET transport_meta = json_set(transport_meta, '$.${CUT_OFF_META_KEY}', attempt_token)
      WHERE source = 'cron' AND attempt_outcome = 'interrupted'
        AND json_extract(transport_meta, '$.${ATTEMPT_META_KEY}') = attempt_token
        AND (json_type(transport_meta, '$.${RESTART_RESUME_META_KEY}') = 'text' OR json_type(transport_meta, '$.${RESTART_ACK_META_KEY}') = 'text')`,
  ).run();
}

/** What the turn about to start is to a cut-off run: the wake that finishes it, a notice that may, or nothing. Ask before its attempt begins. */
export function cutOffCronFireTurn(sessionId: string, queueItemId: string | undefined): "wake" | "notice" | undefined {
  if (!queueItemId) return undefined;
  const session = getSession(sessionId);
  if (!session?.attemptToken || session.transportMeta?.[CUT_OFF_META_KEY] !== session.attemptToken) return undefined;
  const kind = getSessionDeliveryByQueueItemId(queueItemId)?.deliveryKind;
  if (kind === RESTART_RESUME_DELIVERY_KIND) return "wake";
  return kind !== undefined && NOTICE_KINDS.includes(kind) ? "notice" : undefined;
}

/** A notice's turn is over. True when a wake is still coming: the run stays owed, now against this turn's attempt, and the notice's answer is not the job's. */
export function leavesCronFireToWake(sessionId: string, attemptToken: string): boolean {
  if (!restartWakeIsComing(sessionId)) return false;
  initDb()
    .prepare(`UPDATE sessions SET transport_meta = json_set(transport_meta, '$.${CUT_OFF_META_KEY}', attempt_token) WHERE id = ? AND attempt_token = ?`)
    .run(sessionId, attemptToken);
  return true;
}

/** Drop the record of every cut-off run that neither a wake nor a waiting notice will finish. */
export function dropUnresumedCronFires(): void {
  const database = initDb();
  const recorded = database.prepare(`SELECT id FROM sessions WHERE source = 'cron' AND json_type(transport_meta, '$.${CUT_OFF_META_KEY}') = 'text'`);
  const noticeWaiting = database.prepare(
    `SELECT 1 FROM callback_deliveries d LEFT JOIN queue_items q ON q.id = d.queue_item_id
      WHERE d.target_session_id = ? AND (d.status = 'pending' OR q.status IN ('pending', 'running'))
        AND d.delivery_kind IN (${NOTICE_KINDS.map(() => "?").join(", ")}) LIMIT 1`,
  );
  const drop = database.prepare(`UPDATE sessions SET transport_meta = json_remove(transport_meta, '$.${CUT_OFF_META_KEY}') WHERE id = ?`);
  for (const { id } of recorded.all() as Array<{ id: string }>) {
    if (!restartWakeIsComing(id) && !noticeWaiting.get(id, ...NOTICE_KINDS)) drop.run(id);
  }
}
