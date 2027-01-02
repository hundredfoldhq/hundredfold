import { createHash } from "node:crypto";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { SessionDeliveryPayload } from "../shared/types.js";
import { claimSessionDelivery, getQueueItem, getSession } from "../sessions/registry.js";
import { LATERAL_STALL_DELIVERY_KIND } from "../sessions/lateral-notice-staleness.js";
import { deliverClaimedSessionDelivery } from "../sessions/callbacks.js";
import { isStoppedByUser } from "../sessions/stopped-marker.js";
import { parseLateralSendKey } from "../sessions/queued-send-supersede.js";
import type { QueueItem } from "../sessions/queue-item-registry.js";
import { relayedWords } from "./session-comm-guards.js";

/**
 * The agent-to-agent messages dropped unrun: by a stop, by a reset, or for being too late to run. Nothing
 * keeps them parked, so whoever sent one is told: a session that asked for a stop in its own answer, any
 * other sender by a notice.
 */

/** What dropped the messages, when it was not a stop. */
export type DropCause = "reset" | "new-chat" | "late";

/** A dropped message, as given back to the one who wrote it. */
export interface DroppedSend {
  id: string;
  message: string;
}

/** What was dropped of other sessions' messages, and how their senders hear of it. */
export interface DroppedSends {
  /** Those the session that asked for the stop sent itself: they go in the answer to it. */
  own: DroppedSend[];
  /** How many of the messages sat in a row another one owns, folded into it. */
  folded: number;
  /**
   * Tell every other sender. `successorId` is the session that took the stopped one's place, if one did;
   * `ownToo` sends the asking session a notice as well, when its answer cannot carry `own`; `cause` names
   * what dropped them when no stop did. Never throws.
   */
  tell(opts?: { successorId?: string; ownToo?: boolean; cause?: DropCause }): void;
}

const PREVIEW_CHARS = 200;

