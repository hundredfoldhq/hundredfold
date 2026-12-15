import type { Database as DatabaseType } from "better-sqlite3";

const BOARDS_OF_TODOS_SQL = `
SELECT DISTINCT root.department FROM work_items item
  JOIN work_items root ON root.id = item.root_id
  JOIN board_privacy privacy ON privacy.department = root.department AND privacy.private = 1
 WHERE item.id IN (SELECT value FROM json_each(?))`;

/** The private boards these Todos are on. */
export function boardsOfTodos(db: DatabaseType, todoIds: readonly string[]): string[] {
  return todoIds.length > 0 ? db.prepare(BOARDS_OF_TODOS_SQL).pluck().all(JSON.stringify(todoIds)) as string[] : [];
}
