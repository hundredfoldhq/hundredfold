import type { Database as DatabaseType } from "better-sqlite3";
import type { IncomingMessage } from "node:http";
import { requestOrigin } from "../../accounts/origin.js";
import type { AccountsRuntime } from "../../accounts/runtime.js";
import { getUserById } from "../../accounts/users.js";
import { isActiveOwner, operatorMode } from "../../calendar/operator-mode.js";
import { onlyPersonBehind, personalSlots, sessionStanding } from "../../calendar/privacy/personal-employees.js";
import { personSlots, type Reader } from "../../calendar/privacy/readable.js";
import { requesterOf } from "../../calendar/privacy/requesters.js";
import { runOwner } from "../../calendar/privacy/run-sessions.js";
import { BEHIND_UNKNOWN, BEHIND_UNRECORDED, noteCopySource, noteStarterOf } from "../../calendar/privacy/session-people.js";
import { ACT_AS_HEADER, authSessionUserId, hasGatewayBearerAuth, verifiedAuthDeviceId } from "../../gateway/auth.js";
import { CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER, TOOL_CALL_HEADER } from "../../mcp/identity.js";
import { REMOTE_MCP_SESSION_SOURCE } from "../../sessions/remote-mcp-session.js";
import { sessionScopeDepartment } from "../../sessions/session-scope.js";
import { wireHeader, wireHeaderAliases } from "../../shared/wire-names.js";
import { departmentScope, scopeDepartmentOfItem } from "../../work-items/department-scope.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { peopleBehindChat, peopleBehindTodo } from "./chat-people.js";

/**
 * Who may reach a human note (specs/025-notes-canvas: FR-009, FR-030 to FR-036, plan.md P7). This module is the one judge:
 * routes, the live connection, tools, search, files and the chats a note marks all ask it, and none keeps a rule of its own.
 *
 * Whatever is not understood here is `none`: a chat of a kind not listed, a chat whose origin cannot be followed, a note
 * with no row. Nothing is opened by default.
 *
 * Everything is judged when asked, from the rows as they are. The one thing kept is what `markedNoteReader` works out about
 * a chat, for the length of the request or frame it was made for, so access taken back is gone on the next one.
 */

export type NoteAccess = "none" | "read" | "edit" | "owner";

/** Why a writer keeps a chat or a Todo from a note (FR-035). */
export type ClosedBy = "somebody_else" | "not_recorded";

interface Note {
  id: string;
  owner: string | null;
  openToCompany: boolean;
  locked: boolean;
  deleted: boolean;
  purged: boolean;
}

function noteOf(db: DatabaseType, noteId: string): Note | undefined {
  const row = db.prepare("SELECT owner, open_to_company AS open, locked, deleted_at AS deletedAt, purged_at AS purgedAt FROM human_notes WHERE id = ?")
    .get(noteId) as { owner: string | null; open: number; locked: number; deletedAt: string | null; purgedAt: string | null } | undefined;
  if (!row) return undefined;
  return {
    id: noteId, owner: row.owner, openToCompany: row.open === 1, locked: row.locked !== 0,
    deleted: row.deletedAt !== null || row.purgedAt !== null, purged: row.purgedAt !== null,
  };
}

/* ── People ─────────────────────────────────────────────────────────────────── */

/** A note that is theirs, shared with them under these roles, or neither. */
function ofRoles(slots: readonly string[], owner: string | null, roles: readonly string[]): NoteAccess {
  if (owner !== null && slots.includes(owner)) return "owner";
  if (roles.includes("edit")) return "edit";
  return roles.includes("read") ? "read" : "none";
}

/** The `since` of whoever sees all of a note's history, its owner. Every reading of the history is given one. */
export const FROM_THE_START = ""

/**
 * From when whoever holds these person slots sees a note's history, its versions and their files: all of it for the owner,
 * from their `since` on for anybody it is shared with, and nothing for anybody else. Whether they may see any of it now is
 * `noteAccess`'s to say, and is asked first.
 */
export function historyFrom(db: DatabaseType, slots: readonly string[], noteId: string): string | undefined {
  const note = noteOf(db, noteId);
  if (!note) return undefined;
  if (note.owner !== null && slots.includes(note.owner)) return FROM_THE_START;
  const since = db.prepare("SELECT min(since) FROM human_note_people WHERE note_id = ? AND person IN (SELECT value FROM json_each(?))")
    .pluck().get(noteId, JSON.stringify(slots)) as string | null;
  return since ?? undefined;
}

/** The latest time the operator's notes came to be this account's: a change of who the operator is, or of the account. */
function operatorSince(db: DatabaseType, userId: string | undefined): string {
  const chosen = db.prepare("SELECT chosen_at FROM calendar_operator_account WHERE id = 1").pluck().get() as string | undefined;
  const changed = userId === undefined ? undefined : getUserById(db, userId)?.updatedAt;
  return [chosen ?? "", changed ?? ""].sort()[1]!;
}

/**
 * Since when whoever holds these person slots has had the note as they have it now (FR-048): a press on Start counts only
 * if it is later. "" for their own, which they have had from the start, and undefined where they have nothing of it. Where
 * it is theirs in more than one way, the earliest counts. Whether they may read it now is `noteAccess`'s to say.
 */
