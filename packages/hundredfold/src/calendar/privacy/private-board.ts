import type { Database as DatabaseType } from "better-sqlite3";

/** Whether a board is private. Imports nothing, so any module may ask without joining the database's import cycle. */
export function isPrivateBoard(db: DatabaseType, department: string | null): boolean {
  return department !== null && db.prepare("SELECT 1 FROM board_privacy WHERE department = ? AND private = 1").get(department) !== undefined;
}
