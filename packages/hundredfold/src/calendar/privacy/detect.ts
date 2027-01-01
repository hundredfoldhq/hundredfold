import type { Database as DatabaseType } from "better-sqlite3";
import { memberIdOf } from "../../work-items/member-identity.js";
import { calendarOfReply, givesWords } from "./calendar-words.js";
import { boardsHeldBack, markedBoards, markedNotes, notesHandedOn, sessionsMarked } from "./marks.js";
import { isPrivateBoard } from "./private-board.js";
import { boardsOfTodos } from "./todo-boards.js";

/**
 * The one private-content detector. Given what a response carries, it names the private boards in it. Reading rules,
 * the private-board notice and the session marks all ask here, so what counts as private is decided in one place.
 * Beside the boards it names the notes (specs/025-notes-canvas, P8), which only chats carry: no Todo does.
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
  /** Calendars whose events are named, or a member's whose words are given: content of the owner's personal board. */
  eventsOf?: Iterable<string>;
  /**
   * Sessions whose own words are handed on (a delegator's brief): what they read is not carried by their words as such. A
   * person's own employee's own board is its person's to speak of, so it is not carried; every other board it holds is.
   */
  speaking?: Iterable<string>;
  /** Boards whose content it carries without naming a Todo: a repeating Todo's title and notes. */
  boards?: Iterable<string>;
}

type Row = Record<string, unknown> | null | undefined;

const some = (rows: unknown, holds: (row: Row) => boolean): boolean => Array.isArray(rows) && rows.some((row) => holds(row as Row));

/** Whether a reply names external events, as they are or in a listed change, and not their times only. */
const namesEvents = ({ external, changes }: Record<string, unknown>): boolean =>
  some(external, (event) => event?.title !== undefined) || some(changes, (change) => change?.entity === "event");

/**
 * The calendar a reply carries private content of: anyone's whose external events it names, and a member's whose words
 * it gives, since those may be what a session was told on the member's personal board (plan call C44).
 */
export function calendarsNamedIn(db: DatabaseType, body: unknown): string[] {
  const reply = (body ?? {}) as Record<string, unknown>;
  const owner = calendarOfReply(reply);
  if (owner === undefined) return [];
  return namesEvents(reply) || (memberIdOf(owner) !== undefined && givesWords(db, owner, reply)) ? [owner] : [];
}

interface Named { type?: unknown; id?: unknown; seriesId?: unknown; title?: unknown; private?: unknown }

/**
 * A repeat named with no board beside it: by an order (`EndRef`, calendar/orders/view.ts), or by its id and title, as a
 * calendar lists what is held and the days to come. A withheld one has no title and says `private`.
 */
function collectNamedRepeats(value: unknown, found: Set<string>): void {
  if (!value || typeof value !== "object") return;
  const { type, id, seriesId, title, private: withheld } = value as Named;
  if (type === "series" && typeof id === "string") found.add(id);
  if (typeof seriesId === "string" && typeof title === "string" && title !== "" && withheld !== true) found.add(seriesId);
  for (const entry of Object.values(value)) collectNamedRepeats(entry, found);
}

function namedRepeatBoards(db: DatabaseType, body: unknown): string[] {
  const ids = new Set<string>();
  collectNamedRepeats(body, ids);
  if (ids.size === 0) return [];
  return db.prepare("SELECT board FROM calendar_series WHERE id IN (SELECT value FROM json_each(?))").pluck().all(JSON.stringify([...ids])) as string[];
}

/**
 * The boards of the repeating Todos a reply carries: its `series`, what a listed change to one was before and after, and
 * those named elsewhere in it.
 */
export function seriesBoardsIn(db: DatabaseType, body: unknown): string[] {
  const { series, changes } = (body ?? {}) as { series?: unknown; changes?: unknown };
  const changed = (Array.isArray(changes) ? changes : []) as Array<{ entity?: unknown; before?: unknown; after?: unknown } | null>;
  const images = [series, ...changed.flatMap((change) => (change?.entity === "series" ? [change.before, change.after] : []))].flat() as Array<{ board?: unknown } | null | undefined>;
  const carried = images.flatMap((image) => (typeof image?.board === "string" ? [image.board] : []));
  return [...carried, ...namedRepeatBoards(db, body)];
}

