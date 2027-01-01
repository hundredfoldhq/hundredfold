import { getSessionDeliveryByQueueItemId, updateSession } from "./registry.js";
import type { JsonObject, Session } from "../shared/types.js";

/**
 * Which attempt on a scheduled job's chat is carrying the job's run.
 *
 * Only that run's answer goes where the job delivers; a later message in the same chat stays in the chat. A gateway
 * restart can cut the run off and wake the chat to finish it, and the wake is an ordinary web turn, so the run is told
 * apart by its attempt: the fire stamps it, each turn that carries the run on stamps its own, and a wake for any other
 * attempt is not the run.
 */
const CRON_FIRE_ATTEMPT_META_KEY = "cronFireAttempt";

/** The restart wake's outcome when what the restart cut off was the job's run. */
export const CRON_FIRE_RESTART_OUTCOME = "gateway-restart-cron-fire";

/** Record that the session's current attempt is carrying the job's run. */
export function markCronFireAttempt(session: Session): Session {
  const transportMeta = { ...(session.transportMeta as JsonObject | null), [CRON_FIRE_ATTEMPT_META_KEY]: session.attemptToken ?? null };
  return updateSession(session.id, { transportMeta }) ?? session;
}

/** Whether a restart cut off the job's run: the session as the restart left it. */
export function isCutOffCronFire(session: Session): boolean {
  return session.source === "cron"
    && session.attemptOutcome === "interrupted"
    && Boolean(session.attemptToken)
    && session.transportMeta?.[CRON_FIRE_ATTEMPT_META_KEY] === session.attemptToken;
}

/** Whether a queue row is the wake that finishes a job's run a restart cut off. */
export function isCronFireResume(queueItemId: string | undefined): boolean {
  return queueItemId !== undefined && getSessionDeliveryByQueueItemId(queueItemId)?.sourceOutcome === CRON_FIRE_RESTART_OUTCOME;
}
