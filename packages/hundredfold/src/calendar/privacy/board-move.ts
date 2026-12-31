import type { Database as DatabaseType } from "better-sqlite3";
import { getGrant, listGrantsForBoard } from "../../accounts/board-members.js";
import { memberIdentity, memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import {
  employeeIsMember, operatorIsMember, personSlots, privateBoards, slotIsMember, type PrivateBoard, type Reader,
} from "./readable.js";

/**
 * The board-change rule (FR-073), for a Todo that moves to another board by a department move or a reparent. Off a
 * private board onto one somebody else reads, the private board's owner moves it and confirms; onto a personal board,
 * only its owner moves it. While no board is private, nothing is refused.
 */

export interface BoardMove {
  /** The board the Todo is on now, and the one it will be on; null is the company board. */
  from: string | null;
  to: string | null;
}

export interface Mover {
  /** The person slots of whoever asks; none for a caller that acts for no person. */
  slots: readonly string[];
  /** The request said `confirm: true`. */
  confirmed: boolean;
  /** The employees whose department this is. */
  employeesIn: (department: string) => readonly string[];
}

export interface BoardMoveRefusal {
  status: 409;
  body: { error: string; code: "personal_board" | "private_board_move" };
}

const refusal = (code: BoardMoveRefusal["body"]["code"], error: string): BoardMoveRefusal => ({ status: 409, body: { error, code } });

/** Whether one of these person slots owns a private board: the personal board's person, a user with the owner role, or
 *  the operator where the board is theirs. */
export function ownsBoard(db: DatabaseType, slots: readonly string[], board: PrivateBoard): boolean {
  return slots.some((slot) => {
    if (board.personalOwner !== null) return slot === board.personalOwner;
    if (slot === OPERATOR_ASSIGNEE) return operatorIsMember(db, board);
    const userId = memberIdOf(slot);
    return userId !== undefined && slotIsMember(db, slot, board) && getGrant(db, userId, board.department)?.role === "owner";
  });
}

/** Whether this reader decides who is on a board: anybody the route lets in for an open one, a private one's owner alone. */
export function managesBoard(db: DatabaseType, reader: Reader, department: string): boolean {
  const board = privateBoards(db).get(department);
  return !board || (reader.kind === "person" && ownsBoard(db, reader.slots, board));
}

/** The people and employees who read a private board. */
function readersOf(db: DatabaseType, board: PrivateBoard, employeesIn: Mover["employeesIn"]): { people: string[]; employees: string[] } {
  const granted = db.prepare("SELECT employee FROM board_employee_grants WHERE department = ?").pluck().all(board.department) as string[];
  if (board.personalOwner !== null) return { people: [board.personalOwner], employees: granted };
  const people = listGrantsForBoard(db, board.department).map((grant) => memberIdentity(grant.userId));
  if (operatorIsMember(db, board)) people.push(OPERATOR_ASSIGNEE);
  return { people, employees: [...granted, ...employeesIn(board.department)] };
}

/** Whether everyone who reads `to` already reads `from`. */
function noNewReader(db: DatabaseType, to: PrivateBoard, from: PrivateBoard, employeesIn: Mover["employeesIn"]): boolean {
  const readers = readersOf(db, to, employeesIn);
  // A disabled account holds no slot and so reads nothing.
  const reads = (person: string) => {
    const slots = personSlots(db, memberIdOf(person));
    return slots.length === 0 || slots.some((slot) => slotIsMember(db, slot, from));
  };
  return readers.people.every(reads) && readers.employees.every((employee) => employeeIsMember(db, employee, from));
}

/** Why the request may not put a Todo onto `to`: only its owner moves one onto a personal board. */
function ontoPersonalRefusal(to: PrivateBoard | undefined, mover: Mover): BoardMoveRefusal | undefined {
  if (!to || to.personalOwner === null || mover.slots.includes(to.personalOwner)) return undefined;
  return refusal("personal_board", "Only the owner of a personal board moves a Todo onto it");
}

/** Why the move is refused, or undefined. */
export function boardMoveRefusal(db: DatabaseType, move: BoardMove, mover: Mover): BoardMoveRefusal | undefined {
  if (move.from === move.to) return undefined;
  const boards = privateBoards(db);
  const to = move.to === null ? undefined : boards.get(move.to);
  const onto = ontoPersonalRefusal(to, mover);
  if (onto) return onto;
  const from = move.from === null ? undefined : boards.get(move.from);
  if (!from || (to && noNewReader(db, to, from, mover.employeesIn))) return undefined;
  if (mover.confirmed && ownsBoard(db, mover.slots, from)) return undefined;
  return refusal("private_board_move",
    `This moves the Todo off the private board "${from.department}" to where people who cannot read it now would. `
    + "Only that board's owner can do it, sending confirm: true");
}