export function heldSince(db: DatabaseType, slots: readonly string[], noteId: string): string | undefined {
  const note = noteOf(db, noteId);
  if (!note) return undefined;
  const account = slots.find((slot) => memberIdOf(slot) !== undefined);
  if (account !== undefined && note.owner === account) return FROM_THE_START;
  const times: string[] = [];
  if (note.owner === OPERATOR_ASSIGNEE && slots.includes(OPERATOR_ASSIGNEE)) {
    times.push(operatorSince(db, account && memberIdOf(account)));
  }
  const shared = db.prepare("SELECT min(since) FROM human_note_people WHERE note_id = ? AND person IN (SELECT value FROM json_each(?))")
    .pluck().get(noteId, JSON.stringify(slots)) as string | null;
  if (shared !== null) times.push(shared);
  return times.sort()[0];
}

/** What whoever holds these person slots can do with a note. */
function ofPerson(db: DatabaseType, slots: readonly string[], note: Note): NoteAccess {
  const roles = db.prepare("SELECT role FROM human_note_people WHERE note_id = ? AND person IN (SELECT value FROM json_each(?))")
    .pluck().all(note.id, JSON.stringify(slots)) as string[];
  return ofRoles(slots, note.owner, roles);
}

/** Whether a note's owner holds the owner role now, which only then lets the note be opened to agents or a department (FR-034). */
export function isInstanceOwner(db: DatabaseType, owner: string | null): owner is string {
  if (owner === null) return false;
  const userId = memberIdOf(owner);
  return userId === undefined ? owner === OPERATOR_ASSIGNEE : isActiveOwner(db, userId);
}

/** What a stop of a chat with no agent's name is kept under (FR-021). No agent can be called this. */
export const UNNAMED_AGENT = "@unnamed";

const samePerson = (db: DatabaseType, left: string, right: string): boolean => left === right || personalSlots(db, left).includes(right);

/* ── Which chat it is ───────────────────────────────────────────────────────── */

interface Link {
  id: string;
  source: string;
  sourceRef: string;
  sessionKey: string | null;
  employee: string | null;
  parentId: string | null;
  scopeDepartment: string | null;
  /** The calendar a scheduler run planned. */
  run: string | undefined;
  /** What the chat is a copy of. */
  copiedFrom: string | undefined;
  /** The chat that started it, where it is recorded under another: a caller may name its child's parent. */
  startedBy: string | undefined;
}

/** Where a person's words start a chat: the app, its terminal view, and the connectors that stand for a person. */
const PERSON_SOURCES: ReadonlySet<string> = new Set(["web", REMOTE_MCP_SESSION_SOURCE, "slack", "telegram", "discord", "whatsapp"]);
/** Cron jobs, the board walk (which runs as cron) and both kinds of hook. */
const UNATTENDED_SOURCES: ReadonlySet<string> = new Set(["cron", "hook"]);

/** Any other source is not listed, a custom app's and the gateway's own checks among them, and reaches nothing. */
function isListedKind(source: string, run: string | undefined): boolean {
  if (source === "calendar") return run !== undefined;
  return PERSON_SOURCES.has(source) || UNATTENDED_SOURCES.has(source);
}

/** A copy made before copies were recorded: it has the key a copy is given and keeps its source's ref. Nothing else does. */
const isUnrecordedCopy = (link: Link): boolean =>
  link.copiedFrom === undefined && /^web:\d+$/.test(link.sessionKey ?? "") && link.sessionKey !== link.sourceRef;

function linkOf(db: DatabaseType, sessionId: string): Link | undefined {
  const row = db.prepare(`SELECT source, source_ref AS sourceRef, session_key AS sessionKey, employee, parent_session_id AS parentId,
    scope_department AS scopeDepartment FROM sessions WHERE id = ?`)
    .get(sessionId) as Omit<Link, "id" | "run" | "copiedFrom" | "startedBy"> | undefined;
  if (!row) return undefined;
  const link: Link = {
    ...row, id: sessionId, run: runOwner(db, sessionId), copiedFrom: noteCopySource(db, sessionId), startedBy: noteStarterOf(db, sessionId),
  };
  // A copy is of its source's kind, which is judged on the source: a copy of a run's chat plans no calendar itself.
  const known = link.copiedFrom !== undefined || isListedKind(link.source, link.run);
  return known && sessionStanding(db, sessionId, link.employee).kind !== "stray" ? link : undefined;
}

/** A copy whose source cannot be found: removed since, or copied before copies were recorded. */
const hasLostSource = (db: DatabaseType, link: Link): boolean => isUnrecordedCopy(link)
  || (link.copiedFrom !== undefined && db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(link.copiedFrom) === undefined);

/** What a chat comes from: what it is a copy of, or the chat it is recorded under and the one that started it. */
const aboveOf = (link: Link): string[] =>
  link.copiedFrom !== undefined ? [link.copiedFrom] : [link.parentId, link.startedBy].filter((id): id is string => typeof id === "string");

/** `links` has whatever a chat comes from before the chat, so the chat asked about is last. */
interface Lineage { links: Link[]; sourceLost: boolean }

