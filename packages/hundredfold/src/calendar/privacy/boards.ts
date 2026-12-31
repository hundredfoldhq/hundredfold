import type { Database as DatabaseType } from "better-sqlite3";
import { upsertGrant } from "../../accounts/board-members.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { ownsBoard } from "./board-move.js";
import { personalBoardRefusal } from "./private-board.js";
import { accountStandsForOperator } from "../operator-mode.js";
import { boardMemberIdOf, holdsOwnerRole, type PrivateBoard } from "./readable.js";

/**
 * Making boards and changing who reads them (FR-075, FR-076; plan calls C16, C29, C30). A board is a department slug;
 * what makes it private is its `board_privacy` row. `changed_by` says who made it what it is, which decides whether the
 * operator is a member (C29), so a change that changes nothing never rewrites it. `created_by` says who made the board,
 * which decides whether a user may make it private (C33).
 */

export interface BoardActor {
  /** `@operator` or `user:<id>`, as `changed_by` records it. */
  by: string;
  /** The account behind the request; none for the operator with no account. */
  userId?: string;
  /** The person slots the request holds. */
  slots: readonly string[];
}

export interface BoardAnswer {
  status: number;
  body: Record<string, unknown>;
}

const refused = (status: number, error: string, code: string): BoardAnswer => ({ status, body: { error, code } });

interface PrivacyRow {
  private: number;
  personal_owner: string | null;
  changed_by: string;
  created_by: string | null;
}

const privacyRow = (db: DatabaseType, department: string): PrivacyRow | undefined =>
  db.prepare("SELECT private, personal_owner, changed_by, created_by FROM board_privacy WHERE department = ?").get(department) as PrivacyRow | undefined;

const boardOf = (department: string, row: PrivacyRow): PrivateBoard => ({ department, personalOwner: row.personal_owner, changedBy: row.changed_by });

interface PrivacyWrite {
  private: boolean;
  personalOwner: string | null;
  by: string;
  /** Set only when the board is made; an existing row keeps its own. */
  createdBy?: string;
}

function writePrivacy(db: DatabaseType, department: string, write: PrivacyWrite): void {
  db.prepare(
    `INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at, created_by) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(department) DO UPDATE SET private = excluded.private, changed_by = excluded.changed_by, changed_at = excluded.changed_at`,
  ).run(department, write.private ? 1 : 0, write.personalOwner, write.by, new Date().toISOString(), write.createdBy ?? null);
}

function grantOwner(db: DatabaseType, actor: BoardActor, department: string): void {
  if (!actor.userId) return;
  upsertGrant(db, { userId: actor.userId, department, role: "owner", grantedBy: actor.by, now: Date.now() });
}

/** The person whose personal board the request asks for: the operator for an instance owner (C30), else the user. */
export const personOf = (actor: BoardActor): string =>
  actor.slots.includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : actor.by;

/** The person's personal board, when they have one. */
export function personalBoardFor(db: DatabaseType, person: string): string | undefined {
  return db.prepare("SELECT department FROM board_privacy WHERE personal_owner = ?").pluck().get(person) as string | undefined;
}

/**
 * The board whose readers are everyone who can read the words on this calendar (its titles, reasons and names): a
 * member's personal board, read by the member, sessions acting for them and the employees they granted, who are also
 * all who may open the calendar (session-calendars.ts). None for the operator's, which any employee reads, nor for an
 * instance owner's own, which is told to board hooks as the operator's is, whether or not their account is on: the same
 * `boardMemberIdOf` decides it there (hooks/payload.ts, plan call C44).
 */
export function boardOfCalendarWords(db: DatabaseType, owner: string): string | undefined {
  return boardMemberIdOf(db, owner) === undefined ? undefined : personalBoardFor(db, owner);
}

/** Write a new board's rows: private, and its creator an owner of it. */
export function writeNewBoard(db: DatabaseType, actor: BoardActor, department: string, personalOwner: string | null): void {
  // The owner comes first. A private board with no member owning it yet counts as the operator's, so granting after
  // would tell the operator's open app that they had lost a board they never had.
  // A member's personal board is read through their grant too; the operator needs none (C30).
  if (personalOwner !== OPERATOR_ASSIGNEE) grantOwner(db, actor, department);
  writePrivacy(db, department, { private: true, personalOwner, by: actor.by, createdBy: actor.by });
}

