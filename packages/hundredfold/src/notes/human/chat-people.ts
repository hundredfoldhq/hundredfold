import type { Database as DatabaseType } from "better-sqlite3";
import { getUserByEmail } from "../../accounts/users.js";
import type { HookActor } from "../../board-hooks/types.js";
import { behind } from "../../calendar/causes.js";
import { causeInSeries } from "../../calendar/hooks/actor.js";
import { CONNECTOR_HAND_ON_MS } from "../../calendar/privacy/marks.js";
import { readRun } from "../../calendar/runs/store.js";
import {
  addNotePeople, asNoteBehind, BEHIND_EMAIL_PREFIX, BEHIND_NOBODY, BEHIND_OPERATOR, BEHIND_UNRECORDED, joinNoteBehind, noteRowsOf,
  NOTE_UNRECORDED, type NoteBehind,
} from "../../calendar/privacy/session-people.js";
import { REMOTE_MCP_SESSION_SOURCE } from "../../sessions/remote-mcp-session.js";
import { memberIdOf, memberIdentity } from "../../work-items/member-identity.js";
import { projectIdOfTodo } from "../../work-items/project-membership.js";
import type { WorkItemEvent } from "../../work-items/store.js";
import { commentWriters, writersOfText, type TextWriter } from "./authors.js";

/**
 * Who is behind a chat, for human notes (specs/025-notes-canvas, plan.md P7). It is two things joined, and `peopleBehindChat`
 * is the one function that joins them, so everything that asks, asks it:
 *
 * 1. the chat's own list, `session_note_people`: everybody who started it, fed it, or wrote the text it was started or fed with;
 * 2. the writers of the Todo it works on now, and of that Todo's project, looked up each time.
 *
 * A person's own agent works from a description that person wrote, so its chats have them behind them too, however they started.
 *
 * Each person is `@operator` or `user:<id>`, `unrecorded` stands for somebody who cannot be named, and `nobody` is the whole
 * answer only when nothing but the gateway is behind it. It is never an empty list.
 *
 * It does not count what a chat reads with its own tools: another Todo, a comment there, an attachment, another chat.
 */

/** The writers who count for a chat that started at `since`: a row closed by somebody taking the text on still counts for a chat from before. */
function counting(writers: readonly TextWriter[], since: string | null): string[] {
  return writers.filter((writer) => writer.until === null || (since !== null && since < writer.until)).map((writer) => writer.person);
}

interface CommentRow { id: string; body: string; editedAt: string | null; deletedAt: string | null }

function commentPeople(db: DatabaseType, todoId: string, since: string | null): string[] {
  const comments = db.prepare("SELECT id, body, edited_at AS editedAt, deleted_at AS deletedAt FROM work_item_comments WHERE work_item_id = ?")
    .all(todoId) as CommentRow[];
  // A deleted comment counts for a chat that started before it was deleted, and for no other.
  const couldRead = comments.filter((comment) => !comment.deletedAt || (since !== null && comment.deletedAt >= since));
  return couldRead.flatMap((comment) => counting(commentWriters(db, comment), since));
}

function projectPeople(db: DatabaseType, projectId: string, since: string | null): string[] {
  const project = db.prepare("SELECT name, description FROM projects WHERE id = ?").get(projectId) as { name: string; description: string | null } | undefined;
  if (!project) return [BEHIND_UNRECORDED];
  return counting(writersOfText(db, { kind: "project", ref: projectId }, [project.name, project.description]), since);
}

/**
 * Everybody who wrote the words of a Todo: its title and body, its comments, and its project's name and description. `since`
 * is when the chat that could have read them started, and null for one that is only now being made.
 */
export function peopleBehindTodo(db: DatabaseType, todoId: string, since: string | null): string[] {
  const todo = db.prepare("SELECT title, body FROM work_items WHERE id = ?").get(todoId) as { title: string; body: string | null } | undefined;
  if (!todo) return [BEHIND_UNRECORDED];
  const projectId = projectIdOfTodo(db, todoId);
  return [
    ...counting(writersOfText(db, { kind: "todo", ref: todoId }, [todo.title, todo.body]), since),
    ...commentPeople(db, todoId, since),
    ...(projectId ? projectPeople(db, projectId, since) : []),
  ];
}

