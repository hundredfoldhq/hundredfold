import { deliveryRefused, reachRefusalFor } from "../calendar/privacy/dispatch-refusal.js";
import { sessionStanding } from "../calendar/privacy/personal-employees.js";
import { isClosedToItsMember } from "../calendar/privacy/session-access.js";
import { disarmHeartbeat } from "../heartbeats/store.js";
import { isHeldSession } from "../sessions/held/held-sessions.js";
import { getSessionDelivery } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import type { Session, SessionDelivery } from "../shared/types.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";

/** The header a send of the gateway's own carries: the id of the delivery it is making.
 *  Listed, with every header of its kind, in shared/credential-headers.ts. */
export const DELIVERY_ID_HEADER = "x-hundredfold-delivery";

/**
 * Whether this request is the gateway making a delivery it claimed into exactly this chat. The ledger is asked, never the
 * request: the delivery must exist, be addressed to this very session, still be pending, and hold a lease that has not run
 * out (the lease is what `claimSessionDeliveryAttempt` takes before the gateway sends; a delivery waiting for its retry
 * has a future `nextAttemptAt` too, so it passes as well). One already accepted, given up on, or addressed to another chat
 * is not enough, and neither is the gateway's token without one (call C78).
 *
 * This says only that the id names such a delivery. That the request carries *that delivery's message* is the message
 * route's to enforce: it takes the text from the ledger when the body names the same id, and refuses a body that does not
 * (`deliveryIdOf`), so the id cannot be used to send other words.
 */
export function claimedDeliveryInto(headers: Record<string, string | string[] | undefined>, sessionId: string, now = Date.now()): boolean {
  const given = headers[DELIVERY_ID_HEADER];
  const delivery = typeof given === "string" && given ? getSessionDelivery(given) : undefined;
  return !!delivery
    && delivery.targetSessionId === sessionId
    && delivery.status === "pending"
    && delivery.attemptCount > 0
    && delivery.nextAttemptAt !== null
    && delivery.nextAttemptAt > now;
}

/** The delivery id a request names in its header, or "" when it names none. */
export function deliveryIdOf(headers: Record<string, string | string[] | undefined>): string {
  const given = headers[DELIVERY_ID_HEADER];
  return typeof given === "string" ? given : "";
}

/** The Todo a delivery is about: the one it is sourced from, or the one a notice names (a manager's skip-level notice). */
function subjectTodo(delivery: SessionDelivery): WorkItem | undefined {
  const named = delivery.sourceKind === "work-item" ? delivery.sourceId : delivery.payload.meta?.workItemId;
  if (typeof named !== "string") return undefined;
  try {
    return getWorkItem(named);
  } catch {
    return undefined; // an id that is no Todo's names no Todo to protect
  }
}

/**
 * Why the gateway may not carry this delivery into this chat now, or undefined. Asked when it is carried out, whoever made it
 * and whenever: a delivery is claimed before it is sent and may be retried or replayed later, and the chat, its person and the
 * board have changed since. Two things are judged live, each by the function that judged it where it was made:
 *  - the chat's employee: one that is no longer its person's own, or whose person is not an active owner account, is started
 *    by nothing, a heartbeat or a restart nudge included (call C83);
 *  - who is behind it: what a person, or somebody a comment or an answer names, said into a person's own employee's chat is
 *    judged again by those it recorded, as `reachRefusal` judged them where it was made (call C85). A reply a child sends its
 *    parent, and the gateway's own notice, are not such a start: they answer a request the chat made, or say nothing of anybody's;
 *  - the Todo it is about: a chat that may not read it, or on a personal board any employee but its person's own, is told
 *    nothing of it (call C78, `deliveryRefused`, the rule `deliverIntoSessionOutcome` applies before it claims one).
 */
export function deliveryRefusal(delivery: SessionDelivery, session: Pick<Session, "id" | "employee">): string | undefined {
  const standing = chatStandingRefusal(session);
  if (standing) return standing;
  const unreached = deliveryReachRefusal(delivery, session);
  if (unreached) return unreached;
  const todo = subjectTodo(delivery);
  return todo && deliveryRefused(initDb(), session, todo) ? `${todo.id} is on a private board that chat may not be told of` : undefined;
}

/**
 * Why those behind this delivery may not reach this chat now, or undefined. Only a delivery whose source is no session is judged
 * so: a session's own reply to its parent (and the gateway's notices about it) is how a request it was made for is answered,
 * and goes back whoever the child has had behind it since.
 */
function deliveryReachRefusal(delivery: SessionDelivery, session: Pick<Session, "id" | "employee">): string | undefined {
  const people = delivery.payload.behind;
  if (delivery.sourceKind === "session" || people === undefined || people.length === 0) return undefined;
  const tokens = [...people, ...(delivery.payload.chats ?? [])];
  const refused = reachRefusalFor(initDb(), session.employee, { kind: "behind", tokens });
  return refused?.message;
}

/**
 * A heartbeat whose chat can no longer start is stopped, and not left to fire every interval for ever and be refused each time
 * (call C83): it was armed by the chat itself, and the chat is no longer one anything may be told in. Nothing else's delivery
 * is touched, and a chat that is its person's again arms a new one.
 */
export function stopRefusedHeartbeat(delivery: Pick<SessionDelivery, "sourceKind" | "sourceId">, refusal: string): void {
  if (delivery.sourceKind === "heartbeat") disarmHeartbeat(delivery.sourceId, `its chat takes no turn: ${refusal}`);
}

/**
 * Why nothing may be started in this chat now, whoever sends it, or undefined: it is a board member's chat closed to them
 * (private-boards.md), its employee is no longer one of its person's own, or its person is not an active owner account (call
 * C83, rule 6). A person's spoken words through the voice socket are
 * judged by this too, since they go into the chat without a ledger row.
 */
export function chatStandingRefusal(session: Pick<Session, "id" | "employee">): string | undefined {
  if (isClosedToItsMember(initDb(), session.id)) return "that chat's member is off a private board it carries, and nothing is started in it";
  const standing = sessionStanding(initDb(), session.id, session.employee ?? null);
  if (standing.kind === "stray") return "that chat's agent is no longer one of its person's own, and is started by nothing";
  if (standing.kind !== "personal" || standing.activeOwner) return undefined;
  // A board member's own employee takes a turn only in a chat that was made held (call C91); the hold's own checks judge the rest.
  if (standing.activeMember) return isHeldSession(session.id) ? undefined : "that chat was not made held, and its person is not an owner: it takes no turn, and a new chat is held";
  return "that chat's agent belongs to a person who is not an active owner account, and is started by nothing";
}
