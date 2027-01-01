import { getSession, getSessionDeliveryByQueueItemId, RESTART_ACK_META_KEY, RESTART_RESUME_META_KEY, updateSession } from "./registry.js";
import { initDb } from "../shared/db.js";
import type { JsonObject, Session } from "../shared/types.js";

/**
 * A scheduled job's run that a gateway restart cuts off, and the turn that finishes it.
 *
 * Only the run's answer goes where the job delivers; anything else said in the job's chat stays there. The run is told
 * apart by its attempt: each turn carrying it stamps its own, the restart records a stamped attempt it cut off, and a
 * turn of the gateway's own that starts while that is still the chat's latest attempt carries the run on. Every turn
 * mints a new attempt, so the record goes stale by itself once anything else has run.
 */
const ATTEMPT_META_KEY = "cronFireAttempt";
const CUT_OFF_META_KEY = "cronFireCutOff";

/**
 * Deliveries by which the gateway has a chat carry on with its own work. Not those that hand it someone else's words
 * (a Todo reply or mention, a decision answer, an app's message): what it answers to them is not the job's.
 */
const CARRIES_ON = new Set([
  "gateway-restart-resume",
  "parent-completion",
  "delegation-completion-recovery",
  "delegation-completion-nudge",
  "rate-limited",
  "rate-limit-resumed",
  "todo-child-settled",
  "lateral-send-stalled",
  "lost-background-tasks",
  "heartbeat",
]);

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
 * and that turn has to carry the run on; a killed gateway recorded nothing, so the next boot does, before it replays or
 * wakes anything.
 */
export function recordCutOffCronFires(): void {
  initDb().prepare(
    `UPDATE sessions SET transport_meta = json_set(transport_meta, '$.${CUT_OFF_META_KEY}', attempt_token)
      WHERE source = 'cron' AND attempt_outcome = 'interrupted'
        AND json_extract(transport_meta, '$.${ATTEMPT_META_KEY}') = attempt_token
        AND (json_type(transport_meta, '$.${RESTART_RESUME_META_KEY}') = 'text' OR json_type(transport_meta, '$.${RESTART_ACK_META_KEY}') = 'text')`,
  ).run();
}

/** Whether the turn about to start finishes a cut-off run. Ask before its attempt begins. */
export function carriesCutOffCronFire(sessionId: string, queueItemId: string | undefined): boolean {
  if (!queueItemId) return false;
  const session = getSession(sessionId);
  if (!session?.attemptToken || session.transportMeta?.[CUT_OFF_META_KEY] !== session.attemptToken) return false;
  const kind = getSessionDeliveryByQueueItemId(queueItemId)?.deliveryKind;
  return kind !== undefined && CARRIES_ON.has(kind);
}
