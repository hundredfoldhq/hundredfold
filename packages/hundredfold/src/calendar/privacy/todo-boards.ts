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

const DEPARTMENTS_SQL = `
SELECT DISTINCT root.department FROM work_items item
  JOIN work_items root ON root.id = item.root_id
 WHERE item.id IN (SELECT value FROM json_each(?)) AND root.department IS NOT NULL`;

/** The boards these Todos are on, private or not. */
export function departmentsOfTodos(db: DatabaseType, todoIds: readonly string[]): string[] {
  return todoIds.length > 0 ? db.prepare(DEPARTMENTS_SQL).pluck().all(JSON.stringify(todoIds)) as string[] : [];
}

const ON_PERSONAL_SQL = `
SELECT item.id FROM work_items item
  JOIN work_items root ON root.id = item.root_id
  JOIN board_privacy privacy ON privacy.department = root.department AND privacy.private = 1 AND privacy.personal_owner IS NOT NULL
 WHERE item.id IN (SELECT value FROM json_each(?))`;

/** Which of these Todos are on a personal board, and so are never given to an employee (FR-070). A sub-Todo is on its root's. */
export function onPersonalBoards(db: DatabaseType, todoIds: readonly string[]): Set<string> {
  return new Set(todoIds.length > 0 ? db.prepare(ON_PERSONAL_SQL).pluck().all(JSON.stringify(todoIds)) as string[] : []);
}
