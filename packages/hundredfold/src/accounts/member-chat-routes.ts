import type { IncomingMessage, ServerResponse } from "node:http";
import type { Database as DatabaseType } from "better-sqlite3";
import { isOwnEmployeeOf, personalEmployeesOf } from "../calendar/privacy/personal-employees.js";
import { orgRegistry } from "../gateway/org-registry.js";
import { readJsonBody } from "../gateway/http-helpers.js";
import { badRequest, json, notFound } from "../gateway/route-helpers.js";
import { getHold } from "../sessions/held/held-sessions.js";
import { chatStopOf } from "../sessions/held/member-chat-stops.js";
import { listChatsOf } from "../sessions/held/member-chats.js";
import { archiveSession, getMessagePage, getSession } from "../sessions/registry.js";
import { pendingTurnMessageIds } from "../sessions/queue-item-registry.js";
import { messageBodyError } from "../shared/message-body.js";
import type { Session } from "../shared/types.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { ownChatOf, ownChatToWriteIn } from "./member-chat-access.js";
import type { MemberRoute, MemberRouteContext } from "./member-context.js";

/**
 * A board member's chats with their own employees (call C95): list, open, start, write in, stop and archive, under `/api/member/chats`.
 *
 * Only a chat with one of the member's own employees that was held from the start is theirs here. Any other session (a company employee's,
 * an owner's, another member's, a scheduler run's, one that was never held) is answered as one that does not exist: the same status and
 * body as a made-up id, reached by the same steps, and never "forbidden". Nothing else of the general chat routes is open to a member: no
 * search, terminal, files, attachments, copy, engine change, queue control or other chat's reading.
 */

const MESSAGE_MAX = 64 * 1024;
const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;
const SHOWN_ROLES = new Set(["user", "assistant", "notification"]);

/** A path that names a place on this machine says nothing a member needs and tells them where things are kept. */
const withoutPaths = (text: string): string => text.replace(/(?:\/[\w.@~+-]+){2,}/g, "…");

/** What a member is told of a chat: nothing of how it runs, and nothing of the engine's session. */
function chatView(ctx: MemberRouteContext, session: Session): Record<string, unknown> {
  const db = ctx.deps.accounts.getDb();
  const employee = session.employee ? orgRegistry(ctx.deps.getConfig() as never).get(session.employee) : undefined;
  const stop = chatStopOf(db, session.id);
  return {
    id: session.id,
    employee: session.employee,
    employeeName: employee?.displayName ?? session.employee,
    title: session.title ?? null,
    engine: session.engine,
    model: session.model ?? null,
    status: session.status,
    createdAt: session.createdAt,
    lastActivity: session.lastActivity,
    archived: !!session.archivedAt,
    // Why the chat ended when it did not end by itself: "you", or "owner" when an owner ended it (they are never told which).
    stopped: stop ? { by: stop.by === "owner" ? "owner" : "you", reason: stop.reason, at: stop.at } : null,
    closed: getHold(session.id)?.closedAt != null,
    ...errorOf(session),
  };
}

/** What a chat that ended in an error says of it, as words with no place on this machine in them. */
const errorOf = (session: Session): { error?: string } =>
  session.status === "error" && session.lastError ? { error: withoutPaths(session.lastError).slice(0, 500) } : {};

/** The member's own employees, as a chat can be started with them. */
function employeesOf(ctx: MemberRouteContext, db: DatabaseType, person: string): Array<Record<string, unknown>> {
  const registry = orgRegistry(ctx.deps.getConfig() as never);
  return personalEmployeesOf(db, person).flatMap((name) => {
    const employee = registry.get(name);
    return employee ? [{ name, displayName: employee.displayName, engine: employee.engine, model: employee.model ?? null }] : [];
  });
}

function pageSize(raw: string | null): number {
  const asked = raw !== null && /^\d+$/.test(raw) ? Number(raw) : PAGE_DEFAULT;
  return Math.min(Math.max(asked, 1), PAGE_MAX);
}

/** `GET /api/member/chats?employee=&archived=1&limit=&before=`: the member's chats and the employees they can start one with. */
function listChats(ctx: MemberRouteContext): void {
  const db = ctx.deps.accounts.getDb();
  const person = memberIdentity(ctx.principal.userId);
  const query = ctx.route.url.searchParams;
  const limit = pageSize(query.get("limit"));
  const employee = query.get("employee") ?? undefined;
  const ids = listChatsOf(db, person, { employee, archived: query.get("archived") === "1", limit: limit + 1, before: query.get("before") ?? undefined });
  const chats = ids.slice(0, limit).flatMap((id) => getSession(id) ?? []);
  json(ctx.res, { chats: chats.map((chat) => chatView(ctx, chat)), hasMore: ids.length > limit, employees: employeesOf(ctx, db, person) });
}

/** A JSON object with only these fields, or undefined once the refusal is written. */
async function readFields(req: IncomingMessage, res: ServerResponse, allowed: ReadonlySet<string>): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(req, res, { maxBytes: MESSAGE_MAX + 4096, rejectDuplicateTopLevelKeys: true, allowEmpty: true });
  if (!parsed.ok) return undefined;
  const body = parsed.body === null ? {} : parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return void badRequest(res, "request body must be a JSON object");
  const stray = Object.keys(body).filter((name) => !allowed.has(name));
  if (stray.length > 0) return void badRequest(res, `${stray.join(", ")} ${stray.length > 1 ? "are" : "is"} not accepted`);
  return body as Record<string, unknown>;
}