/**
 * The chat and everything it comes from, back to where each began. Undefined when any of those is gone, is of a kind not
 * listed or is a stray, or when they go round in a circle: then nothing can be said of this one. It stops at a copy whose
 * source cannot be found, which is then judged by its own record, for open notes alone.
 */
function lineageOf(db: DatabaseType, sessionId: string): Lineage | undefined {
  const links: Link[] = [];
  /** False while what the chat comes from is still being followed. */
  const followed = new Map<string, boolean>();
  let sourceLost = false;
  const follow = (id: string): boolean => {
    const before = followed.get(id);
    if (before !== undefined) return before;
    const link = linkOf(db, id);
    if (!link) return false;
    followed.set(id, false);
    if (hasLostSource(db, link)) {
      if (!isListedKind(link.source, link.run)) return false;
      sourceLost = true;
    } else if (!aboveOf(link).every(follow)) return false;
    followed.set(id, true);
    links.push(link);
    return true;
  };
  return follow(sessionId) ? { links, sourceLost } : undefined;
}

/* ── Who it acts for ────────────────────────────────────────────────────────── */

interface Acting { person: string; ownAgent?: boolean }

/** The person one chat acts for with full access by today's rules, judged by itself. */
function ownActing(db: DatabaseType, link: Link): Acting | undefined {
  const standing = sessionStanding(db, link.id, link.employee);
  // A person's own agent works for its person however its chat was started, as it reads a private board.
  if (standing.kind === "personal") return { person: standing.person, ownAgent: true };
  if (UNATTENDED_SOURCES.has(link.source)) return undefined;
  const requester = requesterOf(db, link.id);
  if (!requester || requester.scopeBoard !== null || requester.source === "calendar_run") return undefined;
  return { person: requester.person };
}

/**
 * Whom a chat acts for, given whom those it comes from act for. A copy can what its source can. A spawned or delegated chat
 * of a company agent can no more than its parent, or than the chat that started it: its own record must name the same
 * person as each. A person's own agent has its own row, and it is the writers behind it that keep it to its person.
 */
function actingAs(db: DatabaseType, link: Link, above: ReadonlyArray<Acting | undefined>): Acting | undefined {
  if (link.copiedFrom !== undefined) return above[0];
  const own = ownActing(db, link);
  if (!own || own.ownAgent) return own;
  return above.every((one) => one !== undefined && samePerson(db, one.person, own.person)) ? own : undefined;
}

/** From where each began down to the chat asked about, which is last. */
function actingThrough(db: DatabaseType, links: readonly Link[]): Acting | undefined {
  const acting = new Map<string, Acting | undefined>();
  for (const link of links) acting.set(link.id, actingAs(db, link, aboveOf(link).map((id) => acting.get(id))));
  return acting.get(links[links.length - 1]!.id);
}

/* ── A chat and a note ──────────────────────────────────────────────────────── */

interface Chat {
  /** Everybody behind it (chat-people.ts). */
  people: readonly string[];
  acting: Acting | undefined;
  /** The calendar of each scheduler run it comes from. */
  runs: string[];
  departments: string[];
  employees: string[];
}

function chatOf(db: DatabaseType, sessionId: string): Chat | undefined {
  const lineage = lineageOf(db, sessionId);
  if (!lineage) return undefined;
  const { links, sourceLost } = lineage;
  const runs = links.flatMap((link) => link.run ?? []);
  return {
    people: peopleBehindChat(db, sessionId),
    // A scheduler run, and whatever comes from one, reaches nothing through anybody, and nor does a copy of nobody knows what.
    acting: sourceLost || runs.length > 0 ? undefined : actingThrough(db, links),
    runs,
    departments: [...new Set(links.flatMap((link) => sessionScopeDepartment(link) ?? []))],
    employees: links.map((link) => link.employee || UNNAMED_AGENT),
  };
}

/** Undefined while nobody but this person is behind these people, or nobody at all. */
export function writersBlock(db: DatabaseType, people: readonly string[], person: string): ClosedBy | undefined {
  const others = people.filter((one) => !onlyPersonBehind(db, [one], person));
  if (others.length === 0) return undefined;
  return others.every((one) => one === BEHIND_UNRECORDED || one === BEHIND_UNKNOWN) ? "not_recorded" : "somebody_else";
}

interface Judged { access: NoteAccess; closedBy?: ClosedBy }

const CLOSED: Judged = { access: "none" };

/** "Through its person": what that person can, while nobody else is behind the chat. */
function throughPerson(db: DatabaseType, chat: Chat, note: Note): Judged {
  if (!chat.acting) return CLOSED;
  const can = ofPerson(db, personalSlots(db, chat.acting.person), note);
  if (can === "none") return CLOSED;
  const closedBy = writersBlock(db, chat.people, chat.acting.person);
  return closedBy ? { access: "none", closedBy } : { access: can };
}

/** "Open notes": open to the company's agents, while nobody but the note's owner is behind the chat. */
function asOpenNote(db: DatabaseType, chat: Chat, note: Note): Judged {
  if (note.deleted || !note.openToCompany || !isInstanceOwner(db, note.owner)) return CLOSED;
  const owner = note.owner;
  // A scheduler run reaches open notes on its own calendar's owner alone.
  if (!chat.runs.every((calendar) => samePerson(db, owner, calendar))) return CLOSED;
  const closedBy = writersBlock(db, chat.people, owner);
  return closedBy ? { access: "none", closedBy } : { access: "edit" };
}

