// Durable acceptance of one incoming turn: the chat message and, for a
// notification, the internal queue row that makes it survive a crash before
// dispatch. Split out of `gateway/api.ts` so the two writes commit together and
// so an agent-initiated send can carry an idempotency identity.
import { createHash, randomUUID } from 'node:crypto';
import { initDb } from '../shared/db.js';
import { insertMessage, type MessageMedia } from './registry.js';
import { nameSpokenStartFromMessage } from './awaiting-first-message.js';
import type { JsonObject } from '../shared/types.js';
import { lateralSendPrefix, withdrawOwnSend, type SupersedeOutcome } from './queued-send-supersede.js';

/**
 * The durable identity of one agent-initiated (lateral) send.
 *
 * Derived from the send's CONTENT — caller, target, message — rather than from
 * the MCP call's `x-hundredfold-activity-operation` id, because that id is minted per
 * `tools/call` inside the MCP server process: a transport replay of the same
 * pending call re-mints it, so it cannot name the retry it would have to
 * collapse. Caller, target and message body survive the replay and can.
 */
export function lateralSendDedupeKey(callerSessionId: string, targetSessionId: string, message: string): string {
  const digest = createHash('sha256').update(message).digest('hex');
  return `${lateralSendPrefix(callerSessionId, targetSessionId)}${digest}`;
}

/**
 * The durable identity of a send the CALLER named with an idempotency key.
 *
 * Unlike the content identity above, it survives a retry whose words changed
 * (an agent that timed out re-types its message rather than copying it), so the
 * retry still lands on the send it repeats. It keeps the lateral prefix, which is
 * how a sender's own parked sends are recognised for supersede and fold.
 */
export function lateralSendKeyedDedupeKey(callerSessionId: string, targetSessionId: string, idempotencyKey: string): string {
  const digest = createHash('sha256').update(idempotencyKey).digest('hex');
  return `${lateralSendPrefix(callerSessionId, targetSessionId)}key:${digest}`;
}

/** How long a caller-named idempotency key keeps binding after its send was accepted, settled or not. */
export const IDEMPOTENCY_KEY_WINDOW_MS = 10 * 60_000;

export type IncomingTurnClaim =
  | { deduplicated: true; queueItemId: string; messageId?: string; superseded?: SupersedeOutcome }
  | { deduplicated: false; queueItemId?: string; messageId: string; superseded?: SupersedeOutcome };

export interface IncomingTurn {
  sessionId: string;
  sessionKey: string;
  /** Engine-facing text, queued verbatim so a crash before dispatch replays it. */
  prompt: string;
  /** Notifications queue a durable internal intent; user messages are enqueued
   *  by the caller as a visible queue-panel item instead. */
  isNotification: boolean;
  role: string;
  /** What the transcript stores — the display banner for a notification. */
  content: string;
  media?: MessageMedia[];
  meta?: JsonObject;
  /** Set only for tool-origin lateral sends; absent means no dedupe at all, so
   *  the operator/UI path is unchanged. */
  dedupeKey?: string;
  /** With a `dedupeKey` the caller named itself: a row of that key accepted within
   *  this many ms is the same send even once it has settled, so a retry that comes
   *  after the first was already read is still collapsed. Absent: identity binds
   *  only while the row is unsettled. */
  dedupeWindowMs?: number;
  /** An earlier parked send of the same sender that this turn replaces, taken
   *  back in the same transaction that accepts this one. Only meaningful beside
   *  a lateral `dedupeKey`, which is what names the sender. */
  supersedes?: { callerSessionId: string; queueItemId: string };
  /** Writes who the words are from, in the same transaction and before them. Not called for a duplicate. */
  written?: (sessionId: string) => void;
}

/**
 * What accepting a turn does once its message exists, inside the accepting
 * transaction so the writes commit as one. Every internal row records its
 * bubble (`message_id`), whether or not it supersedes anything, so that a
 * withdrawal, by its sender or by a stop, can drop the row and the bubble
 * together. A turn that replaces an earlier parked send of the same sender
 * then takes that one back.
 */
function acceptedClaim(
  db: ReturnType<typeof initDb>,
  turn: IncomingTurn,
  queueItemId: string | undefined,
  messageId: string,
): IncomingTurnClaim {
  if (queueItemId) {
    db.prepare('UPDATE queue_items SET message_id = ? WHERE id = ?').run(messageId, queueItemId);
  }
  if (!turn.supersedes) return { deduplicated: false, queueItemId, messageId };
  const superseded = withdrawOwnSend(db, turn.supersedes.callerSessionId, turn.sessionId, turn.supersedes.queueItemId);
  return { deduplicated: false, queueItemId, messageId, superseded };
}

/**
 * A send that collided with a live row of the same identity is not queued
 * again, but it can still replace a different parked send of the same sender:
 * "alpha", "beta", then "beta" superseding "alpha" must leave only "beta". When
 * the superseded row IS the winner (the same words sent again) nothing is taken
 * back, and a replayed superseding call finds its target already gone; neither
 * is reported as a withdrawal.
 */
