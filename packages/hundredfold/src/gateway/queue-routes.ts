// The operator surface over a session's durable turn queue. Split out of
// api.ts, which carries these routes' history and is at its size baseline.
import { recordWriters } from "../calendar/privacy/people-writes.js";
import type { Behind, NoteBehind } from "../calendar/privacy/session-people.js";
import { initDb } from "../shared/db.js";
import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import {
  withdrawAllPendingQueueItems,
  editPendingQueueItem,
  getQueueItem,
  getQueueItems,
  getSession,
  promotePendingQueueItem,
  withdrawPendingQueueItem,
} from "../sessions/registry.js";
import { compactionRunning } from "../sessions/compaction-in-flight.js";
import { mergePendingQueueItems } from "../sessions/queue-merge.js";
import { supersedeRunningTurn } from "../sessions/turn/superseded.js";
import { USER_MESSAGE_INTERRUPTION_REASON } from "../sessions/interruption-reasons.js";
import { isCompactCommand } from "../shared/skill-commands.js";
import { messageBodyError } from "../shared/message-body.js";
import { isInterruptibleEngine, type InterruptibleEngine, type Session } from "../shared/types.js";
import { readJsonBody } from "./http-helpers.js";
import { handOver } from "./hand-over.js";
import { badRequest, json, matchRoute, notFound } from "./route-helpers.js";
import type { ApiContext } from "./api.js";
import type { CallerIdentity } from "./session-comm-guards.js";

/** The queue is keyed by session key, not session id: a resumed session keeps its rows. */
function queueKey(session: Session): string {
  return session.sessionKey || session.sourceRef || session.id;
}

interface QueueRouteArgs {
  req: HttpRequest;
  res: ServerResponse;
  context: ApiContext;
  session: Session;
  params: Record<string, string>;
  /** Who is behind this write, as `session_people` keeps them (call C85). */
  behind: () => Behind;
  noteBehind: () => NoteBehind;
  caller: () => CallerIdentity;
}

/**
 * The item a caller may still act on: theirs, operator-visible, and not yet
 * claimed by a turn. Anything else is reported rather than silently ignored.
 */
function resolveEditableItem(res: ServerResponse, params: Record<string, string>, verb: string) {
  const item = getQueueItem(params.itemId);
  if (!item || item.sessionId !== params.id || item.internal) {
    notFound(res);
    return undefined;
  }
  if (item.status !== "pending") {
    json(res, { error: `Only a pending message can be ${verb}` }, 409);
    return undefined;
  }
  return item;
}

function cancelOneItem({ res, context, session, params }: QueueRouteArgs): void {
  if (!resolveEditableItem(res, params, "cancelled")) return;
  // The item can leave `pending` between the check and the write, as with edit.
  const withdrawn = withdrawPendingQueueItem(params.itemId);
  if (!withdrawn) return json(res, { error: "Only a pending message can be cancelled" }, 409);
  // The message id comes from the write, not the caller: every view drops that bubble.
  const messageId = withdrawn.messageId ?? undefined;
  context.emit("queue:updated", { sessionId: params.id, sessionKey: queueKey(session), ...(messageId ? { withdrawnMessageId: messageId } : {}) });
  return json(res, { status: "cancelled", itemId: params.itemId, ...(messageId ? { messageId } : {}) });
}

function listItems({ res, session }: QueueRouteArgs): void {
  return json(res, getQueueItems(queueKey(session)));
}

function clearPendingItems({ res, context, session, params }: QueueRouteArgs): void {
  const sessionKey = queueKey(session);
  // Withdraw only operator-visible rows, bubbles and all. SessionQueue checks
  // each durable row before execution, so no coarse in-memory cancellation is
  // needed here; setting one would also discard protected internal callback rows.
  const withdrawn = withdrawAllPendingQueueItems(sessionKey);
  // The ids come from the write, as for a single cancel: every view drops those bubbles.
  const messageIds = withdrawn.flatMap((item) => item.messageId ? [item.messageId] : []);
  context.emit("queue:updated", {
    sessionId: params.id,
    sessionKey,
    depth: 0,
    ...(messageIds.length > 0 ? { withdrawnMessageIds: messageIds } : {}),
  });
  return json(res, { status: "cleared", cancelled: withdrawn.length, ...(messageIds.length > 0 ? { messageIds } : {}) });
}

function pause({ res, context, session, params }: QueueRouteArgs): void {
  const sessionKey = queueKey(session);
  context.sessionManager.getQueue().pauseQueue(sessionKey);
  context.emit("queue:updated", { sessionId: params.id, sessionKey, paused: true });
  return json(res, { status: "paused", sessionId: params.id });
}

function resume({ res, context, session, params }: QueueRouteArgs): void {
  const sessionKey = queueKey(session);
  context.sessionManager.getQueue().resumeQueue(sessionKey);
  context.emit("queue:updated", { sessionId: params.id, sessionKey, paused: false });
  return json(res, { status: "resumed", sessionId: params.id });
}

