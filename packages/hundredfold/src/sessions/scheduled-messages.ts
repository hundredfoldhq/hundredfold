import crypto from "node:crypto";
import { initDb } from "../shared/db.js";

/**
 * The store behind send-later messages. Every transition is one conditional
 * UPDATE, so two writers (a tick and a Send-now press, or two ticks) cannot
 * both win a row: the loser sees `changes === 0` and does nothing.
 */

export type ScheduledMessageStatus = "pending" | "sending" | "sent" | "cancelled" | "failed";
export type ScheduledMessageSender = { kind: "operator" } | { kind: "session"; sessionId: string };

export interface ScheduledMessage {
  id: string;
  targetSessionId: string;
  sender: ScheduledMessageSender;
  userId: string | null;
  message: string;
  /** File ids, as the message route takes them. */
  attachments: string[];
  /** ISO instant, always `toISOString()` form, so a string compare orders by time. */
  sendAt: string;
  status: ScheduledMessageStatus;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
}

interface Row {
  id: string;
  target_session_id: string;
  sender_kind: "operator" | "session";
  sender_session_id: string | null;
  user_id: string | null;
  message: string;
  attachments: string | null;
  send_at: string;
  status: ScheduledMessageStatus;
  error: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
}

/** At most this many pending sends per sender (the operator counts as one sender). */
export const SCHEDULED_MESSAGES_PENDING_CAP = 100;
/** A failed row stays in the list this long, so the sender sees it; then only the log has it. */
export const SCHEDULED_MESSAGES_FAILED_VISIBLE_MS = 7 * 24 * 60 * 60_000;
/** The longest lead a send may be scheduled with. */
export const SCHEDULED_MESSAGES_MAX_LEAD_MS = 366 * 24 * 60 * 60_000;

