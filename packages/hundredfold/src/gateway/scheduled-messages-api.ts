import { mayMessageSession } from "./private-session-gate.js";
import { recordWriters } from "../calendar/privacy/people-writes.js";
import type { Behind } from "../calendar/privacy/session-people.js";
import { initDb } from "../shared/db.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { recordedPerson, type RequestPerson } from "../calendar/privacy/request-person.js";
import { UNIDENTIFIED_TOOL_CALL_ERROR } from "../mcp/identity.js";
import { fireScheduledMessage } from "../sessions/scheduled-message-fire.js";
import { nudgeScheduledMessageTicker } from "../sessions/scheduled-message-ticker.js";
import {
  SCHEDULED_MESSAGES_MAX_LEAD_MS,
  SCHEDULED_MESSAGES_PENDING_CAP,
  cancelPendingScheduledMessage,
  countPendingScheduledMessages,
  dismissFailedScheduledMessage,
  getScheduledMessage,
  insertScheduledMessage,
  listScheduledMessagesFor,
  updatePendingScheduledMessage,
  type ScheduledMessage,
  type ScheduledMessageSender,
} from "../sessions/scheduled-messages.js";
import { getSession } from "../sessions/registry.js";
import { messageBodyError } from "../shared/message-body.js";
import { canReadSession } from "../calendar/privacy/session-access.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { isTerminalSession, TERMINAL_REFUSES_MESSAGES } from "../terminals/session.js";
import { isSpentDispatcher, SPENT_DISPATCHER_MESSAGE_REFUSAL } from "./work-item-authority.js";
import { readJsonBody } from "./http-helpers.js";
import { handOver } from "./hand-over.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import { SELF_MESSAGE_REFUSAL, type CallerIdentity } from "./session-comm-guards.js";
import type { ApiContext } from "./api.js";

/**
 * Send-later messages: the routes over `scheduled_messages`.
 *
 *   POST   /api/sessions/:id/scheduled-messages   schedule one
 *   GET    /api/sessions/:id/scheduled-messages   the pending and recently failed ones
 *   PATCH  /api/scheduled-messages/:id            edit the text or the time of a pending one
 *   DELETE /api/scheduled-messages/:id            cancel a pending one; dismiss a failed one
 *   POST   /api/scheduled-messages/:id/send       send a pending one now
 *
 * Open to the operator and to sessions; board members never reach this router.
 * Scheduling makes only the cheap checks `/message` would make now. Reach, the
 * lateral caps, department scope and a stopped target are judged when the row
 * fires, by the message route itself (`sessions/scheduled-message-fire.ts`).
 */

export interface ScheduledMessagesApiOptions {
  /** The gateway's verified view of who is calling. */
  resolveCaller: () => CallerIdentity;
  /** What private-board and scheduler-run content the caller may read. */
  visibility: () => Visibility;
  /** The signed-in account behind an operator request, when there is one. */
  operatorUserId: () => string | undefined;
  /** Who the operator-side request is, so that when the message is due it is sent as them (call C79). */
  operatorPerson: () => RequestPerson;
  /** Who is behind this request, as `session_people` keeps them (call C85): whoever edits a pending message is behind the chat it will be sent to. */
  behind?: () => Behind;
  emit: ApiContext["emit"];
}

const ATTACHMENT_MAX_COUNT = 20;
const ATTACHMENT_ID_MAX_LENGTH = 200;
const SEND_AT_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const SEND_AT_EXAMPLE = "an ISO 8601 timestamp with a time zone, such as 2026-12-14T09:00:00Z";

type Actor = ScheduledMessageSender;
type FieldResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** The scheduled row as every client sees it. */
export function serializeScheduledMessage(message: ScheduledMessage) {
  return {
    id: message.id,
    sessionId: message.targetSessionId,
    message: message.message,
    attachments: message.attachments,
    sendAt: message.sendAt,
    status: message.status,
    ...(message.error ? { error: message.error } : {}),
    ...(message.sentAt ? { sentAt: message.sentAt } : {}),
    from: message.sender.kind === "session"
      ? { kind: "session" as const, sessionId: message.sender.sessionId, employee: getSession(message.sender.sessionId)?.employee ?? null }
      : { kind: "operator" as const },
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
  };
}

/** Whether the date and clock in an ISO string exist: `Date.parse` rolls 2027-02-29 over to March 1 instead of refusing it. */
function isRealCalendarTime(text: string): boolean {
  const [year, month, day, hour, minute, second] = text.split(/[-T:.Z+]/).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const realDate = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return realDate && hour <= 23 && minute <= 59 && (second === undefined || Number.isNaN(second) || second <= 59);
}

