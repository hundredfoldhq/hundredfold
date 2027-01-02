import { getSession, getSessionBySessionKey, getSessionDeliveryByQueueItemId, RESTART_ACK_META_KEY, RESTART_RESUME_META_KEY, updateSession, type UpdateSessionFields } from "./registry.js";
import { awaitsRestartResume, RESTART_RESUME_DELIVERY_KIND } from "./restart-resume-window.js";
import { getQueueItem } from "./queue-item-registry.js";
import { parseMetaColumn } from "./message-row.js";
import { reportingParentSessionId } from "../work-items/employee-session-delegation.js";
import { initDb } from "../shared/db.js";
import type { JsonObject, Session } from "../shared/types.js";

/**
 * A scheduled job's run that a gateway restart cuts off, and the wake that finishes it.
 *
 * Only the run's answer goes where the job delivers; anything else said in the job's chat stays there. The turn carrying
 * the run stamps its attempt, and its receipt takes the stamp off again. A restart turns the stamp of an attempt it cut
 * off into a debt: while that is the chat's latest attempt the job is owed an answer, and only the resume wake gives it.
 *
 * Every turn mints a new attempt, so a turn on someone else's words ends the debt by itself. A turn on a notice of the
 * gateway's own takes it over unpaid: what it answers may be no more than an acknowledgement.
 */
const ATTEMPT_META_KEY = "cronFireAttempt";
const CUT_OFF_META_KEY = "cronFireCutOff";

/**
 * The gateway's own notices. Not the deliveries that hand the chat someone else's words (a Todo reply or mention, a
 * decision's answer, an app's message): what the chat says after those is not the job's.
 */
const NOTICE_KINDS = new Set([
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
]);

/** Ends the wake that is to answer for the job: a notice's turn may have given the answer already, where the job's readers do not see it. */
export const CRON_ANSWER_NOTE =
  "This chat is a scheduled job's run, and your reply to this message is what gets posted to the job's delivery channel. " +
  "Make it the complete answer, even if you already gave it in this chat.";

/** The chat of one run, and whether it is still working: its turn is going or waits on a limit, or a restart is to resume it. */
export function findCronRunChat(sessionKey: string): { id: string; busy: boolean } | undefined {
  const session = getSessionBySessionKey(sessionKey);
  if (!session) return undefined;
  return { id: session.id, busy: session.status === "running" || session.status === "waiting" || awaitsRestartResume(session) };
}

/** Record that the session's current attempt is carrying the run of a job that delivers somewhere. Any other chat owes nobody. */
export function markCronFireAttempt(session: Session): Session {
  if (!session.transportMeta?.deliveryConnector || !session.transportMeta.deliveryChannel) return session;
  const transportMeta = { ...(session.transportMeta as JsonObject | null), [ATTEMPT_META_KEY]: session.attemptToken ?? null };
  return updateSession(session.id, { transportMeta }) ?? session;
}

/** A receipt's fields, with the stamp taken off: a turn that settled was not cut off, whatever later happens to its row. */
export function withoutCronFireAttempt(current: Session, fields: UpdateSessionFields): UpdateSessionFields {
  const { [ATTEMPT_META_KEY]: stamp, ...rest } = (fields.transportMeta ?? current.transportMeta ?? {}) as JsonObject;
  return stamp === undefined ? fields : { ...fields, transportMeta: rest };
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
    `UPDATE sessions SET transport_meta = json_remove(json_set(transport_meta, '$.${CUT_OFF_META_KEY}', attempt_token), '$.${ATTEMPT_META_KEY}')
      WHERE source = 'cron' AND attempt_outcome = 'interrupted'
        AND json_extract(transport_meta, '$.${ATTEMPT_META_KEY}') = attempt_token
        AND (json_type(transport_meta, '$.${RESTART_RESUME_META_KEY}') = 'text' OR json_type(transport_meta, '$.${RESTART_ACK_META_KEY}') = 'text')`,
  ).run();
}