function parseAttachments(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function fromRow(row: Row): ScheduledMessage {
  return {
    id: row.id,
    targetSessionId: row.target_session_id,
    sender: row.sender_kind === "session" && row.sender_session_id
      ? { kind: "session", sessionId: row.sender_session_id }
      : { kind: "operator" },
    userId: row.user_id,
    message: row.message,
    attachments: parseAttachments(row.attachments),
    sendAt: row.send_at,
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sentAt: row.sent_at,
  };
}

export function newScheduledMessageId(): string {
  return `smsg_${crypto.randomBytes(6).toString("hex")}`;
}

export interface NewScheduledMessage {
  targetSessionId: string;
  sender: ScheduledMessageSender;
  userId?: string | null;
  message: string;
  attachments?: readonly string[];
  sendAt: string;
}

export function insertScheduledMessage(input: NewScheduledMessage, now = new Date()): ScheduledMessage {
  const id = newScheduledMessageId();
  const stamp = now.toISOString();
  const attachments = input.attachments && input.attachments.length > 0 ? JSON.stringify(input.attachments) : null;
  initDb().prepare(
    `INSERT INTO scheduled_messages
       (id, target_session_id, sender_kind, sender_session_id, user_id, message, attachments, send_at, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
  ).run(
    id, input.targetSessionId, input.sender.kind, input.sender.kind === "session" ? input.sender.sessionId : null,
    input.userId ?? null, input.message, attachments, input.sendAt, stamp, stamp,
  );
  return getScheduledMessage(id)!;
}

export function getScheduledMessage(id: string): ScheduledMessage | undefined {
  const row = initDb().prepare("SELECT * FROM scheduled_messages WHERE id = ?").get(id) as Row | undefined;
  return row ? fromRow(row) : undefined;
}

/** Pending rows, plus the failed ones still worth showing, soonest first. `senderSessionId` narrows to one session's own sends. */
export function listScheduledMessagesFor(
  targetSessionId: string,
  opts: { senderSessionId?: string; now?: Date } = {},
): ScheduledMessage[] {
  const failedSince = new Date((opts.now ?? new Date()).getTime() - SCHEDULED_MESSAGES_FAILED_VISIBLE_MS).toISOString();
  const rows = initDb().prepare(
    `SELECT * FROM scheduled_messages
     WHERE target_session_id = ?
       AND (status = 'pending' OR (status = 'failed' AND updated_at >= ?))
       ${opts.senderSessionId ? "AND sender_kind = 'session' AND sender_session_id = ?" : ""}
     ORDER BY send_at ASC, created_at ASC, id ASC`,
  ).all(...[targetSessionId, failedSince, ...(opts.senderSessionId ? [opts.senderSessionId] : [])]) as Row[];
  return rows.map(fromRow);
}

export function countPendingScheduledMessages(sender: ScheduledMessageSender): number {
  const db = initDb();
  const row = sender.kind === "session"
    ? db.prepare("SELECT COUNT(*) AS n FROM scheduled_messages WHERE status = 'pending' AND sender_kind = 'session' AND sender_session_id = ?").get(sender.sessionId)
    : db.prepare("SELECT COUNT(*) AS n FROM scheduled_messages WHERE status = 'pending' AND sender_kind = 'operator'").get();
  return (row as { n: number }).n;
}

/** Edit a row that has not been claimed. Undefined when it is no longer pending (or never was). */
export function updatePendingScheduledMessage(
  id: string,
  patch: { message?: string; sendAt?: string },
  now = new Date(),
): ScheduledMessage | undefined {
  const result = initDb().prepare(
    `UPDATE scheduled_messages
     SET message = COALESCE(?, message), send_at = COALESCE(?, send_at), updated_at = ?
     WHERE id = ? AND status = 'pending'`,
  ).run(patch.message ?? null, patch.sendAt ?? null, now.toISOString(), id);
  return result.changes === 1 ? getScheduledMessage(id) : undefined;
}

export function cancelPendingScheduledMessage(id: string, now = new Date()): ScheduledMessage | undefined {
  const result = initDb().prepare(
    "UPDATE scheduled_messages SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'",
  ).run(now.toISOString(), id);
  return result.changes === 1 ? getScheduledMessage(id) : undefined;
}

/** Dismiss a failed row: it is deleted. False when the row is not (or no longer) failed. */
export function dismissFailedScheduledMessage(id: string): boolean {
  return initDb().prepare("DELETE FROM scheduled_messages WHERE id = ? AND status = 'failed'").run(id).changes === 1;
}

/**
 * Take a pending row for sending. The one place a row becomes `sending`; true
 * for exactly one caller however many race for it, which is what makes a send
 * at-most-once.
 */
export function claimScheduledMessage(id: string, now = new Date()): boolean {
  return initDb().prepare(
    "UPDATE scheduled_messages SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'pending'",
  ).run(now.toISOString(), id).changes === 1;
}

export function markScheduledMessageSent(id: string, now = new Date()): ScheduledMessage | undefined {
  const stamp = now.toISOString();
  const result = initDb().prepare(
    "UPDATE scheduled_messages SET status = 'sent', error = NULL, sent_at = ?, updated_at = ? WHERE id = ? AND status = 'sending'",
  ).run(stamp, stamp, id);
  return result.changes === 1 ? getScheduledMessage(id) : undefined;
}

export function markScheduledMessageFailed(id: string, error: string, now = new Date()): ScheduledMessage | undefined {
  const result = initDb().prepare(
    "UPDATE scheduled_messages SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'sending'",
  ).run(error, now.toISOString(), id);
  return result.changes === 1 ? getScheduledMessage(id) : undefined;
}

/** Pending rows whose time has come, oldest first. */
export function listDueScheduledMessageIds(now: Date, limit = 50): string[] {
  return initDb().prepare(
    "SELECT id FROM scheduled_messages WHERE status = 'pending' AND send_at <= ? ORDER BY send_at ASC, created_at ASC, id ASC LIMIT ?",
  ).pluck().all(now.toISOString(), limit) as string[];
}

/** When the next pending row is due, as epoch ms; undefined when none is pending. */
export function earliestPendingScheduledSendAt(): number | undefined {
  const at = initDb().prepare("SELECT MIN(send_at) FROM scheduled_messages WHERE status = 'pending'").pluck().get() as string | null;
  return at ? Date.parse(at) : undefined;
}

/**
 * Boot rule: a row left `sending` was claimed by a gateway that stopped before
 * it knew the outcome. The route may or may not have queued it, so it is failed,
 * never sent again. Returns the affected rows so the caller can tell the UI.
 */
export function failStrandedScheduledMessages(error: string, now = new Date()): ScheduledMessage[] {
  const db = initDb();
  return db.transaction(() => {
    const ids = db.prepare("SELECT id FROM scheduled_messages WHERE status = 'sending'").pluck().all() as string[];
    for (const id of ids) {
      db.prepare("UPDATE scheduled_messages SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'sending'")
        .run(error, now.toISOString(), id);
    }
    return ids.map((id) => getScheduledMessage(id)!);
  }).immediate();
}
