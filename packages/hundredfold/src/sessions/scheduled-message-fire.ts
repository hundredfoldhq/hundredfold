import {
  CALLER_SESSION_CAPABILITY_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  TOOL_CALL_HEADER_VALUE,
  ensureSessionCapability,
} from "../mcp/identity.js";
import { personRecorded } from "../calendar/privacy/request-person.js";
import { ACT_AS_HEADER } from "../gateway/auth.js";
import { initDb } from "../shared/db.js";
import { internalGatewayConnection, internalGatewayHeaders } from "./callback-connection.js";
import { SCHEDULED_REPLAY_HEADER } from "./message-events-schema.js";
import { getSession, unarchiveSession } from "./registry.js";
import { deletePendingArchive } from "./todo-archive-pending.js";
import { isStoppedByUser } from "./stopped-marker.js";
import {
  claimScheduledMessage,
  getScheduledMessage,
  markScheduledMessageFailed,
  markScheduledMessageSent,
  type ScheduledMessage,
} from "./scheduled-messages.js";

/**
 * Sending a scheduled message: the real request, over loopback, as its sender.
 *
 * Nothing is inserted directly. The send goes through `POST /api/sessions/:id/message`,
 * so reach, the lateral caps, department scope, a stopped or terminal target and
 * every other guard on that route judge it now, exactly as if the sender had
 * pressed send at this moment. The sender's identity is rebuilt, not stored: an
 * operator send carries the gateway's own bearer; a session send carries the
 * headers its MCP server would (`mcp/toolkit.ts`), with the capability derived
 * from the gateway's key, so a sender that has since been deleted, or whose
 * department scope changed, is refused by the route and not by us.
 */

export const SEND_TIMEOUT_MS = 30_000;
export const SENDER_GONE_ERROR = "The session that scheduled this message no longer exists.";
export const SENDER_STOPPED_ERROR = "The session that scheduled this message was stopped, so it was not sent.";
export const TARGET_GONE_ERROR = "The session this message was addressed to no longer exists.";
export const OUTCOME_UNKNOWN_ERROR =
  "The gateway could not confirm the send, so it may already have been delivered: check the chat before sending it again.";

export interface ScheduledMessageFireDeps {
  /** Where the gateway listens, and its bearer; defaults to the gateway's own record. */
  connection?: () => { baseUrl: string; token?: string };
  fetchFn?: typeof fetch;
  capability?: (sessionId: string) => string;
  timeoutMs?: number;
  now?: () => Date;
  /** A row changed: tell every view of the target session. */
  onChanged?: (message: ScheduledMessage) => void;
  /** A delivery took its target out of the archive (or out of the Todo-done archive's queue): tell every view of the session list, as an operator unarchive does. */
  onTargetUnarchived?: (sessionId: string) => void;
}

export interface ScheduledMessageFireResult {
  /** The row as it stands after the attempt. */
  message: ScheduledMessage;
  sent: boolean;
  /** The message route's status, when it was asked. */
  status?: number;
}

function replayHeaders(message: ScheduledMessage, gateway: { token?: string }, deps: ScheduledMessageFireDeps): Record<string, string> {
  const headers = { ...internalGatewayHeaders(gateway), [SCHEDULED_REPLAY_HEADER]: "1" };
  // A message set from the app goes as whoever set it: the gateway's own bearer, naming that account or none.
  if (message.sender.kind !== "session") return { ...headers, ...actingAsHeader(message) };
  const sessionId = message.sender.sessionId;
  return {
    ...headers,
    [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
    [CALLER_SESSION_HEADER]: sessionId,
    [CALLER_SESSION_CAPABILITY_HEADER]: (deps.capability ?? ensureSessionCapability)(sessionId),
  };
}

function actingAsHeader(message: ScheduledMessage): Record<string, string> {
  const person = personRecorded(initDb(), message.userId);
  if (person.kind === "gateway") return {};
  return { [ACT_AS_HEADER]: person.kind === "account" ? `user:${person.userId}` : "none" };
}

function replayBody(message: ScheduledMessage): Record<string, unknown> {
  return {
    message: message.message,
    delivery: "queue",
    ...(message.attachments.length > 0 ? { attachments: message.attachments } : {}),
    // A key the route holds for its dedupe window: a retried request lands once.
    ...(message.sender.kind === "session" ? { idempotencyKey: message.id } : {}),
  };
}

/** The route's own words for a refusal, or a plain status line when it sent none. */
async function refusalText(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const parsed: unknown = JSON.parse(text);
    const error = parsed && typeof parsed === "object" ? (parsed as { error?: unknown }).error : undefined;
    if (typeof error === "string" && error.trim()) return error.trim().slice(0, 1000);
  } catch {
    // Not JSON: fall through to the status line.
  }
  return `The message route answered ${response.status}.`;
}

