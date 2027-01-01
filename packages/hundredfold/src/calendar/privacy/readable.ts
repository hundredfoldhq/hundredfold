import type { Database as DatabaseType } from "better-sqlite3";
import { getGrant } from "../../accounts/board-members.js";
import { getUserById } from "../../accounts/users.js";
import type { CallerIdentity } from "../../gateway/session-comm-guards.js";
import { TODO_DISPATCHER_NAME } from "../../gateway/system-employees.js";
import { getSession } from "../../sessions/registry.js";
import { boardOfTodo } from "../../work-items/board-of.js";
import { employeeDepartment } from "../../work-items/department-scope.js";
import { isTodoId } from "../../work-items/id.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { getWorkItem, type ListWorkItemsFilter, type WorkItem } from "../../work-items/store.js";
import { accountStandsForOperator, operatorMode, ownerRoleStandsForOperator } from "../operator-mode.js";
import { notesCarried, privateBoardsCarried, type CarriedContent } from "./detect.js";
import { everyMarkedNote, privacyRows, type PrivacyRows } from "./marks.js";
import { markedNoteReader } from "../../notes/human/access.js";
import { employeeStanding, NOBODY, personalSlots, sessionStanding, type EmployeeStanding, type Starter } from "./personal-employees.js";
import { asPerson, slotsOfPerson, type PersonInput } from "./request-person.js";
import { requesterOf } from "./requesters.js";
import { startedForTodo } from "./started-for.js";

/**
 * Who may read a private board (FR-073, research R12 and R15). A board that is not private is read by whoever could
 * read it before; everything here only ever narrows that, and does nothing while nothing is private: no board, and no
 * chat marked by a person's note (specs/025-notes-canvas, P8).
 */

export type Reader =
  /**
   * A person in the app, under every person slot they hold. `owner` is the instance owner role, which is about the
   * company (stopping a run, writing on a board they read) and not about what is personal: a second owner holds it
   * without holding `@operator`. `namedSession` is the session the gateway's token came with: it reads nothing for the
   * person, and is marked with what they are given (`markedReader`).
   */
  | { kind: "person"; slots: readonly string[]; owner?: boolean; namedSession?: string }
  /** An identified session: it reads through its employee and through the person it acts for. */
  | { kind: "session"; sessionId: string; employee: string | null }
  /** A caller that could not be identified, or a reader with no membership of its own (a custom app). */
  | { kind: "nobody" };

/** The session that takes the marks of what this reader is given and hands on: itself, or the one the gateway's token came with. */
export function markedReader(reader: Reader): string | undefined {
  if (reader.kind === "session") return reader.sessionId;
  return reader.kind === "person" ? reader.namedSession : undefined;
}

/** A reader as who is behind a start, for a person's own employee (call C83): a person under their slots, a session by its employee. */
export function starterOfReader(reader: Reader): Starter {
  if (reader.kind === "person") return { kind: "person", slots: reader.slots };
  return reader.kind === "session" ? { kind: "session", employee: reader.employee, sessionId: reader.sessionId } : NOBODY;
}

export interface PrivateBoard {
  department: string;
  personalOwner: string | null;
  changedBy: string;
}

const boardsBySlug = (rows: PrivacyRows["boards"]): Map<string, PrivateBoard> =>
  new Map(rows.map((row) => [row.department, { department: row.department, personalOwner: row.personal_owner, changedBy: row.changed_by }]));

export function privateBoards(db: DatabaseType): Map<string, PrivateBoard> {
  return boardsBySlug(db.prepare("SELECT department, personal_owner, changed_by FROM board_privacy WHERE private = 1").all() as PrivacyRows["boards"]);
}

/** The private boards, and whether any chat is marked by a note, read together (marks.ts). */
export function privacyNow(db: DatabaseType): { boards: Map<string, PrivateBoard>; noteMarked: boolean } {
  const { boards, noteMarked } = privacyRows(db);
  return { boards: boardsBySlug(boards), noteMarked };
}

