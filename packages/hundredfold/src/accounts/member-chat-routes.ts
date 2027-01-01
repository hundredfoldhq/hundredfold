import type { IncomingMessage, ServerResponse } from "node:http";
import type { Database as DatabaseType } from "better-sqlite3";
import { isOwnEmployeeOf, personalEmployeesOf } from "../calendar/privacy/personal-employees.js";
import { orgRegistry } from "../gateway/org-registry.js";
import { readJsonBody } from "../gateway/http-helpers.js";
import { badRequest, json, notFound } from "../gateway/route-helpers.js";
import { listChatsOf } from "../sessions/held/member-chats.js";
import { checkMemberTurn } from "../sessions/held/allowance-check.js";
import { modelOfTurn } from "../sessions/held/allowance-turn.js";
import { archiveSession, getMessagePage, getSession } from "../sessions/registry.js";
import { pendingTurnMessageIds } from "../sessions/queue-item-registry.js";
import { messageBodyError } from "../shared/message-body.js";
import type { HundredfoldConfig, Session } from "../shared/types.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { chatsClosedTo, ownChatOf, ownChatToWriteIn } from "./member-chat-access.js";
import { CUT_OFF, liveHeadOf } from "./member-chat-live.js";
import { REMOVED_EMPLOYEE, UNREADABLE_EMPLOYEE_NAME } from "../gateway/own-employee-words.js";
import { makeStanding } from "./member-employees-routes.js";
import { chatEmployeeStanding, chatKind, chatState, wordsOfMessage } from "./member-chat-view.js";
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

/** What a member is told of a chat: who it is with, what it runs on, and how it stands. */
function chatView(ctx: MemberRouteContext, session: Session): Record<string, unknown> {
  const db = ctx.deps.accounts.getDb();
  const standing = chatEmployeeStanding(db, session);
  const employee = standing === "own" && session.employee ? orgRegistry(ctx.deps.getConfig() as never).get(session.employee) : undefined;
  return {
    id: session.id,
    employee: session.employee,
    // Its display name where it can be read; else what it is, and never its file's name.
    employeeName: employee?.displayName ?? (standing === "unreadable" ? UNREADABLE_EMPLOYEE_NAME : REMOVED_EMPLOYEE),
    engine: session.engine,
    model: session.model ?? null,
    createdAt: session.createdAt,
    ...chatKind(db, ctx.principal.userId, session),
    ...chatState(db, session),
    ...(standing === "removed" ? { employeeRemoved: true } : {}),
    ...(standing === "unreadable" ? { employeeUnreadable: true } : {}),
  };
}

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

