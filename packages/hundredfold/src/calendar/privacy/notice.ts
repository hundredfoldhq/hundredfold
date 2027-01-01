import type { Database as DatabaseType } from "better-sqlite3";
import { wireHeader } from "../../shared/wire-names.js";
import { notesCarried, privateBoardsCarried, type CarriedContent } from "./detect.js";
import { getUserById } from "../../accounts/users.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { operatorMode } from "../operator-mode.js";
import { boardsOfSession, markedBoards, markedNotes, ownPersonalBoardOf, recordMarks } from "./marks.js";
import { employeeStanding, memberEmployeePerson } from "./personal-employees.js";
import { personSlots, Visibility, type Reader } from "./readable.js";
import { runOwner } from "./run-sessions.js";

/**
 * The private-board notice (FR-077): what a session is told whenever the gateway hands it private-board content, in its
 * instructions or in a tool result, and the one for a person's note beside it. What counts as private is the detector's
 * to say (detect.ts).
 */

export const PRIVATE_NOTICE_KEY = "privateNotice";
/** Where an answer that is a list carries the notice, URI-encoded. */
export const PRIVATE_NOTICE_HEADER = wireHeader("private-notice");

/** On a reply whose route wrote the notice: the boards it names. A symbol, so it is never sent. */
export const ROUTE_BOARDS: unique symbol = Symbol("route-notice-boards");
/** Beside them, the sessions it was written for, whose notes the notice written again has to say as well. */
export const ROUTE_SESSIONS: unique symbol = Symbol("route-notice-sessions");

/** What `routeNotice` adds to a reply. The boards are left out of the type: a reply's own type has no use for them. */
export interface RouteNotice { [PRIVATE_NOTICE_KEY]?: string }

/**
 * A notice a route writes into its own reply, for content no id in the body names. The gateway's notice on a tool's answer
 * (gateway/private-notice.ts) writes it again with these boards among the rest, since a reply has room for one.
 */
export function routeNotice(db: DatabaseType, content: CarriedContent, viewer?: string): RouteNotice {
  const notice = privateNotice(db, content, viewer);
  return notice
    ? Object.assign({ [PRIVATE_NOTICE_KEY]: notice }, { [ROUTE_BOARDS]: privateBoardsCarried(db, content), [ROUTE_SESSIONS]: [...(content.sessions ?? [])] })
    : {};
}

/** What a reply that gives out something of a person's note carries, as a route's own notice does. */
export const noteNotice = (): RouteNotice => ({ [PRIVATE_NOTICE_KEY]: NOTE_NOTICE });

/** What a person's own employee is told of its person's board, which is not what anyone else is told of a private one (rule 8). */
const OWN_BOARD_NOTICE = (board: string): string =>
  `PRIVATE BOARD "${board}": this is the personal board of the person you work for, and you are their own agent. `
  + "You may pass on what you read of it, in your own words, to a colleague who needs it, and only what they need to do their part. "
  + "Do not write it into shared notes, skills, labels or any other place everyone reads, and never pass on what you read from a private board shared with others.";

/** What a board member's own employee is told of its member's board: it may speak of it to its member and their own employees, and to nobody else (call C94). */
const MEMBER_BOARD_NOTICE = (board: string): string =>
  `PRIVATE BOARD "${board}": this is the personal board of the person you work for, and you are their own agent. `
  + "What you read of it is theirs, and you may speak of it to them and to their other own agents only. "
  + "Do not write it onto a board or Todo that others read, into shared notes, skills, labels or any other place everyone reads, and never pass on what you read from a private board shared with others.";

/** Never the note's title, nor anything else of it: the notice goes wherever the chat's words do. */
const NOTE_NOTICE =
  "PRIVATE NOTE: this carries content from a person's private note, which only the people it is shared with may read. "
  + "Do not write it into shared notes or memory, onto boards, or into messages to anyone it is not shared with.";

/**
 * The boards a viewer may be told of (FR-073). A reply repeats what its caller wrote, the id of a Todo on any board among
 * it, so a session is told only of a board it is on, or one it already holds something of (its marks and its Todo's
 * board, a Dispatcher's among them). A connector's lapsed marks count: it no longer hands them on, but still holds what it
 * read. A scheduler run is handed only what its calendar's owner reads, so it is told of no board that owner is off. With
 * no viewer nothing is left out, so a caller that passes none must have checked who reads what it names.
 */
function toldBoards(db: DatabaseType, boards: string[], viewer: string | undefined): string[] {
  if (viewer === undefined || boards.length === 0) return boards;
  const { visibility, run } = asTold(db, viewer);
  const held = new Set(run ? [] : [...boardsOfSession(db, viewer), ...markedBoards(db, [viewer])]);
  return boards.filter((board) => held.has(board) || visibility.canReadBoard(board));
}

/** The notes a viewer may be told are carried (specs/025-notes-canvas, FR-032), by the same rule as the boards. */
function toldNotes(db: DatabaseType, notes: string[], viewer: string | undefined): string[] {
  if (viewer === undefined || notes.length === 0) return notes;
  const { visibility, run } = asTold(db, viewer);
  const held = new Set(run ? [] : markedNotes(db, [viewer]));
  return notes.filter((note) => held.has(note) || visibility.canReadNote(note));
}

