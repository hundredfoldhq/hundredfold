import type { Database as DatabaseType } from "better-sqlite3";
import { upsertGrant } from "../../accounts/board-members.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { ownsBoard } from "./board-move.js";
import { personalBoardRefusal } from "./private-board.js";
import type { PrivateBoard } from "./readable.js";

/**
 * Making boards and changing who reads them (FR-075, FR-076; plan calls C16, C29, C30). A board is a department slug;
 * what makes it private is its `board_privacy` row. `changed_by` says who made it what it is, which decides whether the
 * operator is a member (C29), so a change that changes nothing never rewrites it.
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
}

const privacyRow = (db: DatabaseType, department: string): PrivacyRow | undefined =>
  db.prepare("SELECT private, personal_owner, changed_by FROM board_privacy WHERE department = ?").get(department) as PrivacyRow | undefined;

const boardOf = (department: string, row: PrivacyRow): PrivateBoard => ({ department, personalOwner: row.personal_owner, changedBy: row.changed_by });

function writePrivacy(db: DatabaseType, department: string, isPrivate: boolean, personalOwner: string | null, by: string): void {
  db.prepare(
    `INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(department) DO UPDATE SET private = excluded.private, changed_by = excluded.changed_by, changed_at = excluded.changed_at`,
  ).run(department, isPrivate ? 1 : 0, personalOwner, by, new Date().toISOString());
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

/** Write a new board's rows: private, and its creator an owner of it. */
export function writeNewBoard(db: DatabaseType, actor: BoardActor, department: string, personalOwner: string | null): void {
  writePrivacy(db, department, true, personalOwner, actor.by);
  // A member's personal board is read through their grant too; the operator needs none (C30).
  if (personalOwner !== OPERATOR_ASSIGNEE) grantOwner(db, actor, department);
}

export interface PrivacyChange {
  private: boolean;
  confirm: boolean;
}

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
  if (!change.private && !change.confirm) {
    return refused(409, `Making ${department} not private shows its Todos to everyone who can read boards. Send confirm: true to do it`, "board_public_confirm");
  }
  writePrivacy(db, department, change.private, null, actor.by);
  return undefined;
}

/** Why the request may not grant or revoke an employee on this board, or undefined. */
export function grantRefusal(db: DatabaseType, actor: BoardActor, department: string): BoardAnswer | undefined {
  const row = privacyRow(db, department);
  if (row?.private !== 1) return refused(409, "Employees are granted only on a private board", "board_not_private");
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

