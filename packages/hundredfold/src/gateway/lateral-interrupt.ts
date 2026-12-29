import { getQueueItem, getSession } from "../sessions/registry.js";
import { foldParkedLateralSends, rowReadWith } from "../sessions/queued-send-supersede.js";
import { registerSteeredDelivery, steerInFlight } from "../sessions/steered-deliveries.js";
import { setMidTurnSend } from "../sessions/mid-turn-sends.js";
import { USER_MESSAGE_INTERRUPTION_REASON } from "../sessions/interruption-reasons.js";
import { supersedeRunningTurn } from "../sessions/turn/superseded.js";
import { noticeTargetSessionId } from "../sessions/turn-requester.js";
import { isSteerableEngine, type BoundaryInterruptibleEngine, type Session, type SteerOptions, type SteerOutcome, type ToolBoundaryOutcome } from "../shared/types.js";
import type { ApiContext } from "./api.js";

/**
 * An agent-to-agent send that asked to interrupt: the target reads it between
 * two tool calls of the turn it is on, and not when that turn ends. Every other
 * agent-to-agent send, and every callback and notice, still waits its turn (see
 * `message-interrupt.ts`).
 *
 * Two ways in. The session the turn reports to may cut the turn short, and the
 * message runs as the next one. Anyone else's message joins the running turn,
 * which carries on and still answers whoever asked for it. So does that
 * session's own, where the engine cannot cut the turn.
 *
 * How long the sender waits to learn whether a call in flight let the message
 * in. A call that outlasts it is not cut: the abort stays armed, or the message
 * stays with the running turn, for the next boundary.
 */
export const LATERAL_INTERRUPT_WAIT_MS = 4_000;

/**
 * What the sender is told: the engine's outcome when the turn was to be cut;
 * `joined` when the running turn took the message in, `joining` when that waits
 * for the tool call the turn is on, and `next-turn` when the turn ended first and
 * the engine runs the message by itself; `already-read` when the message is a
 * duplicate of one the target has read; `held` when the
 * target is compacting, its queue is paused or its turn had just ended, so there
 * was nothing to reach; `refused` when the sender may not cut the turn and it
 * cannot take a message either (the operator started it, or its engine has no
 * way in); `reading` when the message is the one the running turn is reading.
 */
export type LateralInterruptOutcome = ToolBoundaryOutcome | "joined" | "joining" | "next-turn" | "already-read" | "held" | "refused" | "reading";

/**
 * Whether `callerSessionId` may cut the turn `target` is running: only when that
 * turn's end-of-turn notice goes to the caller (its parent or delegator, or the
 * session whose message it is answering). A cut turn settles without a notice,
 * and the turn that replaces it answers the interrupting sender, so anyone else
 * cutting it would take the notice away from whoever is waiting on it. A turn
 * nobody is waiting on (an operator's own chat), or that the operator started,
 * cannot be cut by a session at all: its answer is the operator's.
 */
export function mayCutRunningTurn(target: Session, callerSessionId: string): boolean {
  const fresh = getSession(target.id) ?? target;
  // A turn the operator started (in a spawned session's own chat) answers the operator, whoever its notice goes to.
  if (fresh.attemptOperatorTurn === true) return false;
  return noticeTargetSessionId(fresh) === callerSessionId;
}

interface LateralInterrupt {
  context: ApiContext;
  engine: BoundaryInterruptibleEngine;
  session: Session;
  queueItemId: string;
  callerSessionId: string;
  waitMs?: number;
}

/**
 * Get the queued row `queueItemId`, sent by `callerSessionId`, read during the
 * turn running in `session`, by cutting that turn or by joining it.
 */
export async function interruptForLateralSend(request: LateralInterrupt): Promise<LateralInterruptOutcome> {
  // A duplicate of a send that was folded into a later one fares as that one does.
  const o = { ...request, queueItemId: rowReadWith(request.queueItemId) };
  // Marked before the hand-over, so a crash during it loses nothing: the watch tells the sender if the row stays unread.
  setMidTurnSend(o.queueItemId, true);
  const outcome = await deliverMidTurn(o);
  // Told in this answer that it waits for the turn to end: nothing more is promised.
  if (outcome === "refused" || outcome === "unsupported") setMidTurnSend(o.queueItemId, false);
  return outcome;
}