async function editItem({ req, res, context, session, params, behind, noteBehind, caller }: QueueRouteArgs): Promise<void> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return;
  const body = (parsed.body ?? {}) as Record<string, unknown>;
  const prompt = body.prompt;
  if (typeof prompt !== "string") return badRequest(res, "prompt is required");
  const promptError = messageBodyError(prompt, "prompt");
  if (promptError) return badRequest(res, promptError);
  if (!resolveEditableItem(res, params, "edited")) return;
  // The words are now theirs: whoever edited the message is behind the chat (call C85), written with the edit or not at all.
  const updated = handOver(caller(), () => {
    const edited = editPendingQueueItem(params.itemId, prompt);
    if (edited) recordWriters(initDb(), session.id, behind(), noteBehind());
    return edited;
  }, (edited) => [edited && session.id]);
  // The item can leave `pending` between the check and the write; the edit
  // refuses rather than rewriting text an engine has already been handed.
  if (!updated) return json(res, { error: "Only a pending message can be edited" }, 409);
  context.emit("queue:updated", { sessionId: params.id, sessionKey: queueKey(session) });
  return json(res, { status: "updated", item: updated });
}

function isTurnRunning(engine: InterruptibleEngine, sessionId: string): boolean {
  return "isTurnRunning" in engine
    ? (engine as unknown as { isTurnRunning(id: string): boolean }).isTurnRunning(sessionId)
    : engine.isAlive(sessionId);
}

/**
 * Cut the live turn short so the promoted message runs next.
 *
 * Deliberately not `/stop`'s kill: that one also clears the queue, and here the
 * rest of the chain still has to drain behind the message being promoted.
 * A running compaction is never cut off, even by this: the promoted message
 * runs next, as soon as it has finished.
 */
function interruptRunningTurn(context: ApiContext, session: Session): void {
  if (session.status !== "running") return;
  if (compactionRunning(session.id)) return;
  const engine = context.sessionManager.getEngine(session.engine);
  if (!engine || !isInterruptibleEngine(engine) || !isTurnRunning(engine, session.id)) return;
  supersedeRunningTurn(session);
  engine.kill(session.id, USER_MESSAGE_INTERRUPTION_REASON);
  context.emit("session:interrupted", { sessionId: session.id, reason: "send now" });
}

/** A paused queue drains nothing: cutting the turn off there only loses the reply. */
function refusePaused(res: ServerResponse, context: ApiContext, sessionKey: string): boolean {
  if (!context.sessionManager.getQueue().isPaused(sessionKey)) return false;
  json(res, { error: "The queue is paused; resume it to send" }, 409);
  return true;
}

/**
 * Force-send everything parked: cut the running turn and send the parked
 * messages as one turn, folded in their existing order into the first that
 * can be folded, as a message sent now does with them. A row with no recorded
 * payload, and a session's first message (`ownTurn`), still run on their own,
 * in their places.
 */
function sendAllNow({ res, context, session, params }: QueueRouteArgs): void {
  const sessionKey = queueKey(session);
  if (refusePaused(res, context, sessionKey)) return;
  const parked = getQueueItems(sessionKey).filter((row) => row.status === "pending");
  const count = parked.length;
  const into = parked.find((row) => row.dispatch !== null && !row.dispatch.ownTurn && !isCompactCommand(row.prompt));
  if (into) mergePendingQueueItems(sessionKey, into.id);
  if (count > 0) interruptRunningTurn(context, session);
  context.emit("queue:updated", { sessionId: params.id, sessionKey });
  return json(res, { status: "sent-now", count });
}

function sendNow({ res, context, session, params }: QueueRouteArgs): void {
  const item = resolveEditableItem(res, params, "sent now");
  if (!item) return;
  const sessionKey = queueKey(session);
  if (refusePaused(res, context, sessionKey)) return;
  // The item can leave `pending` between the check and the write, as with edit.
  if (!promotePendingQueueItem(sessionKey, item.id)) return json(res, { error: "Only a pending message can be sent now" }, 409);
  interruptRunningTurn(context, session);
  context.emit("queue:updated", { sessionId: params.id, sessionKey });
  return json(res, { status: "sent-now", itemId: params.itemId });
}

/**
 * Most specific first: `/queue/:itemId` also matches `/queue/pause`, so only the
 * method keeps those two apart.
 */
const QUEUE_ROUTES: Array<{ method: string; pattern: string; run: (args: QueueRouteArgs) => void | Promise<void> }> = [
  { method: "POST", pattern: "/api/sessions/:id/queue/send-now", run: sendAllNow },
  { method: "POST", pattern: "/api/sessions/:id/queue/:itemId/send-now", run: sendNow },
  { method: "PATCH", pattern: "/api/sessions/:id/queue/:itemId", run: editItem },
  { method: "DELETE", pattern: "/api/sessions/:id/queue/:itemId", run: cancelOneItem },
  { method: "GET", pattern: "/api/sessions/:id/queue", run: listItems },
  { method: "DELETE", pattern: "/api/sessions/:id/queue", run: clearPendingItems },
  { method: "POST", pattern: "/api/sessions/:id/queue/pause", run: pause },
  { method: "POST", pattern: "/api/sessions/:id/queue/resume", run: resume },
];

/** Returns false when the request is not a queue route, so api.ts keeps matching. */
export async function handleSessionQueueRoute(
  { method, pathname }: { method: string; pathname: string },
  req: HttpRequest,
  res: ServerResponse,
  context: ApiContext,
  { behind, noteBehind, caller }: Pick<QueueRouteArgs, "behind" | "noteBehind" | "caller">,
): Promise<boolean> {
  for (const route of QUEUE_ROUTES) {
    if (route.method !== method) continue;
    const params = matchRoute(route.pattern, pathname);
    if (!params) continue;
    const session = getSession(params.id);
    if (!session) notFound(res);
    else await route.run({ req, res, context, session, params, behind, noteBehind, caller });
    return true;
  }
  return false;
}