const startedAt = (db: DatabaseType, sessionId: string): string | null =>
  (db.prepare("SELECT created_at FROM sessions WHERE id = ?").pluck().get(sessionId) as string | undefined) ?? null;

/**
 * What goes on a chat's list when the gateway quotes these Todos into it: their writers as they are now. `intoSessionId` is the
 * chat when it already exists. Quoting none is the gateway's own words.
 */
export function noteBehindTodos(db: DatabaseType, todoIds: readonly string[], intoSessionId?: string): NoteBehind {
  const since = intoSessionId === undefined ? null : startedAt(db, intoSessionId);
  return asNoteBehind([BEHIND_NOBODY, ...todoIds.flatMap((id) => peopleBehindTodo(db, id, since))]);
}

/** A connector's email is the account that has it now. */
function asSlot(db: DatabaseType, person: string): string {
  if (!person.startsWith(BEHIND_EMAIL_PREFIX)) return person;
  const user = getUserByEmail(db, person.slice(BEHIND_EMAIL_PREFIX.length));
  return user ? memberIdentity(user.id) : BEHIND_UNRECORDED;
}

/** The chat's own list. The remote connector has one chat for life, so there whoever is not its person counts for an hour. */
function listOf(db: DatabaseType, sessionId: string, source: string | undefined, now: number): string[] {
  const rows = noteRowsOf(db, sessionId);
  if (rows.length === 0) return [BEHIND_UNRECORDED];
  const counts = source !== REMOTE_MCP_SESSION_SOURCE
    ? rows
    : rows.filter((row) => row.person.startsWith(BEHIND_EMAIL_PREFIX) || Date.parse(row.at) > now - CONNECTOR_HAND_ON_MS);
  return counts.map((row) => asSlot(db, row.person));
}

interface ChatRow { source: string; workItemId: string | null; createdAt: string }

const chatRow = (db: DatabaseType, sessionId: string): ChatRow | undefined =>
  db.prepare("SELECT source, work_item_id AS workItemId, created_at AS createdAt FROM sessions WHERE id = ?").get(sessionId) as ChatRow | undefined;

/** Everybody behind a chat. It is also what the chat hands on: to a child, a copy, a message, and any text it writes. */
export function peopleBehindChat(db: DatabaseType, sessionId: string, now = Date.now()): NoteBehind {
  const chat = chatRow(db, sessionId);
  const todo = chat?.workItemId ? peopleBehindTodo(db, chat.workItemId, chat.createdAt) : [];
  return asNoteBehind([...listOf(db, sessionId, chat?.source, now), ...personOfAgent(db, sessionId), ...todo]);
}

/** Whose own agent the chat is of, as the chat was marked when it was made: it is kept when the agent is removed. */
function personOfAgent(db: DatabaseType, sessionId: string): string[] {
  return db.prepare("SELECT person FROM personal_employee_sessions WHERE session_id = ?").pluck().all(sessionId) as string[];
}

/** Called before a chat's Todo link changes: what the Todo's writers wrote stays with it. */
export function keepTodoPeople(db: DatabaseType, sessionId: string): void {
  const chat = chatRow(db, sessionId);
  if (!chat?.workItemId) return;
  addNotePeople(db, sessionId, asNoteBehind([BEHIND_NOBODY, ...peopleBehindTodo(db, chat.workItemId, chat.createdAt)]));
}

const LINKED_UNDER_SQL = `
WITH RECURSIVE under(id) AS (
  SELECT ?
  UNION SELECT w.id FROM work_items w JOIN under u ON w.parent_id = u.id
)
SELECT id, created_at AS createdAt FROM sessions WHERE work_item_id IN (SELECT id FROM under)`;

/** Called when the Todo, and with it every Todo below, has left the project `projectId`: its writers stay with the chats on them. */
export function keepProjectPeople(db: DatabaseType, todoId: string, projectId: string): void {
  for (const chat of db.prepare(LINKED_UNDER_SQL).all(todoId) as Array<{ id: string; createdAt: string }>) {
    addNotePeople(db, chat.id, asNoteBehind([BEHIND_NOBODY, ...projectPeople(db, projectId, chat.createdAt)]));
  }
}

