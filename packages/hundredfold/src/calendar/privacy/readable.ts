import type { Database as DatabaseType } from "better-sqlite3";
import { getGrant } from "../../accounts/board-members.js";
import { getUserById } from "../../accounts/users.js";
import type { CallerIdentity } from "../../gateway/session-comm-guards.js";
import { getSession } from "../../sessions/registry.js";
import { boardOfTodo } from "../../work-items/board-of.js";
import { employeeDepartment } from "../../work-items/department-scope.js";
import { isTodoId } from "../../work-items/id.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { getWorkItem, type ListWorkItemsFilter } from "../../work-items/store.js";
import { privateBoardsCarried, type CarriedContent } from "./detect.js";
import { requesterOf } from "./requesters.js";
import { startedForTodo } from "./started-for.js";

/**
 * Who may read a private board (FR-073, research R12 and R15). A board that is not private is read by whoever could
 * read it before; everything here only ever narrows that, and does nothing while no board is private.
 */

export type Reader =
  /** A person in the app, under every person slot they hold. */
  | { kind: "person"; slots: readonly string[] }
  /** An identified session: it reads through its employee and through the person it acts for. */
  | { kind: "session"; sessionId: string; employee: string | null }
  /** A caller that could not be identified, or a reader with no membership of its own (a plugin). */
  | { kind: "nobody" };

interface PrivateBoard {
  department: string;
  personalOwner: string | null;
  changedBy: string;
}

export function privateBoards(db: DatabaseType): Map<string, PrivateBoard> {
  const rows = db.prepare("SELECT department, personal_owner, changed_by FROM board_privacy WHERE private = 1").all() as
    Array<{ department: string; personal_owner: string | null; changed_by: string }>;
  return new Map(rows.map((row) => [row.department, { department: row.department, personalOwner: row.personal_owner, changedBy: row.changed_by }]));
}

const isInstanceOwner = (db: DatabaseType, userId: string): boolean => getUserById(db, userId)?.instanceRole === "owner";

/**
 * The person slots someone holds: the operator's alone without an account; a user's own, and for an instance owner the
 * operator's too (they stand in the operator's place). A disabled account holds none, whatever still runs for it.
 */
export function personSlots(db: DatabaseType, userId: string | undefined): string[] {
  if (!userId) return [OPERATOR_ASSIGNEE];
  if (getUserById(db, userId)?.status !== "active") return [];
  return isInstanceOwner(db, userId) ? [`user:${userId}`, OPERATOR_ASSIGNEE] : [`user:${userId}`];
}

/**
 * The operator has no account, so no grant can name them. A private board that is not a personal one is theirs when
 * the operator (or an instance owner) made it private, or when no other user owns it.
 */
function operatorIsMember(db: DatabaseType, board: PrivateBoard): boolean {
  const changedBy = memberIdOf(board.changedBy);
  if (changedBy === undefined || isInstanceOwner(db, changedBy)) return true;
  return db.prepare(
    `SELECT 1 FROM board_members m JOIN users u ON u.id = m.user_id
      WHERE m.department = ? AND m.role = 'owner' AND u.instance_role <> 'owner'`,
  ).get(board.department) === undefined;
}

/** Whether one person slot is a member of a private board. A personal board has its owner and nobody else. */
function slotIsMember(db: DatabaseType, slot: string, board: PrivateBoard): boolean {
  if (board.personalOwner !== null) return slot === board.personalOwner;
  if (slot === OPERATOR_ASSIGNEE) return operatorIsMember(db, board);
  const userId = memberIdOf(slot);
  return userId !== undefined && getUserById(db, userId)?.status === "active" && getGrant(db, userId, board.department) !== undefined;
}

function employeeIsMember(db: DatabaseType, employee: string, board: PrivateBoard): boolean {
  if (board.personalOwner === null && employeeDepartment(employee) === board.department) return true;
  return db.prepare("SELECT 1 FROM board_employee_grants WHERE department = ? AND employee = ?")
    .get(board.department, employee) !== undefined;
}

function sessionIsMember(db: DatabaseType, reader: Extract<Reader, { kind: "session" }>, board: PrivateBoard): boolean {
  if (reader.employee && employeeIsMember(db, reader.employee, board)) return true;
  const requester = requesterOf(db, reader.sessionId);
  if (!requester || (requester.scopeBoard !== null && requester.scopeBoard !== board.department)) return false;
  return personSlots(db, memberIdOf(requester.person)).some((slot) => slotIsMember(db, slot, board));
}

function isMember(db: DatabaseType, reader: Reader, board: PrivateBoard): boolean {
  if (reader.kind === "person") return reader.slots.some((slot) => slotIsMember(db, slot, board));
  return reader.kind === "session" && sessionIsMember(db, reader, board);
}

/**
 * The reader behind a resolved HTTP caller. A tool call that lost its identity, or a caller with no credential, is
 * nobody: it is on no private board.
 */
export function readerFor(db: DatabaseType, identity: CallerIdentity, accountUserId: () => string | undefined): Reader {
  if (identity.kind === "operator") return { kind: "person", slots: personSlots(db, accountUserId()) };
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
  const requester = requesterOf(db, reader.sessionId);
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

  private resolved: Reader | undefined;

  /** `who` is asked only when a board is private, so identifying the caller costs nothing while none is. */
  constructor(private readonly db: DatabaseType, private readonly who: Reader | (() => Reader)) {
    this.boards = privateBoards(db);
  }

  get reader(): Reader {
    return (this.resolved ??= typeof this.who === "function" ? this.who() : this.who);
  }

  /** False while no board is private: every check then passes, and lists are queried exactly as before. */
  get active(): boolean {
    return this.boards.size > 0;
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

  /** Whether everything private that this content carries is the reader's. */
  canReadContent(content: CarriedContent): boolean {
    return !this.active || privateBoardsCarried(this.db, content).every((board) => this.canReadBoard(board));
  }

  /**
   * Whether a Todo may be shown to the reader: on a board they are on, or the one Todo their session was started for.
   * An id that names no Todo is left for the route to answer.
   */
  canReadTodo(id: string): boolean {
    return this.canReadContent({ todos: [id] })
      || (this.reader.kind === "session" && startedForTodo(this.reader.sessionId, id));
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
    return [...this.boards.keys()].filter((board) => !this.canReadBoard(board) || (byDefault && !named.has(board))).sort();
  }
}

/** The boards a list or search names: a board filter, or the board of a Todo it asks about. */
export function namedBoards(filter: ListWorkItemsFilter): Set<string> {
  const named = new Set<string>();
  for (const department of [filter.department, filter.rootDepartment]) if (department) named.add(department);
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