async function deliverMidTurn(o: LateralInterrupt): Promise<LateralInterruptOutcome> {
  const { session, queueItemId, callerSessionId } = o;
  const waitMs = o.waitMs ?? LATERAL_INTERRUPT_WAIT_MS;
  // A duplicate of a message already on its way into the turn: handing it over again would have it read twice.
  const handedOver = steerInFlight(queueItemId);
  if (handedOver) return await joinOutcome(queueItemId, handedOver, waitMs);
  const status = getQueueItem(queueItemId)?.status;
  // A duplicate of the message the turn is reading now: there is nothing to cut it for.
  if (status === "running") return "reading";
  if (status === "completed") return "already-read";
  if (mayCutRunningTurn(session, callerSessionId)) {
    const cut = await cutAtBoundary(o, waitMs);
    return cut === "unsupported" ? await joinRunningTurn(o, waitMs) ?? cut : cut;
  }
  return await joinRunningTurn(o, waitMs) ?? "refused";
}

/**
 * Abort the turn at a tool boundary. The row is asked about again right before
 * the abort: if it was withdrawn, cancelled or already read, the turn is left
 * alone. (The armed abort ends with the turn, so the turn it cuts is the one
 * the sender was allowed to cut.)
 */
async function cutAtBoundary({ context, engine, session, queueItemId }: LateralInterrupt, waitMs: number): Promise<ToolBoundaryOutcome> {
  return await engine.interruptAtToolBoundary(session.id, USER_MESSAGE_INTERRUPTION_REASON, {
    waitMs,
    beforeAbort: () => {
      if (getQueueItem(queueItemId)?.status !== "pending") return false;
      // The turn is going to be cut: what this sender had parked is read with the message, in send order, as one turn.
      // (Folded only now, so a send that does not end up cutting anything keeps today's turn per message.)
      foldParkedLateralSends(session.sessionKey || session.sourceRef || session.id, queueItemId);
      // The cut turn's own answer is no longer wanted: it settles as interrupted, as for any message that cuts a turn.
      supersedeRunningTurn(getSession(session.id) ?? session);
      context.emit("session:interrupted", { sessionId: session.id, reason: "new message" });
      return true;
    },
  });
}

/** Between two tool calls: a message that arrives during one would have Claude Code move it to the background, and the turn may then end without its result. */
const JOIN: SteerOptions = { betweenCalls: true };

/**
 * Hand the row to the running turn, which reads it at its next tool boundary
 * and carries on. The turn is not ended and keeps its attempt, so its notice
 * goes where it was going. Undefined when the turn cannot take it: the row then
 * waits for the turn to end, as any send does.
 */
async function joinRunningTurn({ engine, session, queueItemId, callerSessionId }: LateralInterrupt, waitMs: number): Promise<LateralInterruptOutcome | undefined> {
  const fresh = getSession(session.id) ?? session;
  // The operator's own turn is theirs until it ends.
  if (fresh.attemptOperatorTurn === true) return undefined;
  if (getQueueItem(queueItemId)?.status !== "pending" || !isSteerableEngine(engine) || !engine.canSteer(session.id, JOIN)) return undefined;
  // What this sender sent before goes in with it, in send order: read after the turn, it would undo the newer word.
  foldParkedLateralSends(session.sessionKey || session.sourceRef || session.id, queueItemId);
  const message = `${getQueueItem(queueItemId)!.prompt}\n\n${joinedNote(noticeTargetSessionId(fresh) === callerSessionId)}`;
  registerSteeredDelivery(queueItemId, Promise.resolve().then(() => engine.steer(session.id, message, {
    ...JOIN,
    // The wait can be as long as the call: the row may have been cancelled meanwhile.
    stillWanted: () => getQueueItem(queueItemId)?.status === "pending",
  })));
  return await joinOutcome(queueItemId, steerInFlight(queueItemId)!, waitMs);
}

/** What the target reads after the message: that its turn goes on, and who still gets that turn's answer. A message sent back
 *  to the session waiting on the turn would count as the turn's report, and the answer itself would not be sent. */
function joinedNote(senderAwaitsTurn: boolean): string {
  const carryOn = "This message reached you in the middle of a turn. Take it into account, then carry on with that turn unless it tells you to stop.";
  return senderAwaitsTurn
    ? `${carryOn} Its sender is waiting for this turn's answer and gets it when the turn ends, so do not message it separately.`
    : `${carryOn} Whoever asked for the turn still gets its answer, not this sender: message the sender if it needs a reply.`;
}

/** How the hand-over stands after at most `waitMs`. */
async function joinOutcome(queueItemId: string, handedOver: Promise<SteerOutcome>, waitMs: number): Promise<LateralInterruptOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<"joining">((resolve) => {
    timer = setTimeout(() => resolve("joining"), waitMs);
    timer.unref?.();
  });
  const outcome = await Promise.race([handedOver, waited]).finally(() => clearTimeout(timer));
  if (outcome === "joining") return "joining";
  if (outcome === "steered") return "joined";
  if (outcome === "next-turn") return outcome;
  // Taken back out: its own turn has it already, or the running one could not take it and it waits for that to end.
  return getQueueItem(queueItemId)?.status === "pending" ? "refused" : "over";
}