/** Who is told when a session is: the session itself, or for a scheduler run its calendar's owner. */
function asTold(db: DatabaseType, viewer: string): { visibility: Visibility; run: boolean } {
  const owner = runOwner(db, viewer);
  // A plain `Visibility` serves a member too: member-visibility.ts answers the same about boards, and its subclass cannot
  // be loaded from here, since the modules `Visibility` loads import this one back.
  const reader: Reader = owner === undefined ? { kind: "session", sessionId: viewer, employee: employeeOf(db, viewer) }
    : { kind: "person", slots: personSlots(db, memberIdOf(owner)) };
  return { visibility: new Visibility(db, reader), run: owner !== undefined };
}

function employeeOf(db: DatabaseType, sessionId: string): string | null {
  return (db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined) ?? null;
}

/**
 * The notice for this content, or undefined when there is nothing private to tell of. `viewer` is the session that is told:
 * it is told only of the boards and notes it may be told of (`toldBoards`, `toldNotes`), a person's own employee is told of its own board that
 * it is its person's to speak of (call C84), and of any other private board as everyone is.
 */
export function privateNotice(db: DatabaseType, content: CarriedContent, viewer?: string): string | undefined {
  const notices = [boardNotice(db, content, viewer), toldNotes(db, notesCarried(db, content), viewer).length > 0 ? NOTE_NOTICE : undefined];
  return notices.filter((text): text is string => text !== undefined).join(" ") || undefined;
}

function boardNotice(db: DatabaseType, content: CarriedContent, viewer: string | undefined): string | undefined {
  const boards = toldBoards(db, privateBoardsCarried(db, content), viewer);
  if (boards.length === 0) return undefined;
  const own = viewer ? ownPersonalBoardOf(db, viewer) : undefined;
  const others = boards.filter((board) => board !== own);
  const memberNotice = own !== undefined && viewer !== undefined && memberOwnBoard(db, viewer);
  const ownNotice = own !== undefined && others.length < boards.length ? (memberNotice ? MEMBER_BOARD_NOTICE(own) : OWN_BOARD_NOTICE(own)) : undefined;
  const named = others.map((board) => `"${board}"`).join(", ");
  const standard = others.length === 0 ? undefined
    : `PRIVATE BOARD ${named}: this carries content from a private board, which only its members may read. `
      + "Do not write it into shared notes or memory, onto other boards, or into messages to anyone who is not a member.";
  return [standard, ownNotice].filter((text): text is string => text !== undefined).join(" ");
}

/** Whether this session is a board member's own employee's: the one told it may speak of its board to nobody outside (call C94). */
function memberOwnBoard(db: DatabaseType, sessionId: string): boolean {
  return memberEmployeePerson(db, employeeOf(db, sessionId)) !== undefined;
}

/** What a board member's own employee is told when it starts: whose it is, what it has, and that it reaches its member and their own employees alone. */
function memberEmployeeBrief(name: string): string {
  return `## Whose agent you are
You are ${name}'s own agent, and you work for them alone. You read their boards and calendar as they do, and you act for them: what you write is recorded as yours, for them. You have a short list of tools and no others: you cannot run commands, read or write files, or reach any other system.
You work with ${name} and their other own agents only. You cannot message, hand work to, assign, start, tag or answer anybody else's agent, a company agent included, and none of them can write to you. When a Todo is on a board that others read, write there as ${name} could by hand: plain words, no assignee, nothing started, nobody mentioned. Anything you read from a private board that is shared with others stays there.`;
}

/** What a person's own employee is told when it starts: whose it is, to pass on only what the other needs, and never from a private board shared with others. */
export function personalEmployeeBrief(db: DatabaseType, employee: string): string | undefined {
  const standing = employeeStanding(db, employee);
  if (standing.kind !== "personal") return undefined;
  const mode = operatorMode(db);
  const userId = standing.person === OPERATOR_ASSIGNEE ? (mode.closed ? mode.account : null) : memberIdOf(standing.person);
  const name = (userId ? getUserById(db, userId)?.displayName : undefined) ?? "the operator";
  if (!standing.activeOwner && standing.activeMember) return memberEmployeeBrief(name);
  return `## Whose agent you are
You are ${name}'s own agent, and you work for them alone. You read their personal board and calendar as they do. What you read of those is theirs to speak of, and you may pass it on in your own words to a colleague you hand work to or a person who needs it, as they could: say only what the other needs to do their part, nothing more. Never pass on anything you read from a private board that is shared with others, and never write what you read into shared notes, skills, labels or any other place everyone reads. A colleague you hand work to does not get access to your person's things by being told of them.`;
}

/** The notice as the opening paragraph of instructions, or nothing. */
export function privateNoticePrefix(db: DatabaseType, content: CarriedContent, viewer?: string): string {
  const notice = privateNotice(db, content, viewer);
  return notice ? `${notice}\n\n` : "";
}

/**
 * What starts a session whose instructions name these Todos: the notice first (FR-077), and the boards' marks on the
 * session as its row is written (FR-078), so what it then writes and who may read it are held to them from its first turn.
 */
export function carrying(db: DatabaseType, todos: readonly string[], prompt: string): { prompt: string; onCreated(sessionId: string): void } {
  const content = { todos: [...todos] };
  return {
    prompt: privateNoticePrefix(db, content) + prompt,
    onCreated: (sessionId) => recordMarks(db, sessionId, privateBoardsCarried(db, content)),
  };
}
