import type { Database as DatabaseType } from "better-sqlite3";
import { notifyDispatchScheduleChanged } from "./dispatch-schedule-changes.js";
import { OPERATOR_ASSIGNEE } from "./operator-assignee.js";

/**
 * The person on a personal board is always the board's owner (`board_privacy.personal_owner`). Everything on that board is
 * theirs, so a Todo there has them as its person and nobody changes it.
 *
 * Storage is exactly what `person-write.ts` describes, with one more state it did not need before: on the operator's own
 * board a Todo that no one is waiting on holds the row `@operator` beside no agent (`assignee` null). That row is a label
 * and nothing else. Everything that reads the agent slot (the attention lane, backlog dispatch, quiet-watch, the board
 * walk, the review addressee, `person_changed` hooks) reads `assignee`, which a fill never touches, so a Todo is not put in
 * anyone's queue because the person was filled in. A Todo that does wait on the operator is `assignee = '@operator'` with
 * no row, as it always was, and is read as the operator's already.
 *
 * Imports no store module (the store imports this one) and no calendar module.
 */

/** The personal board a department is, as its owner (`@operator` or `user:<id>`); null for any other board. */
export function personalOwnerOfBoard(db: DatabaseType, department: string | null | undefined): string | null {
  if (!department) return null;
  return (db.prepare("SELECT personal_owner FROM board_privacy WHERE department = ? AND private = 1 AND personal_owner IS NOT NULL").pluck().get(department) as string | undefined) ?? null;
}

/** The owner of the personal board this Todo is on (a sub-Todo is on its root's board), or null when it is on none. */
export function personalOwnerOfTodo(db: DatabaseType, todoId: string): string | null {
  return (db.prepare(
    `SELECT privacy.personal_owner FROM work_items item
       JOIN work_items root ON root.id = item.root_id
       JOIN board_privacy privacy ON privacy.department = root.department AND privacy.private = 1
      WHERE item.id = ? AND privacy.personal_owner IS NOT NULL`,
  ).pluck().get(todoId) as string | undefined) ?? null;
}

/** The person as every reader sees it: the stored row, else the operator when the agent slot is. */
function personOf(db: DatabaseType, todoId: string): string | null {
  const row = db.prepare(
    `SELECT COALESCE((SELECT tp.person FROM todo_people tp WHERE tp.todo_id = work_items.id),
                     CASE WHEN assignee = '${OPERATOR_ASSIGNEE}' THEN '${OPERATOR_ASSIGNEE}' END) AS person
       FROM work_items WHERE id = ?`,
  ).pluck().get(todoId) as string | null | undefined;
  return row ?? null;
}

const CLOSED_SQL = "('done', 'cancelled')";

export interface FillOptions {
  /** Who is recorded as having set the row (`todo_people.set_by`). */
  setBy: string;
  /** Leave closed Todos as they are (the upgrade and a tree that moves). A Todo made closed is not a case: it is filled. */
  skipClosed?: boolean;
  /**
   * A Todo whose row changed gets a new version, so a client holding the old one reads it again. Off for the upgrade (it
   * is not an edit) and for a Todo the same write has already advanced.
   */
  bumpVersion?: boolean;
  /** The Todo the write itself already advanced. */
  except?: string;
}

/**
 * Make these Todos' person the owner of the personal board each is on. Writes the `todo_people` row only: no event, no
 * version, no `updated_at`, so nothing that follows events (board hooks, calendar runs, repairs) hears of it, and the
 * attention lane is not touched because `assignee` is not. Returns the Todos whose row changed. Idempotent.
 *
 * The operator as the owner is a row beside any agent, or none when `assignee` is already `@operator` (that already reads
 * as them, and a user's row beside it, left from before the Todo moved here, goes). A user as the owner is a row.
 */
export function fillBoardPerson(db: DatabaseType, todoIds: readonly string[], opts: FillOptions): string[] {
  const filled: string[] = [];
  let calendarMoved = false;
  const now = new Date().toISOString();
  for (const id of todoIds) {
    const result = fillOne(db, id, opts, now);
    if (!result) continue;
    calendarMoved ||= result.calendarMoved;
    filled.push(id);
  }
  if (calendarMoved) notifyDispatchScheduleChanged();
  return filled;
}

/** What one Todo of {@link fillBoardPerson} needs: the board's owner, the Todo's agent slot and the person it has now. */
interface FillNeed {
  owner: string;
  assignee: string | null;
  current: string | null;
}

/** Undefined when the Todo is not on a personal board, is left alone as closed, or already has the owner as its person. */
function fillNeed(db: DatabaseType, id: string, skipClosed: boolean | undefined): FillNeed | undefined {
  const owner = personalOwnerOfTodo(db, id);
  if (owner === null) return undefined;
  const row = db.prepare("SELECT assignee, status FROM work_items WHERE id = ?").get(id) as { assignee: string | null; status: string } | undefined;
  if (!row || (skipClosed && (row.status === "done" || row.status === "cancelled"))) return undefined;
  const current = personOf(db, id);
  return current === owner ? undefined : { owner, assignee: row.assignee, current };
}