/** The private board a Todo is on; undefined when its board is not private. */
export function privateBoardOfTodo(db: DatabaseType, item: Pick<WorkItem, "id" | "rootId" | "department">): PrivateBoard | undefined {
  const boards = privateBoards(db);
  const board = boards.size > 0 ? boardOfTodo(item) : null;
  return board ? boards.get(board) : undefined;
}

const isInstanceOwner = (db: DatabaseType, userId: string): boolean => getUserById(db, userId)?.instanceRole === "owner";

/**
 * Whether this person slot, or none for the gateway's own work, holds the owner role. What the company is run with (writing
 * on every board they read, making a department private, stopping a run) is asked here and never as "holds the `@operator`
 * slot", or a second owner account would lose it once the operator's is confirmed.
 */
export function holdsOwnerRole(db: DatabaseType, slot: string | null | undefined): boolean {
  const id = memberIdOf(slot);
  return id === undefined || isInstanceOwner(db, id);
}

/** Whether a reader holds the owner role: a person in the app who is an owner, or the operator's own slot. */
export const readerIsOwner = (reader: Reader): boolean =>
  reader.kind === "person" && (reader.owner === true || reader.slots.includes(OPERATOR_ASSIGNEE));

/**
 * The board member a slot is for what is **whose**: whose calendar, whose board. Undefined for whoever stands for the
 * operator, which is every owner until the operator's account is confirmed and that account alone after. A slot whose
 * account is gone is still a member.
 */
export function boardMemberIdOf(db: DatabaseType, slot: string | null | undefined): string | undefined {
  const id = memberIdOf(slot);
  return id !== undefined && !ownerRoleStandsForOperator(db, id) ? id : undefined;
}

/**
 * The board member a slot is for **who acted**: undefined for any owner, who acts with the company's powers whoever the
 * operator is, so a second owner's work on a company board still sets off its hooks.
 */
export function actingMemberIdOf(db: DatabaseType, slot: string | null | undefined): string | undefined {
  const id = memberIdOf(slot);
  return id !== undefined && !isInstanceOwner(db, id) ? id : undefined;
}

/**
 * The person slots someone holds: the operator's alone without an account (the gateway's own work); a user's own, and
 * for the account that stands for the operator the operator's too. That is every active owner account until the
 * operator's is confirmed, and that one alone after. A disabled account holds none, whatever still runs for it.
 */
export function personSlots(db: DatabaseType, userId: string | undefined): string[] {
  if (!userId) return [OPERATOR_ASSIGNEE];
  if (getUserById(db, userId)?.status !== "active") return [];
  return accountStandsForOperator(db, userId) ? [`user:${userId}`, OPERATOR_ASSIGNEE] : [`user:${userId}`];
}

/**
 * The operator has no account, so no grant can name them. A private board that is not a personal one is theirs when
 * the operator (or an instance owner) made it private, or when no other user owns it.
 */
export function operatorIsMember(db: DatabaseType, board: PrivateBoard): boolean {
  const changedBy = memberIdOf(board.changedBy);
  if (changedBy === undefined) return true;
  if (isInstanceOwner(db, changedBy)) {
    // Once the operator is confirmed, a board another owner made private is theirs, and the operator is off it.
    const mode = operatorMode(db);
    return !mode.closed || mode.account === changedBy;
  }
  return db.prepare(
    `SELECT 1 FROM board_members m JOIN users u ON u.id = m.user_id
      WHERE m.department = ? AND m.role = 'owner' AND u.instance_role <> 'owner'`,
  ).get(board.department) === undefined;
}

/** Whether one person slot is a member of a private board. A personal board has its owner and nobody else. */
export function slotIsMember(db: DatabaseType, slot: string, board: PrivateBoard): boolean {
  if (board.personalOwner !== null) return slot === board.personalOwner;
  if (slot === OPERATOR_ASSIGNEE) return operatorIsMember(db, board);
  const userId = memberIdOf(slot);
  return userId !== undefined && getUserById(db, userId)?.status === "active" && getGrant(db, userId, board.department) !== undefined;
}

