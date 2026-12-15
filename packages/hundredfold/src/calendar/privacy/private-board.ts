import type { Database as DatabaseType } from "better-sqlite3";

/** Whether a board is private. Imports nothing, so any module may ask without joining the database's import cycle. */
export function isPrivateBoard(db: DatabaseType, department: string | null): boolean {
  return department !== null && db.prepare("SELECT 1 FROM board_privacy WHERE department = ? AND private = 1").get(department) !== undefined;
}

/** Whether a board is one the privacy settings know: made private, personal or a user's own, whatever it is now. */
export function isPrivacyBoard(db: DatabaseType, department: string): boolean {
  return db.prepare("SELECT 1 FROM board_privacy WHERE department = ?").get(department) !== undefined;
}

export function isPersonalBoard(db: DatabaseType, department: string): boolean {
  return db.prepare("SELECT 1 FROM board_privacy WHERE department = ? AND personal_owner IS NOT NULL").get(department) !== undefined;
}

export const personalBoardRefusal = (what: string): { error: string; code: "personal_board" } => ({
  error: `A personal board is always private and belongs to one person: it cannot be ${what}`,
  code: "personal_board",
});
