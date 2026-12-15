import type { Database as DatabaseType } from "better-sqlite3";

/**
 * The one private-content detector. Given what a response carries, it names the private boards in it. Reading rules,
 * the private-board notice and the session marks all ask here, so what counts as private is decided in one place.
 *
 * A Todo is on its root's board. An id that names no Todo carries nothing.
 */

interface TreeRow {
  id: string;
  children?: readonly TreeRow[];
}

export interface CarriedContent {
  /** Todos returned whole or as compact rows, by id or by row. */
  todos?: Iterable<string | { id: string }>;
  /** Sessions returned: the Todo each is linked to, and the private content each has already received. */
  sessions?: Iterable<{ id?: string; workItemId?: string | null }>;
  /** Comments and attachments: the Todo each belongs to. */
  comments?: Iterable<{ workItemId: string }>;
  /** A Todo's relations: the Todo at the other end. */
  relations?: Iterable<{ other: { id: string } }>;
  /** Subtrees: every row in them. */
  trees?: Iterable<TreeRow>;
}

function addTree(ids: Set<string>, row: TreeRow): void {
  ids.add(row.id);
  for (const child of row.children ?? []) addTree(ids, child);
}

function carriedTodoIds(content: CarriedContent): Set<string> {
  const { todos = [], sessions = [], comments = [], relations = [], trees = [] } = content;
  const ids = new Set<string>([
    ...Array.from(todos, (todo) => (typeof todo === "string" ? todo : todo.id)),
    ...Array.from(sessions, (session) => session.workItemId ?? ""),
    ...Array.from(comments, (comment) => comment.workItemId),
    ...Array.from(relations, (relation) => relation.other.id),
  ]);
  ids.delete("");
  for (const tree of trees) addTree(ids, tree);
  return ids;
}

const BOARDS_OF_TODOS_SQL = `
SELECT DISTINCT root.department FROM work_items item
  JOIN work_items root ON root.id = item.root_id
  JOIN board_privacy privacy ON privacy.department = root.department AND privacy.private = 1
 WHERE item.id IN (SELECT value FROM json_each(?))`;

const BOARDS_MARKED_SQL = `
SELECT DISTINCT mark.department FROM session_private_marks mark
  JOIN board_privacy privacy ON privacy.department = mark.department AND privacy.private = 1
 WHERE mark.session_id IN (SELECT value FROM json_each(?))`;

/** The private boards this content carries, sorted. */
export function privateBoardsCarried(db: DatabaseType, content: CarriedContent): string[] {
  const sessions = [...content.sessions ?? []];
  const todoIds = [...carriedTodoIds({ ...content, sessions })];
  const sessionIds = sessions.flatMap((session) => (session.id ? [session.id] : []));
  const boards = new Set<string>();
  const add = (sql: string, ids: string[]) => {
    if (ids.length > 0) for (const board of db.prepare(sql).pluck().all(JSON.stringify(ids)) as string[]) boards.add(board);
  };
  add(BOARDS_OF_TODOS_SQL, todoIds);
  add(BOARDS_MARKED_SQL, sessionIds);
  return [...boards].sort();
}

const SESSIONS_CARRYING_SQL = `
SELECT session_id FROM session_private_marks WHERE department IN (SELECT value FROM json_each(?1))
UNION
SELECT session.id FROM sessions session
  JOIN work_items item ON item.id = session.work_item_id
  JOIN work_items root ON root.id = item.root_id
 WHERE root.department IN (SELECT value FROM json_each(?1))`;

/** The detector asked the other way round: every session carrying something of one of these private boards. */
export function sessionsCarrying(db: DatabaseType, boards: readonly string[]): string[] {
  return boards.length > 0 ? db.prepare(SESSIONS_CARRYING_SQL).pluck().all(JSON.stringify(boards)) as string[] : [];
}
