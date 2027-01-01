import { everyMarkedNote, inheritNoteMarks, markedNotes, recordNoteMarks, sessionsMarkedNote } from "../../calendar/privacy/marks.js";
import { isOwnEmployeeOf, memberWrittenIntoRefusal } from "../../calendar/privacy/personal-employees.js";
import { reachRefusalFor } from "../../calendar/privacy/dispatch-refusal.js";
import { Visibility } from "../../calendar/privacy/readable.js";
import { runOwner } from "../../calendar/privacy/run-sessions.js";
import { mayReadMarked } from "../../notes/human/access.js";
import { canReadSession } from "../../calendar/privacy/session-access.js";
import { chatsClosedTo } from "../../accounts/member-chat-access.js";
import { agentReadableContent } from "../../shared/full-message.js";
import { getHold } from "../../sessions/held/held-sessions.js";
import { getMessages, getSession, listChildSessions } from "../../sessions/registry.js";
import type { Session } from "../../shared/types.js";
import { readJsonBody } from "../http-helpers.js";
import { badRequest, json, notFound } from "../route-helpers.js";
import { ownEmployeeRefusal } from "../member-start.js";
import { stopSession } from "../session-stop.js";
import { spawnSession } from "../spawn-session.js";
import { behindOf, noteBehindOf, HAND_ON, starterOf, type HeldContext } from "./context.js";
import { peekJsonObject } from "../department-scope/body.js";

/**
 * A held session's chats (call C93): inside its department, which is its person's own employees and nobody else's. It starts one,
 * writes in one, reads one, lists them and stops one of those. A chat with a company employee, an owner's or another member's
 * does not exist for it, whatever it is told of it. A note's marks (specs/025-notes-canvas, FR-032) are asked and handed on
 * here, where the words are.
 */

const MESSAGE_MAX = 64 * 1024;
const READ_LAST_MAX = 200;

async function readBody(held: HeldContext, allowed: ReadonlySet<string>): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(held.req, held.res, { maxBytes: MESSAGE_MAX + 4096, rejectDuplicateTopLevelKeys: true, allowEmpty: true });
  if (!parsed.ok) return undefined;
  const body = parsed.body === null ? {} : parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return void badRequest(held.res, "request body must be a JSON object");
  const stray = Object.keys(body).filter((name) => !allowed.has(name));
  if (stray.length > 0) return void badRequest(held.res, `${stray.join(", ")} ${stray.length > 1 ? "are" : "is"} not available to this assistant`);
  return body as Record<string, unknown>;
}

const validText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value.length <= MESSAGE_MAX;
const ownEmployee = (held: HeldContext, name: unknown): name is string => typeof name === "string" && isOwnEmployeeOf(held.db, name, held.person);

/**
 * Whether it may reach what a chat holds: every private board the chat carries is its person's still (FR-078), or the chat is
 * its own.
 */
function mayBeToldOf(held: HeldContext, session: Session): boolean {
  return canReadSession(new Visibility(held.db, { kind: "session", sessionId: held.session.id, employee: held.session.employee ?? null }), session);
}

/**
 * A chat of one of its person's own employees, which is held, was not stopped, is not a scheduler run's and is not closed to
 * its person; any other is a chat that does not exist, to read, write in and stop alike. A run on a member's calendar takes no
 * one's message and is read by nobody's chat, whoever's employee ran it.
 */
function ownChat(held: HeldContext, id: string | undefined): Session | undefined {
  const session = id ? getSession(id) : undefined;
  const hold = session ? getHold(session.id) : undefined;
  if (!session || !hold || hold.person !== held.person || runOwner(held.db, session.id) !== undefined || memberWrittenIntoRefusal(held.db, held.person, session) !== undefined || !mayBeToldOf(held, session)) return void notFound(held.res);
  return session;
}

/**
 * Whether this session may be given a chat's words or title, by the notes that chat is marked with. One that is given them
 * takes the marks.
 */
function givenWords(held: HeldContext, sessionId: string): boolean {
  if (sessionId === held.session.id) return true;
  const notes = markedNotes(held.db, [sessionId]);
  const reader = { kind: "session" as const, sessionId: held.session.id, employee: held.session.employee ?? null };
  if (!notes.every((note) => mayReadMarked(held.db, reader, note))) return false;
  recordNoteMarks(held.db, held.session.id, notes);
  return true;
}

/** A chat with one of its person's own employees, for a prompt: a new session, linked to this one as its child. */
export async function startChat(held: HeldContext): Promise<void> {
  const body = await readBody(held, new Set(["prompt", "employee"]));
  if (!body) return;
  const { prompt, employee } = body;
  if (!validText(prompt)) return badRequest(held.res, "prompt is required and must be a non-empty string");
  if (!ownEmployee(held, employee)) return json(held.res, { error: "A chat is started with the member's own agents only: name one", code: "personal_employee" }, 403);
  const refused = reachRefusalFor(held.db, employee, starterOf(held));
  if (refused) return json(held.res, { error: refused.message, code: refused.code }, 409);
  // The member's allowance is asked as their own Start asks it, before the chat is made: a refused start leaves no empty chat behind.
  const unable = ownEmployeeRefusal(held.db, held.context.getConfig(), held.person, employee);
  if (unable) return json(held.res, unable.body, unable.status);
  const spawned = await spawnSession(held.context, {
    prompt, employee, parentSessionId: held.session.id, starter: starterOf(held), behind: behindOf(held), noteBehind: noteBehindOf(held),
    requester: { person: held.person, source: "started", scopeBoard: null },
    // In the write that makes the chat, so that it is marked before its first turn can run.
    onCreated: (sessionId) => inheritNoteMarks(held.db, held.session.id, sessionId),
  });
  if (!spawned.ok) return spawned.status === 403 ? void json(held.res, { error: spawned.error }, 403) : badRequest(held.res, spawned.error);
  const { id, title, engine, model, status } = spawned.session;
  json(held.res, { id, employee, title: title ?? null, engine, model: model ?? null, status }, 201);
}