/** Whether the chat still owes its job the answer of a cut-off run. */
export function owesCronAnswer(sessionId: string): boolean {
  const session = getSession(sessionId);
  return Boolean(session?.attemptToken) && session?.transportMeta?.[CUT_OFF_META_KEY] === session?.attemptToken;
}

/** The job is not owed an answer any more. */
export function endCronAnswer(sessionId: string): void {
  initDb().prepare(`UPDATE sessions SET transport_meta = json_remove(transport_meta, '$.${CUT_OFF_META_KEY}') WHERE id = ? AND json_type(transport_meta, '$.${CUT_OFF_META_KEY}') IS NOT NULL`).run(sessionId);
}

/** A queued message is handed to the turn running ahead of it: someone else's words end the debt there, as they do in a turn of their own. */
export function endCronAnswerForSteered(queueItemId: string): void {
  const sessionId = getQueueItem(queueItemId)?.sessionId;
  if (sessionId && owesCronAnswer(sessionId) && !isNotice(sessionId, queueItemId)) endCronAnswer(sessionId);
}

/** Whether a queue row holds a notice of the gateway's own, or what a sub-task that reports to the chat sent it: the run's own work coming back. */
function isNotice(sessionId: string, queueItemId: string): boolean {
  const kind = getSessionDeliveryByQueueItemId(queueItemId)?.deliveryKind;
  if (kind !== undefined) return NOTICE_KINDS.has(kind);
  const messageId = getQueueItem(queueItemId)?.messageId;
  const row = messageId ? initDb().prepare("SELECT meta FROM messages WHERE id = ?").get(messageId) as { meta: unknown } | undefined : undefined;
  const meta = parseMetaColumn(row?.meta);
  const sender = meta?.kind === "agent-relay" && typeof meta.fromSessionId === "string" ? getSession(meta.fromSessionId) : undefined;
  return sender !== undefined && reportingParentSessionId(sender) === sessionId;
}

/** What the turn about to start is to an answer the chat owes: the wake that gives it, or a notice that leaves it owed. Ask before its attempt begins. */
export function cronAnswerTurn(sessionId: string, queueItemId: string | undefined): "wake" | "notice" | undefined {
  if (!queueItemId || !owesCronAnswer(sessionId)) return undefined;
  if (getSessionDeliveryByQueueItemId(queueItemId)?.deliveryKind === RESTART_RESUME_DELIVERY_KIND) return "wake";
  return isNotice(sessionId, queueItemId) ? "notice" : undefined;
}

/** The answer stays owed past this turn's attempt. */
export function keepCronAnswerOwed(sessionId: string): void {
  initDb().prepare(`UPDATE sessions SET transport_meta = json_set(transport_meta, '$.${CUT_OFF_META_KEY}', attempt_token) WHERE id = ?`).run(sessionId);
}

/** Whether the chat needs the restart's wake although queued rows already bring it back: none of them will answer for the job, and none ends the debt. */
export function needsWakeForCronAnswer(sessionId: string): boolean {
  if (!owesCronAnswer(sessionId)) return false;
  const waiting = initDb().prepare("SELECT id FROM queue_items WHERE session_id = ? AND status IN ('pending', 'running')").pluck().all(sessionId) as string[];
  return waiting.every((id) => isNotice(sessionId, id));
}

/** The boot has planned its wakes. An answer no wake will give is not owed any more: some later restart's wake would post what is by then another matter. */
export function dropUnplannedCronAnswers(planned: ReadonlySet<string>): void {
  const database = initDb();
  const recorded = database.prepare(`SELECT id FROM sessions WHERE source = 'cron' AND json_type(transport_meta, '$.${CUT_OFF_META_KEY}') = 'text'`).pluck();
  const wakeWaiting = database.prepare(
    `SELECT 1 FROM callback_deliveries d LEFT JOIN queue_items q ON q.id = d.queue_item_id
      WHERE d.target_session_id = ? AND d.delivery_kind = ? AND (d.status = 'pending' OR q.status = 'pending') LIMIT 1`,
  );
  for (const id of recorded.all() as string[]) {
    if (!planned.has(id) && !wakeWaiting.get(id, RESTART_RESUME_DELIVERY_KIND)) endCronAnswer(id);
  }
}