/** `sendAt` as an ISO instant in the future, no further out than a year and a day. */
export function readSendAt(raw: unknown, now = Date.now()): FieldResult<string> {
  const text = typeof raw === "string" ? raw.trim() : "";
  const at = SEND_AT_FORMAT.test(text) && isRealCalendarTime(text) ? Date.parse(text) : Number.NaN;
  if (Number.isNaN(at)) return { ok: false, error: `sendAt must be ${SEND_AT_EXAMPLE}` };
  if (at <= now) return { ok: false, error: "sendAt is in the past: send it now instead" };
  if (at - now > SCHEDULED_MESSAGES_MAX_LEAD_MS) return { ok: false, error: "sendAt is more than 366 days ahead" };
  return { ok: true, value: new Date(at).toISOString() };
}

function readAttachments(raw: unknown, actor: Actor): FieldResult<string[]> {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, error: "attachments must be an array of file ids" };
  if (raw.length === 0) return { ok: true, value: [] };
  if (actor.kind === "session") return { ok: false, error: "attachments can be scheduled only by the operator: a session's send carries text" };
  const valid = raw.every((id) => typeof id === "string" && id.trim() && id.length <= ATTACHMENT_ID_MAX_LENGTH);
  if (!valid) return { ok: false, error: "attachments must be an array of file ids" };
  if (raw.length > ATTACHMENT_MAX_COUNT) return { ok: false, error: `attachments are limited to ${ATTACHMENT_MAX_COUNT} files` };
  return { ok: true, value: raw.map((id: string) => id.trim()) };
}

async function readObjectBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  const read = await readJsonBody(req, res);
  if (!read.ok) return undefined;
  if (!read.body || typeof read.body !== "object" || Array.isArray(read.body)) {
    badRequest(res, "The body must be a JSON object");
    return undefined;
  }
  return read.body as Record<string, unknown>;
}

/** The caller as a sender, or undefined once a 403 has been written. */
function actorOf(res: ServerResponse, caller: CallerIdentity): Actor | undefined {
  if (caller.kind === "operator") return { kind: "operator" };
  if (caller.kind === "session") return { kind: "session", sessionId: caller.callerId };
  json(res, {
    error: caller.kind === "unidentified-tool" ? UNIDENTIFIED_TOOL_CALL_ERROR : "Only the operator or a session can schedule messages.",
  }, 403);
  return undefined;
}

/** The sender's own row, or the operator's say over any: false once a 403 has been written. */
function mayChange(res: ServerResponse, actor: Actor, message: ScheduledMessage, verb: string): boolean {
  if (actor.kind === "operator") return true;
  if (message.sender.kind === "session" && message.sender.sessionId === actor.sessionId) return true;
  json(res, { error: `Only the sender or the operator can ${verb} a scheduled message.` }, 403);
  return false;
}

/** What `/message` refuses a session sender for before it looks at the target, asked now so it is told now. Undefined once answered. */
function sessionSenderOk(res: ServerResponse, actor: Actor, targetId: string): boolean {
  if (actor.kind !== "session") return true;
  if (actor.sessionId === targetId) return badRequest(res, SELF_MESSAGE_REFUSAL), false;
  const caller = getSession(actor.sessionId);
  if (!caller) return badRequest(res, `unknown caller session "${actor.sessionId}" — agent-initiated sends need a live caller session`), false;
  if (isSpentDispatcher(caller)) return json(res, { error: SPENT_DISPATCHER_MESSAGE_REFUSAL }, 403), false;
  return true;
}

/**
 * Whether a waiting message is the reader's to see: the chat it waits for must be one they may read (what it says, and
 * whether it exists at all, is that chat's), and so must its sender's. Its words are its sender's, whose private content
 * may not be theirs though they may read the session it is for (FR-078). A deleted sender's marks still say whose it was.
 */
export function readsScheduledMessage(visibility: Visibility, { sender, targetSessionId }: ScheduledMessage): boolean {
  if (!canReadSession(visibility, getSession(targetSessionId) ?? { id: targetSessionId })) return false;
  return sender.kind !== "session" || canReadSession(visibility, getSession(sender.sessionId) ?? { id: sender.sessionId });
}

/** The row in the path, or undefined once a 404 has been written: one the caller may not read is unknown to them. */
function rowFor(res: ServerResponse, id: string, options: ScheduledMessagesApiOptions): ScheduledMessage | undefined {
  const row = getScheduledMessage(id);
  if (row && readsScheduledMessage(options.visibility(), row)) return row;
  notFound(res);
  return undefined;
}

