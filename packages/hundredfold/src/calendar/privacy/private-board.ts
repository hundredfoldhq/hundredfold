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

/** Whether this user made this board as their own, whatever it is now: they may take anyone off it (C33). */
export function isBoardCreator(db: DatabaseType, userId: string, department: string): boolean {
  return db.prepare("SELECT 1 FROM board_privacy WHERE department = ? AND created_by = ?").get(department, `user:${userId}`) !== undefined;
}

/**
 * Whether this user is the last active owner of a private board, so that removing or demoting them would leave nobody
 * who can change who reads it (C33). A disabled account owns nothing anyone can act on.
 */
export function isLastOwner(db: DatabaseType, userId: string, department: string): boolean {
  if (!isPrivateBoard(db, department)) return false;
  const owners = db.prepare(
    `SELECT m.user_id AS userId, u.status FROM board_members m JOIN users u ON u.id = m.user_id
      WHERE m.department = ? AND m.role = 'owner'`,
  ).all(department) as Array<{ userId: string; status: string }>;
  return owners.some((owner) => owner.userId === userId) && !owners.some((owner) => owner.userId !== userId && owner.status === "active");
}

export const personalBoardRefusal = (what: string): { error: string; code: "personal_board" } => ({
  error: `A personal board is always private and belongs to one person: it cannot be ${what}`,
  code: "personal_board",
});