/** Whether a personal employee's person is on this private board: it is on exactly the boards its person is on. */
function personalEmployeeIsMember(db: DatabaseType, standing: Extract<EmployeeStanding, { kind: "personal" }>, board: PrivateBoard): boolean {
  return personalSlots(db, standing.person).some((slot) => slotIsMember(db, slot, board));
}

/**
 * Whether an employee is on a private board. A department's employees are on its board, except on a personal one: there
 * only that person's own employees are (call C81), and exactly where the person is. An employee whose file names a personal
 * department with no row to say so is on nothing. Employees granted a board before that stay on it.
 */
export function employeeIsMember(db: DatabaseType, employee: string, board: PrivateBoard): boolean {
  const standing = employeeStanding(db, employee);
  if (standing.kind === "personal") return personalEmployeeIsMember(db, standing, board);
  if (standing.kind === "ordinary" && board.personalOwner === null && employeeDepartment(employee) === board.department) return true;
  return isGranted(db, employee, board);
}

/** Whether the board lent this employee: a grant given before the board was a person's own, which stays. */
function isGranted(db: DatabaseType, employee: string, board: PrivateBoard): boolean {
  return db.prepare("SELECT 1 FROM board_employee_grants WHERE department = ? AND employee = ?")
    .get(board.department, employee) !== undefined;
}

function sessionIsMember(db: DatabaseType, reader: Extract<Reader, { kind: "session" }>, board: PrivateBoard): boolean {
  const standing = sessionStanding(db, reader.sessionId, reader.employee);
  // A personal employee reads as its person and no one else, whoever started the session: the requester is never asked (C82).
  if (standing.kind === "personal") return personalEmployeeIsMember(db, standing, board);
  // A stray (a file in a personal department that no row backs, or a chat of an employee that is not its person's any more)
  // reads only what was lent to the employee, through the person who started it no more than as anybody else.
  if (standing.kind === "stray") return !!reader.employee && isGranted(db, reader.employee, board);
  if (reader.employee && employeeIsMember(db, reader.employee, board)) return true;
  const requester = requesterOf(db, reader.sessionId);
  if (!requester || (requester.scopeBoard !== null && requester.scopeBoard !== board.department)) return false;
  return personSlots(db, memberIdOf(requester.person)).some((slot) => slotIsMember(db, slot, board));
}

/** Whether the reader is a member of a private board. */
export function isMember(db: DatabaseType, reader: Reader, board: PrivateBoard): boolean {
  if (reader.kind === "person") return reader.slots.some((slot) => slotIsMember(db, slot, board));
  return reader.kind === "session" && sessionIsMember(db, reader, board);
}

/**
 * The reader behind a resolved HTTP caller. A tool call that lost its identity, or a caller with no credential, is
 * nobody: it is on no private board.
 */
export function readerFor(db: DatabaseType, identity: CallerIdentity, person: () => PersonInput): Reader {
  if (identity.kind === "operator") {
    const { namedSession } = identity;
    return { kind: "person", slots: slotsOfPerson(db, asPerson(person())), owner: true, ...(namedSession ? { namedSession } : {}) };
  }
  if (identity.kind !== "session") return { kind: "nobody" };
  return { kind: "session", sessionId: identity.callerId, employee: getSession(identity.callerId)?.employee ?? null };
}

/**
 * Who may read what a calendar's external events are called: its owner, a session acting for them with their full
 * access, and an employee granted on their personal board (data-model.md, "Who is a member").
 */