/** A chat of a closed department needs the note opened to that department as well (FR-011), never instead. */
function openedToDepartments(db: DatabaseType, departments: readonly string[], note: Note): boolean {
  return departments.every((department) => isInstanceOwner(db, note.owner)
    && db.prepare("SELECT 1 FROM human_note_departments WHERE note_id = ? AND department = ?").get(note.id, department) !== undefined);
}

/** Somebody stopped this agent, or one it comes from, in this note (FR-021). */
const stoppedIn = (db: DatabaseType, chat: Chat, note: Note): boolean =>
  db.prepare("SELECT 1 FROM human_note_stops WHERE note_id = ? AND employee IN (SELECT value FROM json_each(?))")
    .get(note.id, JSON.stringify(chat.employees)) !== undefined;

/** A locked note (FR-009), or one somebody stopped the agent in, is read and not changed. */
const readOnly = (db: DatabaseType, chat: Chat, note: Note): boolean => note.locked || stoppedIn(db, chat, note);

/** An agent never has `owner`: what only a person may do is refused to it (FR-036). */
function ofChat(db: DatabaseType, chat: Chat, note: Note): Judged {
  if (!openedToDepartments(db, chat.departments, note)) return CLOSED;
  const through = throughPerson(db, chat, note);
  const open = asOpenNote(db, chat, note);
  if (through.access === "none" && open.access === "none") {
    const causes = [through.closedBy, open.closedBy];
    return { access: "none", closedBy: causes.includes("somebody_else") ? "somebody_else" : causes.find(Boolean) };
  }
  const edits = [through.access, open.access].some((access) => access === "edit" || access === "owner");
  return { access: edits && !readOnly(db, chat, note) ? "edit" : "read" };
}

/* ── The questions ──────────────────────────────────────────────────────────── */

/** A deleted note is its owner's alone. */
function ofPersonNow(db: DatabaseType, slots: readonly string[], note: Note): NoteAccess {
  const access = ofPerson(db, slots, note);
  return note.deleted && access !== "owner" ? "none" : access;
}

/**
 * What the reader may do with a note now. A deleted note is its owner's alone, to restore it, and a purged one is nobody's.
 */
export function noteAccess(db: DatabaseType, reader: Reader, noteId: string): NoteAccess {
  const note = noteOf(db, noteId);
  if (!note || note.purged) return "none";
  if (reader.kind === "person") return ofPersonNow(db, reader.slots, note);
  if (reader.kind !== "session" || note.deleted) return "none";
  const chat = chatOf(db, reader.sessionId);
  return chat ? ofChat(db, chat, note).access : "none";
}

export interface ChatAccess {
  access: NoteAccess;
  /** Why a note the chat may read is not to be changed, where that is a lock or a stop. */
  why?: "locked" | "stopped";
}

/**
 * `noteAccess` for a chat, as an agent's tools ask it, of as many notes as are asked about: what the chat is, is worked
 * out once. It does the same work for a note that is not there as for one closed to the chat, so that how long an answer
 * takes says no more than the answer does.
 */
export function chatAccessTo(db: DatabaseType, sessionId: string): (noteId: string) => ChatAccess {
  const chat = chatOf(db, sessionId);
  return (noteId) => {
    const held = noteOf(db, noteId);
    const note = held && !held.deleted ? held : { id: noteId, owner: null, openToCompany: false, locked: false, deleted: true, purged: true };
    if (!chat) return { access: "none" };
    const { access } = ofChat(db, chat, note);
    if (access !== "read") return { access };
    if (note.locked) return { access, why: "locked" };
    return stoppedIn(db, chat, note) ? { access, why: "stopped" } : { access };
  };
}

export const chatAccess = (db: DatabaseType, sessionId: string, noteId: string): ChatAccess => chatAccessTo(db, sessionId)(noteId);

/**
 * The person a chat may make a note for (agent-notes.md, "Making one"): the one it acts for with full access, with nobody
 * else behind it. A new note is open to no closed department, so a chat of one is given nobody.
 */
export function chatActsFor(db: DatabaseType, sessionId: string): string | undefined {
  const chat = chatOf(db, sessionId);
  if (!chat?.acting || chat.departments.length > 0) return undefined;
  return writersBlock(db, chat.people, chat.acting.person) ? undefined : chat.acting.person;
}

export interface Reached {
  id: string;
  access: Exclude<NoteAccess, "none">;
}

const reached = (id: string, access: NoteAccess): Reached[] => (access === "none" ? [] : [{ id, access }]);