const PROJECT_ID = /^prj_[0-9a-f]{12}$/;

interface NamedProjects { ids: string[]; refs: string[] }

function collectProjectText(value: string, key: string, found: NamedProjects): void {
  if (PROJECT_ID.test(value)) found.ids.push(value);
  else if (key === "ref") found.refs.push(value);
}

/** The projects a reply names: an id anywhere, or the `ref` of a row under `project` or `projects`. */
function collectProjects(value: unknown, key: string, found: NamedProjects): void {
  if (typeof value === "string") return collectProjectText(value, key, found);
  if (!value || typeof value !== "object") return;
  const row = key === "project" || key === "projects";
  for (const [name, entry] of Object.entries(value)) {
    // An array's entries are rows as its own key has it; a `ref` anywhere else is not a project's.
    const under = Array.isArray(value) ? key : name === "ref" && !row ? "" : name;
    collectProjects(entry, under, found);
  }
}

/**
 * The departments of the projects a reply names (specs/018-todo-projects, FR-042): a project's name, description and
 * existence are its department's private content, whether or not the reply names a Todo.
 */
export function projectBoardsIn(db: DatabaseType, body: unknown): string[] {
  const found = { ids: [] as string[], refs: [] as string[] };
  collectProjects(body, "", found);
  if (found.ids.length + found.refs.length === 0) return [];
  return db.prepare(
    `SELECT DISTINCT department FROM projects WHERE id IN (SELECT value FROM json_each(?)) OR department || ':' || slug IN (SELECT value FROM json_each(?))`,
  ).pluck().all(JSON.stringify(found.ids), JSON.stringify(found.refs)) as string[];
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

/**
 * What the words of these sessions carry: the boards each holds its writes back for. That already counts the Todo it is linked to
 * (`boardsOfSession`), and leaves out a person's own employee's own board while it holds nothing else.
 */
function spokenBoards(db: DatabaseType, sessionIds: Iterable<string>): string[] {
  return [...sessionIds].flatMap((id) => boardsHeldBack(db, id));
}

/** The private boards this content carries, sorted. */
export function privateBoardsCarried(db: DatabaseType, content: CarriedContent): string[] {
  const sessions = [...content.sessions ?? []];
  const todoIds = [...carriedTodoIds({ ...content, sessions })];
  const sessionIds = sessions.flatMap((session) => (session.id ? [session.id] : []));
  const personal = [...content.eventsOf ?? []].flatMap((owner) =>
    db.prepare("SELECT department FROM board_privacy WHERE private = 1 AND personal_owner = ?").pluck().all(owner) as string[]);
  const named = [...content.boards ?? []].filter((board) => isPrivateBoard(db, board));
  return [...new Set([...boardsOfTodos(db, todoIds), ...markedBoards(db, sessionIds), ...spokenBoards(db, content.speaking ?? []), ...personal, ...named])].sort();
}

/** The notes this content carries: those its chats are marked with, and those the speaking ones hand on. */
export function notesCarried(db: DatabaseType, content: CarriedContent): string[] {
  const sessionIds = [...content.sessions ?? []].flatMap((session) => (session.id ? [session.id] : []));
  const spoken = [...content.speaking ?? []].flatMap((id) => notesHandedOn(db, id));
  return [...new Set([...markedNotes(db, sessionIds), ...spoken])].sort();
}

const SESSIONS_LINKED_SQL = `
SELECT session.id FROM sessions session
  JOIN work_items item ON item.id = session.work_item_id
  JOIN work_items root ON root.id = item.root_id
 WHERE root.department IN (SELECT value FROM json_each(?))`;

/** The detector asked the other way round: every session carrying something of one of these private boards. */
export function sessionsCarrying(db: DatabaseType, boards: readonly string[]): string[] {
  if (boards.length === 0) return [];
  const linked = db.prepare(SESSIONS_LINKED_SQL).pluck().all(JSON.stringify(boards)) as string[];
  return [...new Set([...sessionsMarked(db, boards), ...linked])];
}
