import type { Database as DatabaseType } from "better-sqlite3";
import type { Session } from "../../shared/types.js";
import { departmentAfterAssignment } from "../../work-items/assignment.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { WorkItem } from "../../work-items/store.js";
import { isPrivateBoard } from "./private-board.js";
import {
  employeeStanding, heldStarterPerson, isOwnEmployeeOf, NOBODY, reachRefusal, type EmployeeStanding, type Starter,
} from "./personal-employees.js";
import { employeeIsMember, privateBoardOfTodo, Visibility, type PrivateBoard } from "./readable.js";

/**
 * Who may be given a Todo on a private board (FR-070). A Todo on a personal board is never given to an employee, by any
 * route; on another private board only an employee on the board takes it. Every route that starts or wakes a session on
 * a Todo asks here. While no board is private, nothing is refused.
 */

export const PERSONAL_BOARD_CODE = "personal_board";
export const NOT_A_BOARD_MEMBER_CODE = "private_board_member";
export const MOVE_OFF_SIGHT_CODE = "private_board_unseen";
/** A personal employee that its person's own do not reach: someone else's, or one that is not in the department, or whose person is no active owner. */
export const PERSONAL_EMPLOYEE_CODE = "personal_employee";

export interface DispatchRefusal {
  code: typeof PERSONAL_BOARD_CODE | typeof NOT_A_BOARD_MEMBER_CODE | typeof PERSONAL_EMPLOYEE_CODE;
  message: string;
}

type TodoRef = Pick<WorkItem, "id" | "rootId" | "department">;

const personalBoard = (id: string): DispatchRefusal => ({
  code: PERSONAL_BOARD_CODE,
  message: `Todo ${id} is on a personal board: only its owner's own employees take it, and no other employee, by any route`,
});

const employeeIsMemberOfPersonal = (db: DatabaseType, employee: string): boolean => {
  const standing = employeeStanding(db, employee);
  return standing.kind === "personal" && (standing.activeOwner || standing.activeMember);
};

const unreachable = (message: string): DispatchRefusal => ({ code: PERSONAL_EMPLOYEE_CODE, message });

/**
 * What a personal department's rules say of starting `employee` on this Todo, or undefined when it is not one they speak
 * of (an ordinary employee on a Todo that is not on a personal board). A file in the department that no row backs, and an
 * employee whose person is not an active owner account, are started by nothing, and the rest only by those who reach
 * them (call C83, rule 6 of the child that builds it).
 */
function personalRule(db: DatabaseType, item: TodoRef | undefined, employee: string, standing: EmployeeStanding, by: Starter): DispatchRefusal | undefined {
  if (standing.kind === "stray") return unreachable(`"${employee}" is not one of a person's employees now (it is a file left over from one, or its person is not its owner), and is started by nothing`);
  if (standing.kind !== "personal") return undefined;
  if (!standing.activeOwner && !standing.activeMember) return unreachable(`"${employee}" belongs to a person who is not an active owner account, and is started by nothing`);
  const board = item ? privateBoardOfTodo(db, item) : undefined;
  // With no Todo in question, a hook was judged by the caller where its Todo is.
  const onOwnBoard = item ? board !== undefined && board.personalOwner === standing.person : by.kind === "hook";
  const reached = reachRefusal(db, employee, standing.person, by, { onOwnBoard, member: !standing.activeOwner });
  return reached ? unreachable(reached) : undefined;
}

/**
 * What a board member's employee may name (call C94): an own employee of its member, and nobody else. Where an owner's or the
 * company's employee, another member's, or no employee at all, would be reached, a turn that is not held would be handed its words.
 */
function heldSenderRule(db: DatabaseType, employee: string | null | undefined, by: Starter): DispatchRefusal | undefined {
  const person = heldStarterPerson(db, by);
  if (person === undefined || isOwnEmployeeOf(db, employee, person)) return undefined;
  return unreachable("a board member's employee reaches its member and the member's own employees, and no one else: no message, delegation, start, assignment, tag or answer to a company employee or anybody else's");
}

/**
 * Where a Todo made by delegating to this person's own employee goes (call C83): its person's personal board when whoever
 * asked can read that board, and otherwise where a Todo for an employee with no department goes, which is `null` here; and
 * `undefined` for any other employee, whose Todo goes where it always did.
 */
export function personalMintBoard(db: DatabaseType, employee: string | undefined, seen: Visibility): string | null | undefined {
  if (!employee) return undefined;
  const standing = employeeStanding(db, employee);
  if (standing.kind === "ordinary") return undefined;
  return standing.kind === "personal" && seen.canReadBoard(standing.department) ? standing.department : null;
}

/**
 * Why this employee may not be named by `by` where no Todo is yet in question (an assignee, a delegate, a new chat), or
 * undefined. A person's own employee is reached only by its person and their other personal employees, and a file in a
 * personal department with no row, or an employee whose person is not an active owner, is reached by none.
 */
export function reachRefusalFor(db: DatabaseType, employee: string | null | undefined, by: Starter): DispatchRefusal | undefined {
  const held = heldSenderRule(db, employee, by);
  if (held) return held;
  if (!employee) return undefined;
  return personalRule(db, undefined, employee, employeeStanding(db, employee), by);
}