/** One Todo of {@link fillBoardPerson}: undefined when it needs nothing, else whether its calendar moved with it. */
function fillOne(db: DatabaseType, id: string, opts: FillOptions, now: string): { calendarMoved: boolean } | undefined {
  const need = fillNeed(db, id, opts.skipClosed);
  if (!need) return undefined;
  const { owner, assignee, current } = need;
  if (owner === OPERATOR_ASSIGNEE && assignee === OPERATOR_ASSIGNEE) {
    db.prepare("DELETE FROM todo_people WHERE todo_id = ?").run(id);
  } else {
    db.prepare(
      `INSERT INTO todo_people (todo_id, person, set_by, set_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(todo_id) DO UPDATE SET person = excluded.person, set_by = excluded.set_by, set_at = excluded.set_at`,
    ).run(id, owner, opts.setBy, now);
  }
  if (opts.bumpVersion && id !== opts.except) db.prepare("UPDATE work_items SET updated_at = ?, version = version + 1 WHERE id = ?").run(now, id);
  // The calendar a Todo is on follows its person, and the operator's is the default one: only another person moves it.
  return { calendarMoved: owner !== OPERATOR_ASSIGNEE || current !== null };
}

/** Every Todo in the tree under this root, the root included. */
export function treeOf(db: DatabaseType, rootId: string): string[] {
  return db.prepare("SELECT id FROM work_items WHERE root_id = ?").pluck().all(rootId) as string[];
}

/** The Todos on any personal board that have not got its owner as their person, closed ones left out. */
export function todosMissingBoardPerson(db: DatabaseType): string[] {
  return db.prepare(
    `SELECT item.id FROM work_items item
       JOIN work_items root ON root.id = item.root_id
       JOIN board_privacy privacy ON privacy.department = root.department AND privacy.private = 1 AND privacy.personal_owner IS NOT NULL
      WHERE item.status NOT IN ${CLOSED_SQL}
        AND COALESCE((SELECT tp.person FROM todo_people tp WHERE tp.todo_id = item.id),
                     CASE WHEN item.assignee = '${OPERATOR_ASSIGNEE}' THEN '${OPERATOR_ASSIGNEE}' END) IS NOT privacy.personal_owner`,
  ).pluck().all() as string[];
}

const BACKFILL_KEY = "personal_board_person_filled";

/**
 * Once per database, give every open Todo on a personal board its owner as the person. Marked in `meta` and idempotent
 * either way: a second call does nothing, and calling {@link fillBoardPerson} again on the same Todos changes nothing.
 * Nothing is deleted except the redundant row of a Todo that waits on the operator (see `fillBoardPerson`), and no closed
 * Todo is touched. Needs `meta`, `work_items`, `todo_people` and `board_privacy` to exist.
 */
export function fillPersonalBoardsOnce(db: DatabaseType): string[] {
  if (db.prepare("SELECT 1 FROM meta WHERE key = ?").get(BACKFILL_KEY)) return [];
  const filled = fillBoardPerson(db, todosMissingBoardPerson(db), { setBy: "personal-board", skipClosed: true });
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(BACKFILL_KEY, new Date().toISOString());
  return filled;
}

/** A person edit the personal board forbids, as the API and the store word it. */
export class PersonalBoardPersonError extends Error {
  readonly code = "todo_person_fixed_on_personal_board";
  constructor(readonly owner: string) {
    super("The person on a personal board is always the board's owner, so it cannot be changed or removed");
    this.name = "PersonalBoardPersonError";
  }
}

/**
 * The owner of the personal board the Todo is on once an edit lands: its root's own department when the same edit moves
 * it, else the board it is on now.
 */
export function landingOwner(
  db: DatabaseType,
  item: { id: string; rootId: string },
  department?: string | null,
): string | null {
  return item.rootId === item.id && department !== undefined ? personalOwnerOfBoard(db, department) : personalOwnerOfTodo(db, item.id);
}

/**
 * Why this edit of the person is refused, or undefined. Sending the owner again is not a change; a Todo that is going off
 * the personal board is judged by the board it lands on, so a move and a new person go together.
 */
export function boardPersonRefusal(
  db: DatabaseType,
  item: { id: string; rootId: string },
  edit: { humanAssignee?: string | null; department?: string | null },
): PersonalBoardPersonError | undefined {
  if (edit.humanAssignee === undefined) return undefined;
  const landing = landingOwner(db, item, edit.department);
  return landing !== null && edit.humanAssignee !== landing ? new PersonalBoardPersonError(landing) : undefined;
}