export interface PrivacyChange {
  private: boolean;
  confirm: boolean;
}

/**
 * Why the request may not make this board private, or undefined. A user makes private only a board they made, whatever
 * role they hold on it, so nobody takes a shared department from the operator (C33). The operator may make any private.
 */
export function makePrivateRefusal(db: DatabaseType, actor: BoardActor, department: string): BoardAnswer | undefined {
  // Making a department private is a power over the company, held by every owner whoever the operator is.
  if (actor.userId === undefined ? actor.slots.includes(OPERATOR_ASSIGNEE) : holdsOwnerRole(db, actor.by)) return undefined;
  const row = privacyRow(db, department);
  if (row?.private === 1 || row?.created_by === actor.by) return undefined;
  return refused(403, `Only whoever created ${department} can make it private`, "not_board_creator");
}

const publicRefusal = (department: string, confirmed: boolean): BoardAnswer | undefined => (confirmed ? undefined
  : refused(409, `Making ${department} not private shows its Todos to everyone who can read boards. Send confirm: true to do it`, "board_public_confirm"));

/**
 * Make a board private or not. A board that is private is changed by its owner alone; making it not private shows its
 * Todos to everyone who can read boards, so it takes `confirm`. Returns undefined once the board is as asked.
 */
export function changePrivacy(db: DatabaseType, actor: BoardActor, department: string, change: PrivacyChange): BoardAnswer | undefined {
  const row = privacyRow(db, department);
  const wasPrivate = row?.private === 1;
  if (row?.personal_owner != null) {
    if (!change.private) return { status: 409, body: personalBoardRefusal("made not private") };
    return undefined;
  }
  if (wasPrivate && !ownsBoard(db, actor.slots, boardOf(department, row!))) {
    return refused(403, "Only this private board's owner can change it", "not_board_owner");
  }
  if (change.private === wasPrivate) return undefined;
  const refusal = change.private ? makePrivateRefusal(db, actor, department) : publicRefusal(department, change.confirm);
  if (refusal) return refusal;
  writeChange(db, actor, department, change.private);
  return undefined;
}

/**
 * Records a board made private or not. An owner who is not the operator who makes one private holds the owner role on it
 * from that step: the operator is not on a board another owner made (call C78).
 */
function writeChange(db: DatabaseType, actor: BoardActor, department: string, nowPrivate: boolean): void {
  writePrivacy(db, department, { private: nowPrivate, personalOwner: null, by: actor.by });
  if (nowPrivate && actor.userId && !accountStandsForOperator(db, actor.userId)) grantOwner(db, actor, department);
}

/** Why the request may not grant or revoke an employee on this board, or undefined. */
export function grantRefusal(db: DatabaseType, actor: BoardActor, department: string, change: "grant" | "revoke" = "grant"): BoardAnswer | undefined {
  const row = privacyRow(db, department);
  if (row?.private !== 1) return refused(409, "Agents are granted only on a private board", "board_not_private");
  // A personal board has employees of its own, and lends none: those lent before keep their rights and can be taken off (call C81).
  if (change === "grant" && row.personal_owner !== null) {
    return refused(409, "A personal board has agents of its own and does not lend others", "personal_board");
  }
  if (!ownsBoard(db, actor.slots, boardOf(department, row))) {
    return refused(403, "Only this private board's owner can change who is on it", "not_board_owner");
  }
  return undefined;
}

export function boardEmployees(db: DatabaseType, department: string): string[] {
  return db.prepare("SELECT employee FROM board_employee_grants WHERE department = ? ORDER BY employee").pluck().all(department) as string[];
}

export function grantEmployeeOn(db: DatabaseType, actor: BoardActor, department: string, employee: string): void {
  db.prepare("INSERT OR IGNORE INTO board_employee_grants (department, employee, granted_by, granted_at) VALUES (?, ?, ?, ?)")
    .run(department, employee, actor.by, new Date().toISOString());
}

export function revokeEmployeeOn(db: DatabaseType, department: string, employee: string): void {
  db.prepare("DELETE FROM board_employee_grants WHERE department = ? AND employee = ?").run(department, employee);
}