export function readsExternalEvents(db: DatabaseType, reader: Reader, owner: string): boolean {
  if (reader.kind === "person") return reader.slots.includes(owner);
  if (reader.kind !== "session") return false;
  const standing = sessionStanding(db, reader.sessionId, reader.employee);
  if (standing.kind === "personal") return personalSlots(db, standing.person).includes(owner);
  const requester = standing.kind === "stray" ? undefined : requesterOf(db, reader.sessionId);
  if (requester && requester.scopeBoard === null && personSlots(db, memberIdOf(requester.person)).includes(owner)) return true;
  if (!reader.employee) return false;
  return db.prepare(
    `SELECT 1 FROM board_employee_grants g JOIN board_privacy p ON p.department = g.department
      WHERE p.personal_owner = ? AND g.employee = ?`,
  ).get(owner, reader.employee) !== undefined;
}

/** What one reader may see, read once per request. */
export class Visibility {
  private readonly boards: Map<string, PrivateBoard>;
  private readonly answers = new Map<string, boolean>();
  private readonly noteAnswers = new Map<string, boolean>();
  private noteReader: ((noteId: string) => boolean) | undefined;
  /** Whether some chat is marked by a note, read with the boards. */
  readonly noteMarked: boolean;

  private resolved: Reader | undefined;

  /**
   * `who` is asked only when something is private, so identifying the caller costs nothing while nothing is. `holds` is
   * given for a board member, who reads more than the boards they hold.
   */
  constructor(private readonly db: DatabaseType, private readonly who: Reader | (() => Reader), private readonly holds?: (department: string) => boolean) {
    ({ boards: this.boards, noteMarked: this.noteMarked } = privacyNow(db));
  }

  get reader(): Reader {
    return (this.resolved ??= typeof this.who === "function" ? this.who() : this.who);
  }

  /**
   * Whether any board is private. What hides a Todo, a board or a project asks this: while it is false every one of those
   * checks passes, and lists are queried exactly as before. A note marks no Todo, so it is not their question.
   */
  get active(): boolean {
    return this.boards.size > 0;
  }

  /**
   * Whether anything is marked: a private board, or a chat by a note. What hides a chat, or words a chat wrote, asks this
   * and not `active`, or it does nothing for a note on an instance with no private board.
   */
  get anyMarked(): boolean {
    return this.noteMarked || this.active;
  }

  canReadNote(noteId: string): boolean {
    let answer = this.noteAnswers.get(noteId);
    if (answer === undefined) {
      answer = (this.noteReader ??= markedNoteReader(this.db, this.reader))(noteId);
      this.noteAnswers.set(noteId, answer);
    }
    return answer;
  }

  /**
   * The marked notes whose chats a list or search leaves out: those the reader may not read, and for an agent session also
   * those no chat it names carries, so that a routine list cannot mark it.
   */
  hiddenNotes(named: ReadonlySet<string> = new Set()): string[] {
    if (!this.noteMarked) return [];
    const byDefault = this.reader.kind === "session";
    return everyMarkedNote(this.db).filter((note) => !this.canReadNote(note) || (byDefault && !named.has(note))).sort();
  }

  canReadBoard(department: string | null | undefined): boolean {
    const board = department ? this.boards.get(department) : undefined;
    if (!board) return true;
    let answer = this.answers.get(board.department);
    if (answer === undefined) {
      answer = isMember(this.db, this.reader, board);
      this.answers.set(board.department, answer);
    }
    return answer;
  }

  /**
   * Whether the reader may be told a board's things by name, its projects among them (specs/018-todo-projects): a board
   * they read, and for a board member one they hold.
   */
  mayNameBoard(department: string): boolean {
    return this.canReadBoard(department) && (this.holds?.(department) ?? true);
  }

  /**
   * Whether the reader may be told that this board exists and what it is called: who is on it, and the Dispatcher the gateway
   * started for a Todo there, which has to know whose department the work is to hand it on (call C31).
   */
  mayBeToldOf(department: string | null | undefined): boolean {
    return this.canReadBoard(department) || (!!department && this.dispatchesOn(department));
  }