/** Whether there is at most one instance owner, so that "the operator did it" names one person. */
function oneOwner(db: DatabaseType): boolean {
  return (db.prepare("SELECT count(*) FROM users WHERE instance_role = 'owner' AND status = 'active'").pluck().get() as number) <= 1;
}

/** What an event records as its author where the change was made in somebody's Google account. */
const GOOGLE_ACTORS: ReadonlySet<string> = new Set(["google", "google-calendar"]);

/**
 * The gateway's own actors, as the code writes them: what one of these does, the gateway does by itself. Anything else that
 * names no chat and no person is somebody who cannot be named, so a new actor is "not recorded" until it is listed here.
 * The calendar's run and repeating Todo actors are not here: each stands for whoever caused it.
 */
const GATEWAY_ACTORS: ReadonlySet<string> = new Set([
  "reconciler", "park-expiry", "policy:trust", "policy:dependency-release", "policy:account-removal", "availability-resume", "todo-recovery",
  "quiet-watch", "dispatch-schedule", "board-walk", "placer", "personal-board", "child-settle-wake", "hundredfold", "migration",
]);

/** A Todo's `created` event records its source as the actor (work-items/store.ts). These name no person by themselves. */
const TODO_SOURCES: ReadonlySet<string> = new Set(["delegation", "cron", "workflow", "session", "connector", "goal"]);

const RUN_PREFIX = "run:";

/** `todoId` is the Todo the event is on, where the caller has it: what a gateway-made Todo and a repeating one go by. */
interface EventActor { kind: string; raw: string | null; sessionId?: string; member?: string; todoId?: string }

/**
 * Who is behind a write known only by the actor its event records. A calendar run or a repeating Todo stands for whoever
 * caused it (calendar/causes.ts).
 */
export function noteBehindActor(db: DatabaseType, actor: EventActor): NoteBehind {
  const series = actor.todoId
    ? causeInSeries({ workItemId: actor.todoId, kind: "status_change", actor: actor.raw } as WorkItemEvent)
    : undefined;
  return joinNoteBehind(...behind((series ?? actor) as HookActor).map((cause) => noteBehindCause(db, cause)));
}

/** The account the event carries, where it carries one. */
function accountOf({ member, raw }: EventActor): string | undefined {
  if (member) return memberIdentity(member);
  return raw && memberIdOf(raw) !== undefined ? raw : undefined;
}

/** A session or a board member, where the event says which; otherwise what the actor's name tells. */
function noteBehindCause(db: DatabaseType, actor: EventActor): NoteBehind {
  if (actor.sessionId) return peopleBehindChat(db, actor.sessionId);
  const account = accountOf(actor);
  return account ? asNoteBehind([account]) : noteBehindName(db, actor);
}

/**
 * An actor that names no chat and no account. A person in the app or in their Google account is an owner: an event calls
 * them the operator whichever it was, so with more than one owner account nobody can say which.
 */
function noteBehindName(db: DatabaseType, { kind, raw, todoId }: EventActor): NoteBehind {
  const name = raw ?? "";
  if (kind === "operator" || GOOGLE_ACTORS.has(name)) return asNoteBehind([oneOwner(db) ? BEHIND_OPERATOR : BEHIND_UNRECORDED]);
  // Whoever wrote the Todo, a job's writers among them, where that was kept and the Todo is known.
  if (TODO_SOURCES.has(name)) return asNoteBehind(todoId ? peopleBehindTodo(db, todoId, null) : []);
  if (name.startsWith(RUN_PREFIX)) return noteBehindRun(db, name.slice(RUN_PREFIX.length));
  return asNoteBehind([kind === "system" && GATEWAY_ACTORS.has(name) ? BEHIND_NOBODY : BEHIND_UNRECORDED]);
}

/** A run nobody's change caused works from its calendar's rules: whoever is behind its chat. */
function noteBehindRun(db: DatabaseType, runId: string): NoteBehind {
  const session = readRun(db, runId)?.sessionId;
  return session ? peopleBehindChat(db, session) : NOTE_UNRECORDED;
}