/** Every note these person slots have anything of, from one query. */
function reachedByPerson(db: DatabaseType, slots: readonly string[]): Reached[] {
  const rows = db.prepare(`SELECT n.id, n.owner, n.deleted_at IS NOT NULL AS deleted,
      (SELECT group_concat(p.role) FROM human_note_people p
        WHERE p.note_id = n.id AND p.person IN (SELECT value FROM json_each(@slots))) AS roles
    FROM human_notes n
    WHERE n.purged_at IS NULL AND (n.owner IN (SELECT value FROM json_each(@slots))
      OR n.id IN (SELECT note_id FROM human_note_people WHERE person IN (SELECT value FROM json_each(@slots))))`)
    .all({ slots: JSON.stringify(slots) }) as { id: string; owner: string | null; deleted: number; roles: string | null }[];
  return rows.flatMap((row) => {
    const access = ofRoles(slots, row.owner, row.roles?.split(",") ?? []);
    return row.deleted && access !== "owner" ? [] : reached(row.id, access);
  });
}

/** Of the owners who have opened notes to the company, those whose open notes this chat may reach (`asOpenNote`). */
function openOwners(db: DatabaseType, chat: Chat): string[] {
  const owners = db.prepare(`SELECT DISTINCT owner FROM human_notes
      WHERE open_to_company = 1 AND deleted_at IS NULL AND purged_at IS NULL AND owner IS NOT NULL`).pluck().all() as string[];
  return owners.filter((owner) => asOpenNote(db, chat, { id: "", owner, openToCompany: true, locked: false, deleted: false, purged: false }).access !== "none");
}

/**
 * The notes a chat could reach anything of: its person's, and those open under an owner it could open them for, each of
 * them opened to every closed department the chat is of. Each is still judged. No other is looked at.
 */
function inQuestion(db: DatabaseType, chat: Chat): string[] {
  const theirs = chat.acting ? reachedByPerson(db, personalSlots(db, chat.acting.person)).map((one) => one.id) : [];
  // Each half is found by an index.
  return db.prepare(`SELECT id FROM human_notes n WHERE deleted_at IS NULL AND purged_at IS NULL
      AND id IN (SELECT value FROM json_each(@theirs) UNION SELECT id FROM human_notes
        WHERE open_to_company = 1 AND deleted_at IS NULL AND purged_at IS NULL AND owner IN (SELECT value FROM json_each(@owners)))
      AND NOT EXISTS (SELECT 1 FROM json_each(@departments) d
        WHERE NOT EXISTS (SELECT 1 FROM human_note_departments o WHERE o.note_id = n.id AND o.department = d.value))`)
    .pluck().all({ theirs: JSON.stringify(theirs), owners: JSON.stringify(openOwners(db, chat)), departments: JSON.stringify(chat.departments) }) as string[];
}

/**
 * Every note the reader can reach now, each with what `noteAccess` would answer, for a list: who is behind a chat is
 * worked out once.
 */
export function reachableNotes(db: DatabaseType, reader: Reader): Reached[] {
  if (reader.kind === "person") return reachedByPerson(db, reader.slots);
  if (reader.kind !== "session") return [];
  const chat = chatOf(db, reader.sessionId);
  if (!chat) return [];
  return inQuestion(db, chat).flatMap((id) => reached(id, ofChat(db, chat, noteOf(db, id)!).access));
}

/**
 * Whether the reader may be given what carries a note: a chat that read it (FR-032). A deleted or purged note still answers,
 * from the row and the people it leaves. Open notes no longer count once it is gone.
 */
export function markedNoteReader(db: DatabaseType, reader: Reader): (noteId: string) => boolean {
  let chat: { facts: Chat | undefined } | undefined;
  return (noteId) => {
    const note = noteOf(db, noteId);
    if (!note) return false;
    if (reader.kind === "person") return ofPerson(db, reader.slots, note) !== "none";
    if (reader.kind !== "session") return false;
    chat ??= { facts: chatOf(db, reader.sessionId) };
    return chat.facts !== undefined && ofChat(db, chat.facts, note).access !== "none";
  };
}

export const mayReadMarked = (db: DatabaseType, reader: Reader, noteId: string): boolean => markedNoteReader(db, reader)(noteId);

export type NoteSubject = { sessionId: string } | { todoId: string };

/** The note asked about, or with none an open note of the asker's own: what "my notes" answers to. */
function askedAbout(db: DatabaseType, slots: readonly string[], noteId: string | undefined): Note | undefined {
  if (noteId !== undefined) return noteOf(db, noteId);
  const owner = slots.includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : slots[0];
  return owner === undefined ? undefined : { id: "", owner, openToCompany: true, locked: false, deleted: false, purged: false };
}

/** Whether only a closed department's own agents work this Todo, and the note is not opened to it (FR-011). */
function shutByDepartment(db: DatabaseType, item: { id: string; rootId: string; department: string | null }, note: Note): boolean {
  const department = scopeDepartmentOfItem(item, (rootId) =>
    db.prepare("SELECT department FROM work_items WHERE id = ?").get(rootId) as { department: string | null } | undefined);
  return department !== null && departmentScope(department) === "dedicated" && !openedToDepartments(db, [department], note);
}

/**
 * A Todo is asked about for the company's agents, which reach only what is open, so its writers are what can be in the way.
 * Asked about one note its department shuts out, the writers are not why.
 */