function settle(
  deps: ScheduledMessageFireDeps,
  id: string,
  outcome: { sent: true } | { sent: false; error: string },
  status?: number,
): ScheduledMessageFireResult {
  const now = deps.now?.() ?? new Date();
  const updated = outcome.sent ? markScheduledMessageSent(id, now) : markScheduledMessageFailed(id, outcome.error, now);
  const message = updated ?? getScheduledMessage(id)!;
  deps.onChanged?.(message);
  return { message, sent: outcome.sent, ...(status !== undefined ? { status } : {}) };
}

/** Why the send cannot even be asked, when something it names is gone or its sender was stopped; the route's own refusal text for either is not a useful one. */
function missingParty(message: ScheduledMessage): string | undefined {
  if (!getSession(message.targetSessionId)) return TARGET_GONE_ERROR;
  if (message.sender.kind !== "session") return undefined;
  const sender = getSession(message.sender.sessionId);
  if (!sender) return SENDER_GONE_ERROR;
  // Stopping a session stops what it set going: its pending sends do not outlive the stop.
  return isStoppedByUser(sender) ? SENDER_STOPPED_ERROR : undefined;
}

/**
 * A scheduled delivery from the operator that the message route took (any 2xx) unarchives its target. The sender asked for that
 * conversation to continue, and a chat archived while the send was pending would otherwise take the message into a chat nobody
 * sees. Never on a refused or failed send: nothing continued. It has an operator unarchive's standing, as
 * `POST /api/sessions/:id/unarchive` gives it: the registry's own unarchive, and the Todo-done archive's wait for this session
 * cleared, so the sweep that archives a busy session once it settles does not take it back when the turn this message started
 * ends. Only the operator holds that power: a session sender is refused the unarchive route, so its scheduled send does what its
 * immediate send does, delivered with the archive left as it stands.
 */
function continueTarget(sessionId: string, deps: ScheduledMessageFireDeps): void {
  const wasArchived = !!getSession(sessionId)?.archivedAt;
  if (wasArchived) unarchiveSession(sessionId);
  const wasWaiting = deletePendingArchive(sessionId);
  if (wasArchived || wasWaiting) deps.onTargetUnarchived?.(sessionId);
}

async function postToRoute(message: ScheduledMessage, deps: ScheduledMessageFireDeps): Promise<{ response?: Response; error?: string }> {
  const gateway = (deps.connection ?? internalGatewayConnection)();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? SEND_TIMEOUT_MS);
  try {
    const response = await (deps.fetchFn ?? fetch)(`${gateway.baseUrl}/api/sessions/${encodeURIComponent(message.targetSessionId)}/message`, {
      method: "POST",
      headers: replayHeaders(message, gateway, deps),
      body: JSON.stringify(replayBody(message)),
      signal: controller.signal,
    });
    return { response };
  } catch {
    // The request may have reached the route before the connection failed: at most once means it is not sent again.
    return { error: OUTCOME_UNKNOWN_ERROR };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Claim one pending row and send it. Undefined when another caller already
 * holds it (or it is not pending): the loser of a race does nothing. A row is
 * `sending` only between the claim and the settle below.
 */
export async function fireScheduledMessage(id: string, deps: ScheduledMessageFireDeps = {}): Promise<ScheduledMessageFireResult | undefined> {
  if (!claimScheduledMessage(id, deps.now?.() ?? new Date())) return undefined;
  const claimed = getScheduledMessage(id)!;
  deps.onChanged?.(claimed);
  const missing = missingParty(claimed);
  if (missing) return settle(deps, id, { sent: false, error: missing });
  const { response, error } = await postToRoute(claimed, deps);
  if (!response) return settle(deps, id, { sent: false, error: error! });
  if (response.ok) {
    await response.text().catch(() => "");
    if (claimed.sender.kind !== "session") continueTarget(claimed.targetSessionId, deps);
    return settle(deps, id, { sent: true }, response.status);
  }
  return settle(deps, id, { sent: false, error: await refusalText(response) }, response.status);
}
