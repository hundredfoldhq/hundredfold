import type { Database as DatabaseType } from "better-sqlite3";
import type { Session } from "../../shared/types.js";
import { departmentAfterAssignment } from "../../work-items/assignment.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { WorkItem } from "../../work-items/store.js";
import { isPrivateBoard } from "./private-board.js";
import { employeeIsMember, privateBoardOfTodo, Visibility } from "./readable.js";

/**
 * Who may be given a Todo on a private board (FR-070). A Todo on a personal board is never given to an employee, by any
 * route; on another private board only an employee on the board takes it. Every route that starts or wakes a session on
 * a Todo asks here. While no board is private, nothing is refused.
 */

export const PERSONAL_BOARD_CODE = "personal_board";
export const NOT_A_BOARD_MEMBER_CODE = "private_board_member";
export const MOVE_OFF_SIGHT_CODE = "private_board_unseen";

export interface DispatchRefusal {
  code: typeof PERSONAL_BOARD_CODE | typeof NOT_A_BOARD_MEMBER_CODE;
  message: string;
}

type TodoRef = Pick<WorkItem, "id" | "rootId" | "department">;

const personal = (id: string): DispatchRefusal => ({
  code: PERSONAL_BOARD_CODE,
  message: `Todo ${id} is on a personal board: it is never given to an employee, only placed on its owner's calendar`,
});

/** Why `employee` may not be given this Todo, or undefined. `null` is a session that runs as no employee. */
export function dispatchRefusal(db: DatabaseType, item: TodoRef, employee: string | null): DispatchRefusal | undefined {
  const board = privateBoardOfTodo(db, item);
  if (!board) return undefined;
  if (board.personalOwner !== null) return personal(item.id);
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
  db: DatabaseType, item: WorkItem, assigneeDepartment: string | null, seen: Visibility,
): { code: typeof MOVE_OFF_SIGHT_CODE; message: string } | undefined {
  // A sub-Todo is on its root's board, which assigning it does not change, so what the caller reads stays as it was.
  if (item.rootId !== item.id) return undefined;
  const board = departmentAfterAssignment(item, assigneeDepartment);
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
  if (board.personalOwner !== null) return personal(item.id);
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
  if (board.personalOwner !== null && session.employee) return true;
  const reader = { kind: "session" as const, sessionId: session.id, employee: session.employee ?? null };
  return !new Visibility(db, reader).canReadTodo(item.id);
}