function todoClosedBy(db: DatabaseType, todoId: string, note: Note): ClosedBy | undefined {
  if (!note.openToCompany || !isInstanceOwner(db, note.owner)) return undefined;
  const item = db.prepare("SELECT id, root_id AS rootId, department FROM work_items WHERE id = ?").get(todoId) as
    { id: string; rootId: string; department: string | null } | undefined;
  if (!item || (note.id !== "" && shutByDepartment(db, item, note))) return undefined;
  return writersBlock(db, peopleBehindTodo(db, todoId, null), note.owner);
}

/**
 * Why a chat or a Todo's agents cannot reach a note because of who wrote what (FR-035), for the owner's own page. It is the
 * same judgement, not a second one. Anybody but the note's owner is told nothing, and so is the owner when writers are not
 * why. A chat that another account has written in no longer acts for its person at all (calendar/privacy/requesters.ts), so
 * for a closed note only the chat of a person's own agent has a reason to give.
 */
export function whyClosed(db: DatabaseType, asker: Reader, subject: NoteSubject, noteId?: string): ClosedBy | undefined {
  if (asker.kind !== "person") return undefined;
  const note = askedAbout(db, asker.slots, noteId);
  if (!note || note.deleted || note.owner === null || !asker.slots.includes(note.owner)) return undefined;
  if ("todoId" in subject) return todoClosedBy(db, subject.todoId, note);
  const chat = chatOf(db, subject.sessionId);
  return chat && ofChat(db, chat, note).closedBy;
}

/* ── Who can open a note ────────────────────────────────────────────────────── */

/** One who can open a note: an account, or with none the operator at an app that is signed in to no account. */
interface Identity { userId: string | undefined; slots: string[] }

/** Everybody there is to ask about, each with the slots their own app would be given. */
function identities(db: DatabaseType): Identity[] {
  const users = db.prepare("SELECT id FROM users WHERE status = 'active' ORDER BY created_at, id").pluck().all() as string[];
  const accounts = users.map((userId) => ({ userId, slots: personSlots(db, userId) }));
  const stoodFor = operatorMode(db).closed || accounts.some((one) => one.slots.includes(OPERATOR_ASSIGNEE));
  return stoodFor ? accounts : [...accounts, { userId: undefined, slots: [OPERATOR_ASSIGNEE] }];
}

/** Everybody who could be at the app: each active account, and with none the operator signed in to no account. */
export const peopleThereAre = (db: DatabaseType): ReadonlyArray<{ userId: string | undefined; slots: string[] }> => identities(db)

/** Whether more than one account stands for the operator, so that what was done as the operator is no one of theirs. */
export const operatorShared = (db: DatabaseType): boolean =>
  identities(db).filter(({ userId, slots }) => userId !== undefined && slots.includes(OPERATOR_ASSIGNEE)).length > 1;

export interface AudienceName { name: string; you?: true }
export interface AudiencePerson extends AudienceName { role: "edit" | "read" }

/** Who can read and edit a note, as `GET /api/human-notes/:id` tells it (contracts/gateway.md, "Who can open a note"). */
export interface Audience {
  /** Null where the account it was no longer opens it. */
  owner: AudienceName | null;
  people: AudiencePerson[];
  /** Other instance owners who read the operator's note before the operator's account is confirmed. */
  operators?: string[];
  /** The owner accounts, named to a reader signed in to none until the operator's account is confirmed. */
  accounts?: string[];
  /** What a browser signed in to no account has of the note, where one gets in: told until that confirmation. */
  noAccount?: "edit" | "read";
  /** With `noAccount`: sign-in is off, so such a browser is anyone's at the computer the gateway runs on. */
  signInOff?: true;
  agents: "edit" | "read" | "theirs";
  departments?: { count: number; names?: string[] };
}

/** The closed departments whose agents have what the company's agents have of a note open to them (FR-011). */
function departmentsOpened(db: DatabaseType, note: Note): string[] {
  return (db.prepare("SELECT department FROM human_note_departments WHERE note_id = ? ORDER BY department").pluck().all(note.id) as string[])
    .filter((department) => departmentScope(department) !== "open" && openedToDepartments(db, [department], note));
}

/** Everybody `noteAccess` would let open the note now, each marked if it is who asked. */
function openersOf(db: DatabaseType, asker: readonly string[], note: Note) {
  const me = asker.find((slot) => slot.startsWith("user:"));
  const all = identities(db);
  // An app signed in to no account is the one owner's, where there is only one.
  const standIns = all.filter((one) => one.slots.includes(OPERATOR_ASSIGNEE));
  const isAsker = (slots: readonly string[]): boolean => me !== undefined
    ? slots.includes(me)
    : asker.includes(OPERATOR_ASSIGNEE) && standIns.length === 1 && slots.includes(OPERATOR_ASSIGNEE);
  return all.flatMap((one) => {
    const access = ofPersonNow(db, one.slots, note);
    return access === "none" ? [] : [{ userId: one.userId, access, you: isAsker(one.slots) }];
  });
}

type Openers = ReturnType<typeof openersOf>;
type NameOf = (userId: string | undefined) => string;

const asYou = (is: boolean) => (is ? { you: true as const } : {});

/**
 * Whose note it is, and who else has an owner's hand on it: only the operator's can have more than one, before the
 * operator's account is confirmed. Nobody is told twice: with several, each goes by their own account's name, and the one
 * under `owner` is the asker, or else the oldest account, so a reader signed in to no account is not told that any is them.
 */