function preview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS)}…` : line;
}

/** `text` without its first `part`, one of the prompts a fold joined with blank lines. Unchanged when it is not in there: said twice beats lost. */
function without(text: string, part: string): string {
  const at = text.indexOf(part);
  if (at < 0) return text;
  return [text.slice(0, at).trimEnd(), text.slice(at + part.length).trimStart()].filter(Boolean).join("\n\n");
}

/**
 * The messages a row carries, each under the id its sender was given: those folded into it, in the order they
 * would have been read, then its own. A fold keeps the rows it took in, cancelled, with their words (see
 * `foldParkedLateralSends`), and one of those may itself have taken others in.
 */
function sendsIn(item: QueueItem): DroppedSend[] {
  const idOf = initDb().prepare("SELECT id FROM queue_items WHERE session_key = ? AND message_id = ? AND id != ?").pluck();
  const folded = (item.dispatch?.foldedMessageIds ?? []).flatMap((messageId) => {
    const id = idOf.get(item.sessionKey, messageId, item.id) as string | undefined;
    return (id && getQueueItem(id)) || [];
  });
  const ownWords = folded.reduce((text, row) => without(text, row.prompt), item.prompt);
  return [...folded.flatMap(sendsIn), { id: item.id, message: relayedWords(ownWords) }];
}

/** The withdrawn rows that are agent-to-agent sends, by the session that sent them. */
function bySender(withdrawn: QueueItem[]): Map<string, DroppedSend[]> {
  const keyOf = initDb().prepare("SELECT dedupe_key FROM queue_items WHERE id = ?").pluck();
  const senders = new Map<string, DroppedSend[]>();
  for (const item of withdrawn) {
    const sender = parseLateralSendKey(String(keyOf.get(item.id) ?? ""))?.callerSessionId;
    if (!sender) continue;
    senders.set(sender, [...(senders.get(sender) ?? []), ...sendsIn(item)]);
  }
  return senders;
}

/** Why the messages were dropped, and what a sender who still needs its message read can do. */
interface Outcome {
  when: string;
  next: string;
  /** Ends the notice's one-line form. */
  short: string;
}

interface Drop {
  successorId?: string;
  cause?: DropCause;
}

function outcomeOf(targetSessionId: string, { successorId, cause }: Drop): Outcome {
  if (cause === "reset") return { when: "when that session was reset", next: "Send again if still needed.", short: "by a reset" };
  if (cause === "new-chat") {
    return {
      when: "when its chat was started over with /new",
      next: `Do not send to ${targetSessionId} again: that conversation has ended. The chat gets a new session with its next message; send there if still needed.`,
      short: "by /new",
    };
  }
  if (cause === "late") return { when: "for having waited more than a day", next: "Send again if still needed.", short: "as too late" };
  if (!successorId) {
    return { when: "when that session was stopped", next: "Send again if still needed, once the session has been started again.", short: "by a stop" };
  }
  return {
    when: `when session ${successorId} took its place`,
    next: `If still needed, send to session ${successorId}. Do not send to ${targetSessionId} again: its work has moved, and starting it would run the work twice.`,
    short: "by a stop",
  };
}

function droppedPayload(targetSessionId: string, sends: DroppedSend[], drop: Drop): SessionDeliveryPayload {
  const { when, next, short } = outcomeOf(targetSessionId, drop);
  const one = sends.length === 1;
  const ids = sends.map((send) => send.id);
  const listed = sends.map((send) => `- ${send.id}: ${preview(send.message)}`).join("\n");
  return {
    message: `${one ? "A message" : `${sends.length} messages`} you sent to session ${targetSessionId} ${one ? "was" : "were"} dropped unrun `
      + `${when}, and will not be delivered:\n${listed}\n${next}`,
    displayMessage: `${one ? "A message" : `${sends.length} messages`} to ${targetSessionId.slice(0, 8)} dropped ${short}`,
    // Nothing named as waiting: the notice stays news however late it runs (lateral-notice-staleness.ts).
    meta: { kind: LATERAL_STALL_DELIVERY_KIND, targetSessionId, queueItemIds: ids, waitingQueueItemIds: [], state: "dropped" },
  };
}

function tellSender(senderId: string, targetSessionId: string, sends: DroppedSend[], drop: Drop): void {
  const sender = getSession(senderId);
  // A sender stopped on purpose would refuse the notice.
  if (!sender || isStoppedByUser(sender)) return;
  const { delivery, claimed } = claimSessionDelivery({
    targetSessionId: senderId,
    sourceKind: "session",
    sourceId: targetSessionId,
    sourceAttempt: `dropped:${createHash("sha256").update(sends.map((send) => send.id).join(",")).digest("hex").slice(0, 16)}`,
    sourceOutcome: "stalled",
    sourceVersion: 1,
    deliveryKind: LATERAL_STALL_DELIVERY_KIND,
    payload: droppedPayload(targetSessionId, sends, drop),
  });
  if (!claimed) return;
  deliverClaimedSessionDelivery(delivery.id).catch((error) => {
    logger.warn(`Notice of dropped messages ${delivery.id} to session ${senderId} failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/** The messages in the rows withdrawn from `targetSessionId`. `stoppedBy` is the session that asked for a stop, if one did. Never fails the caller. */
export function droppedSendsOf(targetSessionId: string, withdrawn: QueueItem[], stoppedBy?: string): DroppedSends {
  const guarded = <T>(work: () => T): T | undefined => {
    try {
      return work();
    } catch (error) {
      logger.warn(`Could not report the messages dropped from ${targetSessionId}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };
  const senders = guarded(() => bySender(withdrawn)) ?? new Map<string, DroppedSend[]>();
  const rows = new Set(withdrawn.map((item) => item.id));
  return {
    own: (stoppedBy ? senders.get(stoppedBy) : undefined) ?? [],
    folded: [...senders.values()].flat().filter((send) => !rows.has(send.id)).length,
    tell: ({ successorId, ownToo = false, cause } = {}) => {
      for (const [senderId, sends] of senders) {
        if (ownToo || senderId !== stoppedBy) guarded(() => tellSender(senderId, targetSessionId, sends, { successorId, cause }));
      }
    },
  };
}
