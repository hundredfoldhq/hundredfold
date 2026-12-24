import type { Database as DatabaseType } from "better-sqlite3";
import { recordMarks } from "../calendar/privacy/marks.js";
import { boardsOfTodos } from "../calendar/privacy/todo-boards.js";

/** The Todo with everything below it. */
const TREE_SQL = `WITH RECURSIVE tree(id) AS (
  SELECT ? UNION SELECT child.id FROM work_items child JOIN tree ON child.parent_id = tree.id)`;

/** Whether the tree, or the root it is under, was ever in a project of `board`: every filing leaves an event with the ids. */
const EVER_FILED_SQL = `${TREE_SQL}
SELECT 1 FROM work_item_events event
  JOIN projects project ON project.id IN (json_extract(event.detail, '$.project'), json_extract(event.detail, '$.from'))
 WHERE event.kind = 'project_changed' AND project.department = ?
   AND (event.work_item_id IN (SELECT id FROM tree) OR event.work_item_id = (SELECT root_id FROM work_items WHERE id = ?))
 LIMIT 1`;

/**
 * Called before a Todo's department or parent changes, inside the same transaction (specs/018-todo-projects, FR-014). The link has kept
 * its chats to a private board's members, and is about to stop. A chat may have been told the name and description of a
 * project there while the board was open, when nothing is marked, and those are the board's words and not the Todo's: so
 * the chats of a Todo that was ever in a project of the board keep its mark. Any other Todo takes its chats with it.
 */
export function keepProjectMarks(db: DatabaseType, todoId: string): void {
  const [board] = boardsOfTodos(db, [todoId]);
  if (board === undefined || db.prepare(EVER_FILED_SQL).get(todoId, board, todoId) === undefined) return;
  const linked = db.prepare(`${TREE_SQL} SELECT id FROM sessions WHERE work_item_id IN (SELECT id FROM tree)`).pluck().all(todoId) as string[];
  for (const sessionId of linked) recordMarks(db, sessionId, [board]);
}