/**
 * The words a chat is sent, judged: the chat is one of its person's own, not its own session, not stopped, and the body carries
 * nothing but the message and a retry key. Answers its refusal itself; undefined for any other.
 */
async function wordsForChat(held: HeldContext): Promise<true | undefined> {
  const body = await peekJsonObject(held.req, held.res);
  if (body === null) return undefined;
  if (!body) return void badRequest(held.res, "request body must be a JSON object");
  const stray = Object.keys(body).filter((name) => name !== "message" && name !== "idempotencyKey");
  if (stray.length > 0) return void badRequest(held.res, `${stray.join(", ")} ${stray.length > 1 ? "are" : "is"} not available to this assistant`);
  const target = ownChat(held, held.params.id);
  if (!target) return undefined;
  if (!validText(body.message)) return void badRequest(held.res, "message is required and must be a non-empty string");
  if (target.id === held.session.id) return void badRequest(held.res, "cannot message your own session — write your conclusion in your reply instead.");
  if (getHold(target.id)?.closedAt) return void json(held.res, { error: "That chat was stopped", status: "not_delivered" }, 409);
  return true;
}

/**
 * Words into a chat of one of its person's own employees. Once the chat and the words are judged the send is the ordinary one
 * (`POST /api/sessions/:id/message`, which this session's request is handed on to): the same loop limit between two chats, the
 * same retry key, the same framing as a message from a colleague and the same refusal of a chat its person stopped.
 */
export async function writeInChat(held: HeldContext): Promise<typeof HAND_ON | undefined> {
  return (await wordsForChat(held)) ? HAND_ON : undefined;
}

/** What a chat holds, as words: who said what, and nothing of how the turn ran. */
export function readChat(held: HeldContext): void {
  const session = ownChat(held, held.params.id);
  if (!session) return;
  if (!givenWords(held, session.id)) return notFound(held.res);
  const raw = held.route.url.searchParams.get("last");
  const last = raw !== null && /^\d+$/.test(raw) ? Math.min(Number(raw), READ_LAST_MAX) : 20;
  const spoken = getMessages(session.id).filter((message) => message.role === "user" || message.role === "assistant" || message.role === "notification");
  const messages = (last === 0 ? spoken : spoken.slice(-last)).map((message) => ({ role: message.role, content: agentReadableContent(message), timestamp: message.timestamp }));
  json(held.res, {
    id: session.id, title: session.title ?? null, employee: session.employee ?? null, engine: session.engine, model: session.model ?? null,
    status: session.status, lastActivity: session.lastActivity, parentSessionId: session.parentSessionId ?? null, messages,
  });
}

const summary = (session: Session) => ({
  id: session.id, title: session.title ?? null, employee: session.employee ?? null, engine: session.engine, status: session.status,
  lastActivity: session.lastActivity, parentSessionId: session.parentSessionId ?? null,
});

/** The chats it started, or a colleague's: inside its department only. */
export function listChats(held: HeldContext): void {
  const kind = held.route.pathname.endsWith("/children") ? "children" : "group";
  if (kind === "children") {
    if (held.params.id !== held.session.id) return notFound(held.res);
    return json(held.res, listChildSessions(held.session.id).filter((child) => ownChat({ ...held, res: silent() }, child.id) && givenWords(held, child.id)).map(summary));
  }
  const group = held.route.url.searchParams.get("group");
  if (group === null || !isOwnEmployeeOf(held.db, group, held.person)) return json(held.res, []);
  const raw = Number(held.route.url.searchParams.get("limit") ?? 50);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  // Left out before the limit is taken, so that closed chats do not push open ones off the end. A list names no chat, so
  // every one a note marks goes too, as from an agent's lists. A chat always reads itself.
  const closed = [...chatsClosedTo(held.db, held.userId), ...sessionsMarkedNote(held.db, everyMarkedNote(held.db))].filter((id) => id !== held.session.id);
  const rows = held.db.prepare("SELECT id FROM sessions WHERE employee = ? AND archived_at IS NULL AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY last_activity DESC LIMIT ?")
    .pluck().all(group, JSON.stringify(closed), limit) as string[];
  json(held.res, rows.map((id) => getSession(id)).filter((session): session is Session => !!session && getHold(session.id)?.person === held.person && runOwner(held.db, session.id) === undefined).map(summary));
}

/** `ownChat` answers a missing chat on `res`; a list only wants to know. */
function silent(): HeldContext["res"] {
  return { writeHead() { return this; }, end() { return this; }, setHeader() { return this; } } as unknown as HeldContext["res"];
}

/** A chat of its person's own employees, ended: what is running stops, what is written stays. */
export async function stopChat(held: HeldContext): Promise<void> {
  const body = await readBody(held, new Set());
  if (!body) return;
  const session = ownChat(held, held.params.id);
  if (!session) return;
  const stopped = stopSession(held.context, session, session.status);
  if (stopped.changed) held.context.emit("session:updated", { sessionId: session.id });
  json(held.res, { action: "stopped", sessionId: session.id, wasRunning: stopped.wasRunning, cancelledMessages: stopped.cancelled });
}