  private dispatchesOn(department: string): boolean {
    if (this.reader.kind !== "session" || this.boards.get(department)?.personalOwner !== null) return false;
    const todo = getSession(this.reader.sessionId)?.workItemId;
    const item = todo ? getWorkItem(todo) : undefined;
    return !!item && boardOfTodo(item) === department && startedForTodo(this.reader.sessionId, item.id);
  }

  /** The private boards whose names are kept from the reader. */
  untoldBoards(): Set<string> {
    return new Set([...this.boards.keys()].filter((board) => !this.mayBeToldOf(board)));
  }

  /** Whether everything private that this content carries is the reader's. */
  canReadContent(content: CarriedContent): boolean {
    if (!this.anyMarked) return true;
    return (!this.active || privateBoardsCarried(this.db, content).every((board) => this.canReadBoard(board)))
      && (!this.noteMarked || notesCarried(this.db, content).every((note) => this.canReadNote(note)));
  }

  /**
   * Whether a Todo may be shown to the reader: on a board they are on, or the one Todo their session was started for.
   * An id that names no Todo is left for the route to answer.
   */
  canReadTodo(id: string): boolean {
    return this.canReadContent({ todos: [id] })
      || (this.reader.kind === "session" && startedForTodo(this.reader.sessionId, id) && this.mayStillHold(this.reader.employee, id));
  }

  /**
   * Whether a session started for a Todo may still be given it: never on a personal board, and otherwise only the
   * Dispatcher, which routes, or an employee on the board (FR-070). The board may have turned private since.
   */
  private mayStillHold(employee: string | null, id: string): boolean {
    const item = getWorkItem(id);
    const board = item && privateBoardOfTodo(this.db, item);
    if (!board) return true;
    if (board.personalOwner !== null || employee === null) return false;
    return employee === TODO_DISPATCHER_NAME || employeeIsMember(this.db, employee, board);
  }

  /** The filter payloads apply to the other Todos they name; undefined while no board is private. */
  get canSee(): ((todoId: string) => boolean) | undefined {
    return this.active ? (todoId) => this.canReadTodo(todoId) : undefined;
  }

  /**
   * The boards a list or search leaves out: every private board the reader is not on, and for an agent session also
   * every private board the request does not name (by the board or one of its Todos). People see their own as usual.
   */
  hiddenBoards(named: ReadonlySet<string> = new Set()): string[] {
    const byDefault = this.reader.kind === "session";
    const own = this.ownPersonalBoard();
    return [...this.boards.keys()].filter((board) => !this.canReadBoard(board) || (byDefault && board !== own && !named.has(board))).sort();
  }

  /**
   * The personal board a personal employee's plain lists show without it being named: its person's own, where its Todos
   * are (call C82). Every other private board stays out until named, which is what stops a list from marking a session by accident.
   */
  private ownPersonalBoard(): string | undefined {
    const reader = this.reader;
    if (reader.kind !== "session") return undefined;
    const standing = sessionStanding(this.db, reader.sessionId, reader.employee);
    return standing.kind === "personal" ? standing.department : undefined;
  }
}

/** The boards a list or search names: a board filter, or the board of a Todo it asks about. */
export function namedBoards(filter: ListWorkItemsFilter): Set<string> {
  const named = new Set<string>();
  for (const department of [filter.department, filter.rootDepartment, ...(filter.projectBoards ?? [])]) if (department) named.add(department);
  const text = filter.text?.trim().toUpperCase();
  for (const id of [filter.parentId, filter.rootId, filter.descendantOf, text]) {
    const item = id && isTodoId(id) ? getWorkItem(id) : undefined;
    const board = item ? boardOfTodo(item) : null;
    if (board) named.add(board);
  }
  return named;
}

/** A list or search filter, narrowed to what the reader may see. Unchanged while no board is private. */
export function visibleFilter<T extends ListWorkItemsFilter>(visibility: Visibility, filter: T): T {
  if (!visibility.active) return filter;
  const hidden = visibility.hiddenBoards(namedBoards(filter));
  return hidden.length > 0 ? { ...filter, excludeBoards: hidden } : filter;
}