function duplicateClaim(db: ReturnType<typeof initDb>, turn: IncomingTurn, winnerId: string): IncomingTurnClaim {
  const target = turn.supersedes;
  if (!target || target.queueItemId === winnerId) return { deduplicated: true, queueItemId: winnerId };
  const superseded = withdrawOwnSend(db, target.callerSessionId, turn.sessionId, target.queueItemId);
  return superseded.outcome === 'withdrawn'
    ? { deduplicated: true, queueItemId: winnerId, superseded }
    : { deduplicated: true, queueItemId: winnerId };
}

/**
 * The row an earlier send of this identity left behind, if the target has it or
 * will read it: the send a new one with the same `dedupeKey` would collapse into.
 * Read-only, and the same question `claimIncomingTurn` asks, so a caller that
 * has to know a send is a duplicate before it is accepted (to charge it nothing)
 * agrees with the claim made in the same tick.
 *
 * With a window, a row accepted within it is the same send even once settled.
 * Without one, only a row still pending or running is.
 */
export function findAcceptedSend(
  db: ReturnType<typeof initDb>,
  dedupeKey: string,
  dedupeWindowMs?: number,
): { id: string } | undefined {
  if (dedupeWindowMs === undefined) {
    return db.prepare("SELECT id FROM queue_items WHERE dedupe_key = ? AND status IN ('pending', 'running')").get(dedupeKey) as { id: string } | undefined;
  }
  // Accepted means the target has it or will read it. A row cancelled unread (withdrawn by its
  // sender, taken back by a stop) never will, so a retry of that key is a new send. A row
  // cancelled because it was folded into another row of the lane is read with that one.
  return db.prepare(
    `SELECT q.id FROM queue_items q
      WHERE q.dedupe_key = ? AND q.created_at >= ?
        AND (q.status IN ('pending', 'running', 'completed')
          OR (q.status = 'cancelled' AND q.message_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM queue_items m, json_each(CASE WHEN json_valid(m.dispatch_payload) THEN m.dispatch_payload ELSE '{}' END, '$.foldedMessageIds') f
                 WHERE m.session_id = q.session_id AND m.status IN ('pending', 'running', 'completed')
                   AND f.value = q.message_id)))
      ORDER BY q.created_at DESC, q.rowid DESC LIMIT 1`,
  ).get(dedupeKey, new Date(Date.now() - dedupeWindowMs).toISOString()) as { id: string } | undefined;
}

/**
 * Is a send of this identity already accepted? See {@link findAcceptedSend}.
 * Asks what the claim asks: a row inside the window, else a row still pending or
 * running however old (the unique index collapses into it), so a send that sits
 * behind a long turn past the window is still a duplicate.
 */
export function isDuplicateSend(dedupeKey: string, dedupeWindowMs?: number): boolean {
  const db = initDb();
  if (dedupeWindowMs !== undefined && findAcceptedSend(db, dedupeKey, dedupeWindowMs)) return true;
  return findAcceptedSend(db, dedupeKey) !== undefined;
}

/**
 * Accept an incoming turn in ONE transaction, so a failed message write can
 * never leave an orphan queue row behind (or the reverse).
 *
 * With a `dedupeKey`, the partial unique index on `queue_items.dedupe_key` is
 * the concurrency arbiter: a replayed send inserts nothing, writes no second
 * message, and reuses the winning row's id — the same shape
 * `claimSessionDelivery` gives the child-callback outbox.
 */
export function claimIncomingTurn(turn: IncomingTurn): IncomingTurnClaim {
  const db = initDb();
  const claim = db.transaction((): IncomingTurnClaim => {
    let queueItemId: string | undefined;
    if (turn.isNotification) {
      if (turn.dedupeKey && turn.dedupeWindowMs !== undefined) {
        const earlier = findAcceptedSend(db, turn.dedupeKey, turn.dedupeWindowMs);
        if (earlier) return duplicateClaim(db, turn, earlier.id);
      }
      queueItemId = randomUUID();
      const position = (db.prepare(
        "SELECT COALESCE(MAX(position), 0) + 1 as pos FROM queue_items WHERE session_key = ? AND status = 'pending'",
      ).get(turn.sessionKey) as { pos: number }).pos;
      const inserted = db.prepare(
        `INSERT INTO queue_items (id, session_id, session_key, prompt, status, internal, position, created_at, dedupe_key)
         VALUES (?, ?, ?, ?, 'pending', 1, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      ).run(queueItemId, turn.sessionId, turn.sessionKey, turn.prompt, position, new Date().toISOString(), turn.dedupeKey ?? null);
      if (inserted.changes === 0) {
        const winner = findAcceptedSend(db, turn.dedupeKey!);
        if (!winner) throw new Error(`queue item for session ${turn.sessionId} conflicted with no live row holding its dedupe key`);
        return duplicateClaim(db, turn, winner.id);
      }
    }
    // Who the words are from is written with them: if it cannot be, they are not stored (specs/025-notes-canvas, T012).
    turn.written?.(turn.sessionId);
    const messageId = insertMessage(turn.sessionId, turn.role, turn.content, turn.media, undefined, undefined, turn.meta);
    return acceptedClaim(db, turn, queueItemId, messageId);
  });
  const accepted = claim.immediate();
  // The first message of a spoken-start session names it, however it arrived (typed or spoken).
  if (turn.role === 'user' && !turn.isNotification && !accepted.deduplicated) nameSpokenStartFromMessage(turn.sessionId, turn.content);
  return accepted;
}