function owning(asker: readonly string[], note: Note, openers: Openers, nameOf: NameOf): Pick<Audience, "owner" | "operators"> {
  const owners = openers.filter((one) => one.access === "owner");
  const first = owners.find((one) => one.you) ?? owners[0];
  if (!first) return { owner: null };
  if (owners.length > 1) {
    const others = owners.filter((one) => one !== first).map((one) => nameOf(one.userId));
    return { owner: { name: nameOf(first.userId), ...asYou(first.you) }, operators: others };
  }
  const operators = note.owner === OPERATOR_ASSIGNEE;
  const asOwner = first.you || (operators && asker.includes(OPERATOR_ASSIGNEE));
  // The one owner there is, is the operator the note is of.
  return { owner: { name: nameOf(operators ? undefined : memberIdOf(note.owner!)), ...asYou(asOwner) } };
}

const isInstanceOwnerAsking = (db: DatabaseType, asker: readonly string[]): boolean => asker.includes(OPERATOR_ASSIGNEE)
  || asker.some((slot) => { const id = memberIdOf(slot); return id !== undefined && isActiveOwner(db, id); });

/** What the agents have of it. A department is named only to an instance owner, who may see that it exists. */
function agentsOf(db: DatabaseType, asker: readonly string[], note: Note): Pick<Audience, "agents" | "departments"> {
  const open = note.openToCompany && isInstanceOwner(db, note.owner);
  if (!open) return { agents: "theirs" };
  const agents = note.locked ? "read" : "edit";
  const names = departmentsOpened(db, note);
  if (names.length === 0) return { agents };
  return { agents, departments: { count: names.length, ...(isInstanceOwnerAsking(db, asker) ? { names } : {}) } };
}

/**
 * Until the operator's account is confirmed, and once an owner account exists, a browser signed in to no account opens what
 * the operator may (`appSlots`) and is none of `identities`. Both kinds of reader are told of the other here.
 */
const beside = (db: DatabaseType): boolean => !operatorMode(db).closed
  && identities(db).some(({ userId, slots }) => userId !== undefined && slots.includes(OPERATOR_ASSIGNEE));

const peopleOpening = (openers: Openers, nameOf: NameOf): AudiencePerson[] =>
  openers.flatMap((one) => one.access === "owner" ? [] : [{ name: nameOf(one.userId), role: one.access, ...asYou(one.you) }]);

/** What a browser signed in to no account has of the note, if anything. */
function unsignedAccess(db: DatabaseType, note: Note): "edit" | "read" | undefined {
  const access = ofPersonNow(db, [OPERATOR_ASSIGNEE], note);
  if (access === "none") return undefined;
  return access === "owner" ? "edit" : access;
}

/** Who gets into the app signed in to no account: a browser paired without one, or with sign-in off anyone at this computer. */
export type Unsigned = "paired" | "anyone" | undefined;

function noAccountTold(db: DatabaseType, note: Note, unsigned: Unsigned): Pick<Audience, "noAccount" | "signInOff"> {
  const access = unsigned && unsignedAccess(db, note);
  return access ? { noAccount: access, ...(unsigned === "anyone" ? { signInOff: true as const } : {}) } : {};
}

/** To a reader signed in to no account, who is never said to be an account: the owner accounts are named as accounts. */
function toUnsigned(db: DatabaseType, note: Note, openers: Openers, nameOf: NameOf): Pick<Audience, "owner" | "accounts" | "people"> {
  const others = openers.map((one) => ({ ...one, you: false }));
  const reader = { name: nameOf(undefined), you: true as const };
  if (note.owner === OPERATOR_ASSIGNEE) {
    const accounts = others.filter((one) => one.access === "owner").map((one) => nameOf(one.userId));
    return { owner: reader, accounts, people: peopleOpening(others, nameOf) };
  }
  const access = unsignedAccess(db, note);
  return { ...owning([], note, others, nameOf), people: [...peopleOpening(others, nameOf), ...(access ? [{ ...reader, role: access }] : [])] };
}

/** Whose note it is and which people can open it, as the reader is to be told. */
function who(db: DatabaseType, asker: readonly string[], note: Note, nameOf: NameOf, askUnsigned: () => Unsigned) {
  const openers = openersOf(db, asker, note);
  const told = { ...owning(asker, note, openers, nameOf), people: peopleOpening(openers, nameOf) };
  if (!beside(db)) return told;
  const unsigned = askUnsigned();
  if (!asker.some((slot) => memberIdOf(slot) !== undefined)) {
    // With sign-in off the reader is one of anyone at this computer, and is told so.
    return { ...toUnsigned(db, note, openers, nameOf), ...(unsigned === "anyone" ? noAccountTold(db, note, unsigned) : {}) };
  }
  const ownersHand = asker.includes(OPERATOR_ASSIGNEE) || asker.includes(note.owner!);
  return { ...told, ...(ownersHand ? noAccountTold(db, note, unsigned) : {}) };
}

/**
 * Who can open a note and what its agents may do (FR-035). It asks the rules `noteAccess` is made of, about everybody, and
 * has none of its own. `asker` is somebody who may read the note: they are told who else may, and of no other person,
 * department or note. `unsigned` says who can get into the app signed in to no account, and is asked only where it is told.
 */
