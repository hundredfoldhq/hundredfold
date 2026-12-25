import type { Database as DatabaseType } from "better-sqlite3";
import { recordMarks } from "../calendar/privacy/marks.js";
import { boardsOfTodos } from "../calendar/privacy/todo-boards.js";

/** The chats linked to the Todo or to anything below it. */
const TREE_SESSIONS_SQL = `WITH RECURSIVE tree(id) AS (
  SELECT ? UNION SELECT child.id FROM work_items child JOIN tree ON child.parent_id = tree.id)
SELECT id FROM sessions WHERE work_item_id IN (SELECT id FROM tree)`;

/**
 * Called before a Todo's department or parent changes, inside the same transaction (specs/018-todo-projects, FR-014). The
 * link has kept its chats to a private board's members, and is about to stop. A chat may have been told the name and
 * description of a project there while the board was open, when nothing is marked, and those are the board's words and not
 * the Todo's: so on a board that has projects, archived ones included, the chats keep its mark. Which of them were told is
 * not worked out: a Todo's history does not say every project it was read in. On a board with none they go with the Todo.
 */
export function keepProjectMarks(db: DatabaseType, todoId: string): void {
  const [board] = boardsOfTodos(db, [todoId]);
  if (board === undefined || db.prepare("SELECT 1 FROM projects WHERE department = ? LIMIT 1").get(board) === undefined) return;
  for (const sessionId of db.prepare(TREE_SESSIONS_SQL).pluck().all(todoId) as string[]) recordMarks(db, sessionId, [board]);
}