function wordsOf(res: ServerResponse, value: unknown, field: string): string | undefined {
  const problem = messageBodyError(value, field);
  if (problem) return void badRequest(res, problem);
  if ((value as string).length > MESSAGE_MAX) return void badRequest(res, `${field} is too long`);
  return value as string;
}

/** `POST /api/member/chats {employee, prompt}`: a new chat with one of the member's own employees. */
async function startChat(ctx: MemberRouteContext): Promise<void> {
  const db = ctx.deps.accounts.getDb();
  const hands = ctx.deps.chats;
  const body = await readFields(ctx.req, ctx.res, new Set(["employee", "prompt"]));
  if (!hands || !body) return hands ? undefined : notFound(ctx.res);
  const prompt = wordsOf(ctx.res, body.prompt, "prompt");
  if (prompt === undefined) return;
  // An employee that is not theirs is one that does not exist, whatever the name is.
  if (typeof body.employee !== "string" || !isOwnEmployeeOf(db, body.employee, memberIdentity(ctx.principal.userId))) return notFound(ctx.res);
  const started = await hands.start({ userId: ctx.principal.userId, employee: body.employee, prompt });
  if (!started.ok) return json(ctx.res, { error: started.error, ...(started.code ? { code: started.code } : {}) }, started.status);
  json(ctx.res, { chat: chatView(ctx, started.session) }, 201);
}

/** The chat in the path if it is the member's own, else the answer for one that does not exist (written here); undefined then. */
function ownChat(ctx: MemberRouteContext): Session | undefined {
  const session = ownChatOf(ctx.deps.accounts.getDb(), ctx.principal.userId, ctx.params.id ?? "");
  if (!session) notFound(ctx.res);
  return session;
}

/** `GET /api/member/chats/:id?before=<message id>&limit=`: the chat, and its words (not how the turn ran) newest last. */
function openChat(ctx: MemberRouteContext): void {
  const session = ownChat(ctx);
  if (!session) return;
  const query = ctx.route.url.searchParams;
  const page = getMessagePage(session.id, { before: query.get("before") ?? undefined, limit: pageSize(query.get("limit")), withoutThinking: true });
  const waiting = pendingTurnMessageIds(session.id, session.sessionKey || session.sourceRef || session.id);
  json(ctx.res, {
    chat: chatView(ctx, session),
    messages: page.messages.filter((message) => SHOWN_ROLES.has(message.role) && !message.toolCall && !message.partial)
      .map((message) => ({ id: message.id, role: message.role, content: message.content, timestamp: message.timestamp, ...(waiting.has(message.id) ? { queued: true } : {}) })),
    hasOlder: page.hasOlder,
  });
}

/** `POST /api/member/chats/:id/message {message}`: the member's words, queued behind a turn that runs now. */
async function writeInChat(ctx: MemberRouteContext): Promise<void> {
  const db = ctx.deps.accounts.getDb();
  const session = ownChat(ctx);
  if (!session) return;
  const body = await readFields(ctx.req, ctx.res, new Set(["message"]));
  const message = body && wordsOf(ctx.res, body.message, "message");
  if (message === undefined || !ctx.deps.chats) return;
  const writable = ownChatToWriteIn(db, ctx.principal.userId, session.id);
  if (!writable) return json(ctx.res, { error: "This chat is closed. Start a new one", status: "not_delivered" }, 409);
  if (writable.archivedAt) return json(ctx.res, { error: "This chat is archived. Start a new one", status: "not_delivered" }, 409);
  const sent = ctx.deps.chats.send(writable, message);
  if (sent.status === "unavailable") return json(ctx.res, { error: "This assistant's engine is not available", status: "not_delivered" }, 503);
  json(ctx.res, { status: "queued", messageId: sent.messageId, chat: chatView(ctx, getSession(session.id) ?? session) });
}

/** `POST /api/member/chats/:id/stop`: what runs ends and what waits is dropped; the chat is theirs to write in again. */
async function stopChat(ctx: MemberRouteContext): Promise<void> {
  const session = ownChat(ctx);
  if (!session) return;
  if (!(await readFields(ctx.req, ctx.res, new Set()))) return;
  const stopped = ctx.deps.chats?.stop(session, "member", "stopped");
  if (!stopped) return notFound(ctx.res);
  json(ctx.res, { status: "stopped", wasRunning: stopped.wasRunning, cancelledMessages: stopped.cancelled });
}

/** `POST /api/member/chats/:id/archive`: puts a chat away; not while it runs or waits. */
async function archiveChat(ctx: MemberRouteContext): Promise<void> {
  const session = ownChat(ctx);
  if (!session) return;
  if (!(await readFields(ctx.req, ctx.res, new Set()))) return;
  if (session.status === "running" || session.status === "waiting") return json(ctx.res, { error: "Stop the chat before archiving it" }, 409);
  const archived = archiveSession(session.id);
  ctx.deps.emit?.("session:updated", { sessionId: session.id });
  json(ctx.res, { chat: chatView(ctx, archived ?? session) });
}

export const MEMBER_CHAT_ROUTES: readonly MemberRoute[] = [
  { method: "GET", pattern: "/api/member/chats", run: listChats },
  { method: "POST", pattern: "/api/member/chats", run: startChat },
  { method: "GET", pattern: "/api/member/chats/:id", run: openChat },
  { method: "POST", pattern: "/api/member/chats/:id/message", run: writeInChat },
  { method: "POST", pattern: "/api/member/chats/:id/stop", run: stopChat },
  { method: "POST", pattern: "/api/member/chats/:id/archive", run: archiveChat },
];