/**
 * Why `employee` may not be given this Todo, or undefined. `null` is a session that runs as no employee. `by` is who is behind
 * the start: a personal employee is reached only by its person and their other personal employees, and a start that names
 * nobody reaches none. A Todo on a personal board starts only that department's employees; no outside employee, by any route.
 */
export function dispatchRefusal(db: DatabaseType, item: TodoRef, employee: string | null, by: Starter = NOBODY): DispatchRefusal | undefined {
  const held = heldSenderRule(db, employee, by);
  if (held) return held;
  const standing = employee === null ? undefined : employeeStanding(db, employee);
  const personal = employee !== null && standing ? personalRule(db, item, employee, standing, by) : undefined;
  if (personal) return personal;
  const board = privateBoardOfTodo(db, item);
  return board ? boardRefusal(db, item, board, employee, standing) : undefined;
}

/** What a private board says of giving its Todo to this employee, once who is behind the start has been judged. */
function boardRefusal(db: DatabaseType, item: TodoRef, board: PrivateBoard, employee: string | null, standing: EmployeeStanding | undefined): DispatchRefusal | undefined {
  // A personal board's Todo is started by its own person's employees and nobody else's.
  const ownEmployee = standing?.kind === "personal" && employeeIsMember(db, employee!, board);
  if (board.personalOwner !== null && !ownEmployee) return personalBoard(item.id);
  if (employee !== null && employeeIsMember(db, employee, board)) return undefined;
  const who = employee === null ? "a session with no employee" : `"${employee}"`;
  const granted = db.prepare("SELECT employee FROM board_employee_grants WHERE department = ? ORDER BY employee").pluck().all(board.department) as string[];
  const members = `an employee of the "${board.department}" department${granted.length > 0 ? ` or one granted the board (${granted.join(", ")})` : " or one granted the board"}`;
  return {
    code: NOT_A_BOARD_MEMBER_CODE,
    message: `Todo ${item.id} is on the private board "${board.department}": only ${members} takes it, not ${who}`,
  };
}

/**
 * Why handing this Todo to an employee of `assigneeDepartment` may not go ahead for the caller, or undefined: assigning
 * moves the Todo to the assignee's board (work-items/assignment.ts), and a private board the caller is not on would take
 * it out of their sight, with no way back for them. The message names no board, since the caller may not know it is there.
 */
export function moveRefusal(
  db: DatabaseType, item: WorkItem, assigneeDepartment: string | null, seen: Visibility, assignee?: string | null,
): { code: typeof MOVE_OFF_SIGHT_CODE; message: string } | undefined {
  // A sub-Todo is on its root's board, which assigning it does not change, so what the caller reads stays as it was.
  if (item.rootId !== item.id) return undefined;
  const board = departmentAfterAssignment(item, assigneeDepartment, assignee);
  if (board === null || board === item.department || !isPrivateBoard(db, board) || seen.canReadBoard(board)) return undefined;
  return {
    code: MOVE_OFF_SIGHT_CODE,
    message: `Todo ${item.id} cannot be given to that employee: it would move to a board you are not on, and you could no longer see it`,
  };
}

/** The same for a Todo that does not exist yet and would be made on `board` for an employee the caller is handing work to. */
export function mintRefusal(
  db: DatabaseType, board: string | null | undefined, seen: Visibility,
): { code: typeof MOVE_OFF_SIGHT_CODE; message: string } | undefined {
  if (!board || !isPrivateBoard(db, board) || seen.canReadBoard(board)) return undefined;
  return { code: MOVE_OFF_SIGHT_CODE, message: "That employee works on a board you are not on: a Todo made for them would be one you could not see" };
}

/**
 * Why the Todo Dispatcher may not be started on this Todo, or undefined. The Dispatcher only routes, so on a private
 * board it starts unless the assignee it would be handing to is not on the board; whoever it picks is asked again
 * when it delegates.
 */
export function dispatcherRefusal(db: DatabaseType, item: TodoRef & Pick<WorkItem, "assignee">): DispatchRefusal | undefined {
  const board = privateBoardOfTodo(db, item);
  if (!board) return undefined;
  if (board.personalOwner !== null) return personalBoard(item.id);
  const assignee = item.assignee && item.assignee !== OPERATOR_ASSIGNEE ? item.assignee : null;
  return assignee === null ? undefined : dispatchRefusal(db, item, assignee);
}

/**
 * Whether a session already running may not be sent what is on this Todo: one that cannot read it, and on a personal
 * board any employee's session, since a message to it is work given to an employee.
 */
export function deliveryRefused(db: DatabaseType, session: Pick<Session, "id" | "employee">, item: TodoRef): boolean {
  const board = privateBoardOfTodo(db, item);
  if (!board) return false;
  // Only a person's own employee takes a message about a Todo of its person's personal board (call C83).
  if (board.personalOwner !== null && session.employee && !employeeIsMemberOfPersonal(db, session.employee)) return true;
  const reader = { kind: "session" as const, sessionId: session.id, employee: session.employee ?? null };
  return !new Visibility(db, reader).canReadTodo(item.id);
}
