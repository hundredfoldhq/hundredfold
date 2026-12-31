import type { Database as DatabaseType } from "better-sqlite3";
import { departmentRecord } from "../gateway/department-registry.js";
import { isPersonalBoard } from "./privacy/private-board.js";
import type { Visibility } from "./privacy/readable.js";
import { projectsNamed, seriesProjectsNamed, type CalendarProject } from "./project-names.js";
import { SERIES_BOARD_SQL } from "./series-schema.js";

/**
 * Which colour is which board (plan call C98). Nothing is stored: a personal board is violet, and the others take a hue
 * in the order they were made, so adding a board never recolours another. It is worked out over every board there is, so
 * that two people see one board in one colour whatever else each may read, and it is told only of what the reply already
 * names: this runs on the narrowed reply (privacy/calendar-replies.ts), and a thing with no Todo or title there gets none.
 * Reading a thing is not being told its board (`mayNameBoard`): a board member reads a Todo they filed after it has moved
 * to a board they do not hold, and is not told which.
 */

/** The personal hue. The others are 1 to `SHARED_HUES`, and then begin again (`--board-N` in the app's globals.css). */
export const PERSONAL_HUE = 0;
export const SHARED_HUES = 5;

export interface BoardHue {
  slug: string;
  displayName: string | null;
  hue: number;
  personal?: true;
}

/** Every shared board in the order it was made. An archived one keeps its row, and so its place. */
const SHARED_BOARDS_SQL = `
  SELECT slug FROM departments
   WHERE slug NOT IN (SELECT department FROM board_privacy WHERE personal_owner IS NOT NULL)
   ORDER BY created_at, slug`;

/** The hue of each board, as everyone sees it. A board that has held no Todo yet is the next one made. */
export function boardHues(db: DatabaseType): (slug: string) => number {
  const made = db.prepare(SHARED_BOARDS_SQL).pluck().all() as string[];
  const place = new Map(made.map((slug, index) => [slug, index]));
  return (slug) => (isPersonalBoard(db, slug) ? PERSONAL_HUE : 1 + (place.get(slug) ?? made.length) % SHARED_HUES);
}

/** The board of each of these Todos. A sub-Todo is on its root's. */
const BOARD_OF_TODOS_SQL = `
  SELECT item.id AS id, root.department AS board FROM work_items item JOIN work_items root ON root.id = item.root_id
   WHERE root.department IS NOT NULL AND item.id IN (SELECT value FROM json_each(?))`;

const BOARD_OF_SERIES_SQL = `SELECT id, ${SERIES_BOARD_SQL} AS board FROM calendar_series WHERE id IN (SELECT value FROM json_each(?))`;

const boardsBy = (db: DatabaseType, sql: string, ids: Iterable<string>): Map<string, string> =>
  new Map((db.prepare(sql).all(JSON.stringify([...new Set(ids)])) as Array<{ id: string; board: string }>).map(({ id, board }) => [id, board]));

interface Preview { seriesId: string; private: boolean }

interface Reply {
  blocks: object[];
  deadlines: object[];
  overdue: object[];
  starts: object[];
  unscheduled: object[];
  atRisk: object[];
  changedSinceSeen: object[];
  previews: Preview[];
}

/** The Todo a row is about; none on one whose reader may not read it. */
const todoOf = (row: object): string | undefined => (row as { todoId?: string }).todoId;

/** The repeat an At risk row is about, which names no Todo: a held one. Its board is the repeat's, as a preview's is. */
const repeatOf = (row: object): string | undefined => (todoOf(row) === undefined ? (row as { seriesId?: string }).seriesId : undefined);

/**
 * The reply, with the board of each thing it names and the project on it (project-names.ts), and once for each of those
 * boards what it is called and its hue.
 */
export function withBoards<T extends Reply>(db: DatabaseType, visibility: Visibility, reply: T) {
  const lists = [reply.blocks, reply.deadlines, reply.overdue, reply.starts, reply.unscheduled, reply.atRisk, reply.changedSinceSeen];
  const ofTodo = boardsBy(db, BOARD_OF_TODOS_SQL, lists.flat().flatMap((row) => todoOf(row) ?? []));
  const ofSeries = boardsBy(db, BOARD_OF_SERIES_SQL, [
    ...reply.previews.flatMap((preview) => (preview.private ? [] : preview.seriesId)), ...reply.atRisk.flatMap((row) => repeatOf(row) ?? []),
  ]);
  const projectOf = projectsNamed(visibility, ofTodo.keys());
  const comingProjectOf = seriesProjectsNamed(db, visibility, ofSeries.keys());
  const named = new Set<string>();
  const onBoard = (row: object, board: string | undefined, project: CalendarProject | undefined): object => {
    if (board === undefined || !visibility.mayNameBoard(board)) return row;
    named.add(board);
    return { ...row, board, ...(project ? { project } : {}) };
  };
  const todos = (rows: object[]) => rows.map((row) => onBoard(row, ofTodo.get(todoOf(row) ?? ""), projectOf.get(todoOf(row) ?? "")));
  const risk = (row: object): object => {
    const repeat = repeatOf(row);
    return repeat === undefined ? todos([row])[0]! : onBoard(row, ofSeries.get(repeat), comingProjectOf.get(repeat));
  };
  const hued = {
    blocks: todos(reply.blocks), deadlines: todos(reply.deadlines), overdue: todos(reply.overdue), starts: todos(reply.starts), unscheduled: todos(reply.unscheduled), atRisk: reply.atRisk.map(risk),
    changedSinceSeen: todos(reply.changedSinceSeen),
    previews: reply.previews.map((preview) => onBoard(preview, ofSeries.get(preview.seriesId), comingProjectOf.get(preview.seriesId))),
  };
  return { ...reply, ...hued, boards: describe(db, [...named]) };
}

/** The board a Todo is on and its hue, or null for one on none, or on one not named to this reader. */
export function boardOfTodo(db: DatabaseType, visibility: Visibility, todoId: string): BoardHue | null {
  const board = boardsBy(db, BOARD_OF_TODOS_SQL, [todoId]).get(todoId);
  return board === undefined || !visibility.mayNameBoard(board) ? null : describe(db, [board])[0]!;
}

/** What each of these Todos' board is called to this reader; a Todo on none, or on one not named to them, is left out. */
export function boardNamesOfTodos(db: DatabaseType, visibility: Visibility, todoIds: readonly string[]): Map<string, string> {
  return new Map([...boardsBy(db, BOARD_OF_TODOS_SQL, todoIds)]
    .filter(([, slug]) => visibility.mayNameBoard(slug))
    .map(([id, slug]) => [id, departmentRecord(slug).definition?.displayName ?? slug]));
}

/** The boards, in the order they were made, the personal one last, as the key lists them. */
function describe(db: DatabaseType, slugs: string[]): BoardHue[] {
  const hueOf = boardHues(db);
  const made = new Map((db.prepare(SHARED_BOARDS_SQL).pluck().all() as string[]).map((slug, index) => [slug, index]));
  const rank = (slug: string) => (hueOf(slug) === PERSONAL_HUE ? Infinity : made.get(slug) ?? made.size);
  return slugs.sort((a, b) => (rank(a) === rank(b) ? a.localeCompare(b) : rank(a) - rank(b))).map((slug) => ({
    slug, displayName: departmentRecord(slug).definition?.displayName ?? null, hue: hueOf(slug),
    ...(hueOf(slug) === PERSONAL_HUE ? { personal: true as const } : {}),
  }));
}