export function audienceOf(db: DatabaseType, asker: readonly string[], noteId: string, operatorName: string, unsigned: () => Unsigned): Audience | undefined {
  const note = noteOf(db, noteId);
  if (!note || note.deleted || note.purged) return undefined;
  const nameOf: NameOf = (userId) => (userId === undefined ? undefined : getUserById(db, userId)?.displayName) ?? operatorName;
  return { ...who(db, asker, note, nameOf, unsigned), ...agentsOf(db, asker, note) };
}

/* ── What only a person may do ──────────────────────────────────────────────── */

export type PersonAction = "share" | "lock" | "unlock" | "delete" | "restore" | "open" | "close";

export interface ActionRequest {
  req: Pick<IncomingMessage, "headers" | "socket">;
  home: string;
  gatewayAuthToken: string | undefined;
  /** `shouldRequireGatewayAuth` of the config as it is now. */
  signInRequired: boolean;
  /** `isSameOriginBrowserRequest` of this request. It counts only with sign-in off. */
  sameOriginBrowser: boolean;
  accounts: Pick<AccountsRuntime, "resolvePrincipal"> | undefined;
  /**
   * A socket's upgrade, whose origin has been checked as every socket's is (`rejectCrossOriginUpgrade`), which knows what a
   * proxy passes on. A browser may send no fetch metadata there.
   */
  upgrade?: boolean;
}

/** What an agent's tools, or the gateway replaying for somebody, put on a request. The app sends none of them. */
const AGENT_HEADERS: readonly string[] = [CALLER_SESSION_HEADER, CALLER_SESSION_CAPABILITY_HEADER, TOOL_CALL_HEADER, ACT_AS_HEADER, wireHeader("session-id")]
  .flatMap((header) => wireHeaderAliases(header.slice(wireHeader("").length)));

/**
 * Whether a browser says a page of another origin made the request. A cookie rides along from any page of the same site,
 * another port of this host included. The browser's own word is taken first, which a page cannot write. A browser sends none
 * over plain HTTP to another machine, and there the origin has to be the address the request was made to.
 */
function isFromAnotherPage({ req, upgrade }: ActionRequest): boolean {
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined) return site !== "same-origin";
  if (upgrade) return false;
  const origin = req.headers.origin;
  return origin !== undefined && origin !== requestOrigin(req);
}

/** Whether a request says it comes from a chat, or is made with the gateway's own token. */
const isFromAgent = ({ req, gatewayAuthToken }: ActionRequest): boolean =>
  AGENT_HEADERS.some((name) => req.headers[name] !== undefined) || hasGatewayBearerAuth(req.headers, gatewayAuthToken);

/**
 * The person slots of whoever is at the app this request comes from, and none for anything else.
 *
 * How the app is told from an agent: the app is a browser with a session cookie, and sends no other credential. An agent
 * calls with its session's headers or with the gateway's token as a bearer, so either one is refused, whatever cookie comes
 * with it, and so is a request the browser says another origin's page made. A browser that is only paired names no account: it is taken for the operator's app until the operator's account
 * is confirmed, and for nobody's after. With sign-in off there is no cookie, and until that confirmation a same-origin
 * browser request on this machine is taken for the operator's app.
 *
 * It does not stop somebody with a shell on the machine, who can read the device store and forge either (spec, Assumptions).
 */
function appSlots(db: DatabaseType, from: ActionRequest): string[] {
  if (isFromAgent(from) || isFromAnotherPage(from)) return [];
  const device = verifiedAuthDeviceId(from.req.headers, from.home);
  const account = authSessionUserId(from.home, device);
  if (account) return personSlots(db, account);
  const operatorBrowser = from.signInRequired ? device !== undefined : from.sameOriginBrowser;
  if (operatorBrowser && !operatorMode(db).closed) return [OPERATOR_ASSIGNEE];
  return from.signInRequired ? memberSlots(db, from) : [];
}

function memberSlots(db: DatabaseType, from: ActionRequest): string[] {
  const principal = from.accounts?.resolvePrincipal(from.req);
  return principal?.kind === "member" ? personSlots(db, principal.userId) : [];
}

/**
 * Whoever is at the app behind a request, as a reader of notes, for a route that only a person may use: nobody for a chat,
 * an app's server, the remote connector and whatever else is not a person's own browser (`appSlots`).
 */
export function appReader(db: DatabaseType, from: ActionRequest): Reader {
  const slots = appSlots(db, from);
  return slots.length > 0 ? { kind: "person", slots } : { kind: "nobody" };
}

/**
 * The one question for FR-036: sharing, locking, unlocking, deleting, restoring a deleted note, and opening or closing it to
 * agents or a department. Only the owner, at their own app. Opening is for an instance owner's note alone (FR-034).
 */
export function mayActOnNote(db: DatabaseType, from: ActionRequest, noteId: string, action: PersonAction): boolean {
  const note = noteOf(db, noteId);
  if (!note || note.purged || note.owner === null || !appSlots(db, from).includes(note.owner)) return false;
  return action !== "open" || isInstanceOwner(db, note.owner);
}