/** `GET /api/member/chats?employee=&archived=1&limit=&before=&beforeId=`: the member's chats, the employees they can start one with, and whether they may make one. */
function listChats(ctx: MemberRouteContext): void {
  const db = ctx.deps.accounts.getDb();
  const person = memberIdentity(ctx.principal.userId);
  const query = ctx.route.url.searchParams;
  const limit = pageSize(query.get("limit"));
  const employee = query.get("employee") ?? undefined;
  const ids = listChatsOf(db, person, { employee, archived: query.get("archived") === "1", limit: limit + 1, before: query.get("before") ?? undefined, beforeId: query.get("beforeId") ?? undefined, except: chatsClosedTo(db, ctx.principal.userId) });
  const chats = ids.slice(0, limit).flatMap((id) => getSession(id) ?? []);
  const last = chats[chats.length - 1];
  // The next page starts after the last chat shown: its time and its id, so that chats used in the same instant are none of them skipped.
  const next = ids.length > limit && last ? { before: last.lastActivity, beforeId: last.id } : null;
  json(ctx.res, { chats: chats.map((chat) => chatView(ctx, chat)), hasMore: ids.length > limit, next, employees: employeesOf(ctx, db, person), ...makeStanding(db, ctx.deps.getConfig() as HundredfoldConfig, person) });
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

/**
 * The chat for an action that takes a body, asked before the body is read and again after it: a body can arrive slowly, and the
 * member may have been taken off a board the chat carries while it did. Undefined once a refusal is written.
 */
async function ownChatAfterBody(ctx: MemberRouteContext, allowed: ReadonlySet<string>): Promise<{ session: Session; body: Record<string, unknown> } | undefined> {
  if (!ownChat(ctx)) return undefined;
  const body = await readFields(ctx.req, ctx.res, allowed);
  if (!body) return undefined;
  const session = ownChat(ctx);
  return session ? { session, body } : undefined;
}

/**
 * `GET /api/member/chats/:id?before=<message id>&limit=`: the chat, and its words (not how the turn ran) newest last. While a turn runs it also
 * carries `liveStream`, the words written so far (`member-chat-live.ts`), read in the same tick as the rows, for the page to join with `chat:delta`.
 */
function openChat(ctx: MemberRouteContext): void {
  const session = ownChat(ctx);
  if (!session) return;
  const query = ctx.route.url.searchParams;
  const page = getMessagePage(session.id, { before: query.get("before") ?? undefined, limit: pageSize(query.get("limit")), withoutThinking: true });
  const waiting = pendingTurnMessageIds(session.id, session.sessionKey || session.sourceRef || session.id);
  // An older page (`before`) is not of the turn that runs now.
  const live = query.get("before") ? undefined : liveHeadOf(session);
  json(ctx.res, {
    chat: chatView(ctx, session),
    messages: page.messages.filter((message) => SHOWN_ROLES.has(message.role) && !message.toolCall && !message.partial)
      .map((message) => ({
        id: message.id, role: message.role, content: wordsOfMessage(message.role, message.content), timestamp: message.timestamp,
        ...(waiting.has(message.id) ? { queued: true } : {}), ...(message.meta?.turnOutcome === CUT_OFF ? { cutOff: true } : {}),
      })),
    hasOlder: page.hasOlder,
    ...(live ? { liveStream: live } : {}),
  });
}

/** `POST /api/member/chats/:id/message {message}`: the member's words, queued behind a turn that runs now. */
async function writeInChat(ctx: MemberRouteContext): Promise<void> {
  const db = ctx.deps.accounts.getDb();
  const asked = await ownChatAfterBody(ctx, new Set(["message"]));
  if (!asked) return;
  const { session } = asked;
  const message = wordsOf(ctx.res, asked.body.message, "message");
  if (message === undefined || !ctx.deps.chats) return;
  const writable = ownChatToWriteIn(db, ctx.principal.userId, session.id);
  if (!writable) return json(ctx.res, { error: "This chat is closed. Start a new one", status: "not_delivered" }, 409);
  if (writable.archivedAt) return json(ctx.res, { error: "This chat is archived. Start a new one", status: "not_delivered" }, 409);
  // Asked before the words are queued, as before a chat is started: a member whose assistants are off or at the limit is told so, and nothing waits.
  const verdict = checkMemberTurn(db, ctx.deps.getConfig() as HundredfoldConfig, {
    person: memberIdentity(ctx.principal.userId), toolset: "held-chat", engine: writable.engine, model: modelOfTurn(ctx.deps.getConfig() as HundredfoldConfig, writable, {}),
  });
  if (!verdict.ok) return json(ctx.res, { error: verdict.message, code: verdict.reason, status: "not_delivered" }, 409);
  const sent = ctx.deps.chats.send(writable, message);
  if (sent.status === "unavailable") return json(ctx.res, { error: "This assistant's engine is not available", status: "not_delivered" }, 503);
  json(ctx.res, { status: "queued", messageId: sent.messageId, chat: chatView(ctx, getSession(session.id) ?? session) });
}

/** `POST /api/member/chats/:id/stop`: what runs ends and what waits is dropped; the chat is theirs to write in again. */
async function stopChat(ctx: MemberRouteContext): Promise<void> {
  const session = (await ownChatAfterBody(ctx, new Set()))?.session;
  if (!session) return;
  const stopped = ctx.deps.chats?.stop(session, "member", "stopped");
  if (!stopped) return notFound(ctx.res);
  json(ctx.res, { status: "stopped", wasRunning: stopped.wasRunning, cancelledMessages: stopped.cancelled });
}

/** `POST /api/member/chats/:id/archive`: puts a chat away; not while it runs or waits. */
async function archiveChat(ctx: MemberRouteContext): Promise<void> {
  const session = (await ownChatAfterBody(ctx, new Set()))?.session;
  if (!session) return;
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