function tellViews(options: ScheduledMessagesApiOptions, message: ScheduledMessage): void {
  options.emit("scheduled-messages:updated", { sessionId: message.targetSessionId });
}

/** The text, time and files of a new send, or undefined once a 400 has been written. */
function readNewSend(res: ServerResponse, body: Record<string, unknown>, actor: Actor): { message: string; sendAt: string; attachments: string[] } | undefined {
  const textError = messageBodyError(body.message);
  if (textError) return badRequest(res, textError), undefined;
  const sendAt = readSendAt(body.sendAt);
  if (!sendAt.ok) return badRequest(res, sendAt.error), undefined;
  const attachments = readAttachments(body.attachments, actor);
  if (!attachments.ok) return badRequest(res, attachments.error), undefined;
  return { message: body.message as string, sendAt: sendAt.value, attachments: attachments.value };
}

async function createRoute(req: IncomingMessage, res: ServerResponse, targetId: string, options: ScheduledMessagesApiOptions): Promise<void> {
  const target = getSession(targetId);
  if (!target) return notFound(res);
  if (isTerminalSession(target)) return json(res, { error: TERMINAL_REFUSES_MESSAGES }, 409);
  const caller = options.resolveCaller();
  const actor = actorOf(res, caller);
  if (!actor) return;
  const body = await readObjectBody(req, res);
  const send = body && readNewSend(res, body, actor);
  if (!send || !sessionSenderOk(res, actor, targetId)) return;
  if (countPendingScheduledMessages(actor) >= SCHEDULED_MESSAGES_PENDING_CAP) {
    return json(res, { error: `At most ${SCHEDULED_MESSAGES_PENDING_CAP} messages can be waiting to send at once; cancel one or wait for one to go.` }, 409);
  }
  // The words are written now and may go out after a connector's marks have lapsed, so their session is marked now.
  const created = handOver(caller, () => insertScheduledMessage({
    targetSessionId: targetId,
    sender: actor,
    userId: actor.kind === "operator" ? recordedPerson(options.operatorPerson()) : undefined,
    ...send,
  }), () => [targetId]);
  tellViews(options, created);
  nudgeScheduledMessageTicker();
  json(res, { scheduledMessage: serializeScheduledMessage(created) }, 201);
}

function listRoute(res: ServerResponse, targetId: string, options: ScheduledMessagesApiOptions): void {
  if (!getSession(targetId)) return notFound(res);
  const actor = actorOf(res, options.resolveCaller());
  if (!actor) return;
  const rows = listScheduledMessagesFor(targetId, actor.kind === "session" ? { senderSessionId: actor.sessionId } : {});
  const seen = options.visibility();
  json(res, { scheduledMessages: rows.filter((row) => readsScheduledMessage(seen, row)).map(serializeScheduledMessage) });
}

/** The changes of an edit, or undefined once a 400 has been written. */
function readEdit(res: ServerResponse, body: Record<string, unknown>): { message?: string; sendAt?: string } | undefined {
  if (body.message === undefined && body.sendAt === undefined) return badRequest(res, "Give a message or a sendAt to change"), undefined;
  const changes: { message?: string; sendAt?: string } = {};
  if (body.message !== undefined) {
    const textError = messageBodyError(body.message);
    if (textError) return badRequest(res, textError), undefined;
    changes.message = body.message as string;
  }
  if (body.sendAt !== undefined) {
    const sendAt = readSendAt(body.sendAt);
    if (!sendAt.ok) return badRequest(res, sendAt.error), undefined;
    changes.sendAt = sendAt.value;
  }
  return changes;
}

/** It goes out as whoever set it, but an edit of its words makes them the editor's: they are behind the chat from this moment (call C85). */
function recordEditor(edited: ScheduledMessage, wordsChanged: boolean, options: ScheduledMessagesApiOptions): void {
  if (wordsChanged) recordWriters(initDb(), edited.targetSessionId, options.behind?.());
}

/** The edit asked for, or nothing with the refusal answered. */
async function allowedEdit(req: IncomingMessage, res: ServerResponse, actor: { kind: string }, row: ScheduledMessage, options: ScheduledMessagesApiOptions) {
  const body = await readObjectBody(req, res);
  const changes = body && readEdit(res, body);
  if (!changes) return undefined;
  // New words are a new send: a session that may no longer message the chat rewrites nothing into it.
  const target = changes.message !== undefined && actor.kind === "session" ? getSession(row.targetSessionId) : undefined;
  if (target && !mayMessageSession(options.visibility(), target)) return notFound(res), undefined;
  return changes;
}

