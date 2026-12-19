import { reachRefusalFor } from "../calendar/privacy/dispatch-refusal.js";
import { checkMemberTurn } from "../sessions/held/allowance-check.js";
import { modelOfTurn } from "../sessions/held/allowance-turn.js";
import { clearChatStop, recordChatStop } from "../sessions/held/member-chat-stops.js";
import { chatPersonOf } from "../sessions/held/member-chats.js";
import { clearDelegationCompletionContract } from "../sessions/delegation-completion-contract.js";
import { enqueueQueueItem } from "../sessions/queue-item-registry.js";
import { getSession, updateSession } from "../sessions/registry.js";
import { claimIncomingTurn } from "../sessions/incoming-turn.js";
import { initDb } from "../shared/db.js";
import { memberIdentity } from "../work-items/member-identity.js";
import type { MemberChatHands } from "../accounts/member-context.js";
import { keepWordsSoFar } from "../accounts/member-chat-live.js";
import type { Session } from "../shared/types.js";
import type { ApiContext } from "./api.js";
import { orgRegistry } from "./org-registry.js";
import { endStopOnDeliberateSend, stopSession } from "./session-stop.js";
import { sessionCommGuards } from "./session-comm-guards.js";
import { spawnSession } from "./spawn-session.js";
import { dispatchWebSessionRun } from "./web-session-dispatch.js";

/**
 * What a board member's own chats are made of on the gateway's side (call C95): the start, the words in, and the stop. The member's
 * routes (accounts/member-chat-routes.ts) judge who may be reached and which chat is theirs; what runs is the gateway's own,
 * through the same places any chat is started, written in and stopped, so a member's chat has the same queue, the same turn and the same
 * hold as any held chat.
 *
 * What is different from the operator's chat, on purpose: a message always waits for the turn running now, and never cuts it off (a
 * message sent while a turn runs waits for its own); nothing is attached to it; and what is behind the chat is the member alone.
 */

/** The member's words, queued behind any turn that runs now and run in their turn (`MemberChatHands.send`). */
function sendMessage(context: ApiContext, session: Session, message: string): ReturnType<MemberChatHands["send"]> {
  const db = initDb();
  const sessionKey = session.sessionKey || session.sourceRef || session.id;
  // A message from the member is a fresh start for the chat, as any person's message is: it resets the relay chain and the stop.
  sessionCommGuards.clearInboundHop(session.id);
  let current = clearDelegationCompletionContract(getSession(session.id) ?? session);
  const claim = claimIncomingTurn({
    sessionId: current.id, sessionKey, prompt: message, isNotification: false, role: "user", content: message, media: [],
  });
  endStopOnDeliberateSend(current);
  clearChatStop(db, current.id);
  // A message on a chat that waits for a usage limit is a "try now": leave the wait, and the message runs.
  if (current.status === "waiting") current = updateSession(current.id, { status: "idle", lastActivity: new Date().toISOString(), lastError: null }) ?? current;
  if (current.status === "interrupted") current = updateSession(current.id, { status: "running", lastActivity: new Date().toISOString(), lastError: null }) ?? current;
  context.sessionManager.getQueue().clearCancelled(sessionKey);
  const queueItemId = enqueueQueueItem(current.id, sessionKey, message, { messageId: claim.messageId, dispatch: { attachments: [], speechDerived: false } });
  context.emit("queue:updated", { sessionId: current.id, sessionKey });
  const engine = context.sessionManager.getEngine(current.engine);
  if (!engine) return { status: "unavailable" };
  dispatchWebSessionRun(current, message, engine, context, { queueItemId, userTurn: true });
  return { status: "queued", messageId: claim.messageId, queueItemId };
}

export const memberChats = (context: ApiContext): MemberChatHands => ({
  async start({ userId, employee, prompt }) {
    const db = initDb();
    const person = memberIdentity(userId);
    const starter = { kind: "person", slots: [person] } as const;
    const refused = reachRefusalFor(db, employee, starter);
    if (refused) return { ok: false, status: 409, error: refused.message, code: refused.code };
    const emp = orgRegistry(context.getConfig()).get(employee);
    // Asked before the chat is made, so a member whose assistants are off, or at the limit, is told so and is left no chat with nothing in it.
    const verdict = emp && checkMemberTurn(db, context.getConfig(), { person, toolset: "held-chat", engine: emp.engine, model: modelOfTurn(context.getConfig(), { engine: emp.engine, model: emp.model ?? null }, {}) });
    if (verdict && !verdict.ok) return { ok: false, status: 409, error: verdict.message, code: verdict.reason };
    const spawned = await spawnSession(context, {
      prompt, employee, starter, behind: [person], userId,
      requester: { person, source: "started", scopeBoard: null },
    });
    if (!spawned.ok) return { ok: false, status: spawned.status ?? 400, error: spawned.error };
    return { ok: true, session: spawned.session };
  },

  send: (session, message) => sendMessage(context, session, message),

  stop(session, by, reason) {
    // A removed employee's chat keeps the words its turn had written: the stop drops them when the turn settles.
    if (reason === "removed") keepWordsSoFar(session);
    const stopped = stopSession(context, session, session.status);
    recordChatStop(initDb(), session.id, by, reason);
    context.emit("session:updated", { sessionId: session.id });
    return { wasRunning: stopped.wasRunning, cancelled: stopped.cancelled };
  },
});

/**
 * A stop by the general route is an owner's, since a member has no such route: when the session is a member's chat that something ran or
 * waited in, the member is told so. A stop of a chat with nothing running and nothing waiting records nothing.
 */
export function noteOwnerStopOfChat(sessionId: string, stopped: { wasRunning: boolean; cancelled: number }): void {
  const db = initDb();
  if ((stopped.wasRunning || stopped.cancelled > 0) && chatPersonOf(db, sessionId) !== undefined) recordChatStop(db, sessionId, "owner", "stopped");
}