async function editRoute(req: IncomingMessage, res: ServerResponse, id: string, options: ScheduledMessagesApiOptions): Promise<void> {
  const row = rowFor(res, id, options);
  if (!row) return;
  const caller = options.resolveCaller();
  const actor = actorOf(res, caller);
  if (!actor || !mayChange(res, actor, row, "edit")) return;
  const changes = await allowedEdit(req, res, actor, row, options);
  if (!changes) return;
  // A change of time alone hands no words over.
  const edited = handOver(caller, () => updatePendingScheduledMessage(id, changes),
    (updated) => [changes.message === undefined ? undefined : updated?.targetSessionId]);
  if (!edited) return json(res, { error: `Only a pending message can be edited; this one is ${getScheduledMessage(id)?.status ?? "gone"}.` }, 409);
  recordEditor(edited, changes.message !== undefined, options);
  tellViews(options, edited);
  nudgeScheduledMessageTicker();
  json(res, { scheduledMessage: serializeScheduledMessage(edited) });
}

function cancelRoute(res: ServerResponse, id: string, options: ScheduledMessagesApiOptions): void {
  const row = rowFor(res, id, options);
  if (!row) return;
  const actor = actorOf(res, options.resolveCaller());
  if (!actor || !mayChange(res, actor, row, "cancel")) return;
  if (row.status === "failed") {
    if (!dismissFailedScheduledMessage(id)) return notFound(res);
    tellViews(options, row);
    return json(res, { id, dismissed: true });
  }
  const cancelled = cancelPendingScheduledMessage(id);
  if (!cancelled) return json(res, { error: `Only a pending message can be cancelled; this one is ${getScheduledMessage(id)?.status ?? "gone"}.` }, 409);
  tellViews(options, cancelled);
  nudgeScheduledMessageTicker();
  json(res, { scheduledMessage: serializeScheduledMessage(cancelled) });
}

async function sendNowRoute(res: ServerResponse, id: string, options: ScheduledMessagesApiOptions): Promise<void> {
  const row = rowFor(res, id, options);
  if (!row) return;
  const actor = actorOf(res, options.resolveCaller());
  if (!actor || !mayChange(res, actor, row, "send")) return;
  if (row.status !== "pending") return json(res, { error: `Only a pending message can be sent now; this one is ${row.status}.` }, 409);
  const fired = await fireScheduledMessage(id, {
    onChanged: (message) => tellViews(options, message),
    onTargetUnarchived: (sessionId) => options.emit("session:updated", { sessionId }),
  });
  if (!fired) return json(res, { error: "This message is already being sent or was changed; look again." }, 409);
  const scheduledMessage = serializeScheduledMessage(fired.message);
  if (fired.sent) return json(res, { scheduledMessage });
  json(res, { error: fired.message.error, scheduledMessage }, fired.status && fired.status >= 400 ? fired.status : 502);
}

async function handleSessionRoutes(req: IncomingMessage, res: ServerResponse, route: ParsedRoute, options: ScheduledMessagesApiOptions): Promise<boolean> {
  const session = matchRoute("/api/sessions/:id/scheduled-messages", route.pathname);
  if (!session) return false;
  if (route.method === "POST") return await createRoute(req, res, session.id, options), true;
  if (route.method === "GET") return listRoute(res, session.id, options), true;
  return false;
}

async function handleRowRoutes(req: IncomingMessage, res: ServerResponse, route: ParsedRoute, options: ScheduledMessagesApiOptions): Promise<boolean> {
  const send = matchRoute("/api/scheduled-messages/:id/send", route.pathname);
  if (send) return route.method === "POST" && (await sendNowRoute(res, send.id, options), true);
  const one = matchRoute("/api/scheduled-messages/:id", route.pathname);
  if (!one) return false;
  if (route.method === "PATCH") return await editRoute(req, res, one.id, options), true;
  if (route.method === "DELETE") return cancelRoute(res, one.id, options), true;
  return false;
}

/** Dispatch the five routes; false when the request is none of them. */
export async function handleScheduledMessagesApi(
  req: IncomingMessage,
  res: ServerResponse,
  route: ParsedRoute,
  options: ScheduledMessagesApiOptions,
): Promise<boolean> {
  return await handleSessionRoutes(req, res, route, options) || await handleRowRoutes(req, res, route, options);
}
