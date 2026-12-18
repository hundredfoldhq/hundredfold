import { initDb } from "../shared/db.js";
import { releaseEmployee } from "../calendar/planner.js";
import { takeOffTodos, workingOn, workingWords } from "./personal-employee-todos.js";
import { personalEmployeeRowOf, personIsActiveOwner, unreadableEmployeesOf } from "../calendar/privacy/personal-employees.js";
import { ownEmployeeNow, unmakeOwnEmployee, unmakeUnreadableEmployee } from "./personal-employee-make.js";
import { orgRegistry } from "./org-registry.js";
import type { BoardHost } from "./private-boards.js";

/**
 * Remove an employee of a person's (call C88), for the person's own routes alike (an owner's, and a board member's): nothing here knows who asked.
 * One it is working on stops the whole removal; the Todos it holds in backlog or blocked come off it; a calendar that named it names none;
 * then the row and the file go. Its chats stay, and are no longer writable.
 */
export type RemovedEmployee =
  | { ok: true; deleted: string; calendars: unknown; todos: string[] }
  | { ok: false; status: 409; body: Record<string, unknown> }
  | { ok: false; status: 404; gone: true };

/** What a member is told when the file of one of theirs has been moved to another department. */
export const ELSEWHERE_WORDS = "This employee's file was moved out of your department, so it cannot be removed here. Ask an owner to put it back or to remove it.";

/** What an employee whose file cannot be read is called where a word names it: it has no display name any more. */
export const UNREADABLE_EMPLOYEE = "This employee";

/** The row of a board member's own that stands for no employee they can read, and the department its file was made in; undefined for anything else, an owner's included. */
function unreadableRowOf(person: string, name: string): { department: string } | undefined {
  const db = initDb();
  if (personIsActiveOwner(db, person) || !unreadableEmployeesOf(db, person).includes(name)) return undefined;
  const row = personalEmployeeRowOf(db, name);
  return row ? { department: row.department } : undefined;
}

/** The removal both kinds share: stopped by Todos it works on, off the ones it holds in backlog or blocked, off the calendars that name it, then gone. */
function removal(person: string, name: string, displayName: string, unmake: () => void): RemovedEmployee {
  const working = workingOn(name);
  if (working.length > 0) return { ok: false, status: 409, body: { error: workingWords(displayName, working), code: "employee_working", todos: working } };
  const released = takeOffTodos(name, person);
  if ("failed" in released) {
    return { ok: false, status: 409, body: { error: `${displayName} could not be taken off ${released.failed}, so nothing was changed; try again`, code: "todos_not_released", todos: [released.failed] } };
  }
  // A calendar that named it as the scheduler's employee names none from now on, in the same action: they asked for it to go.
  const calendars = releaseEmployee(initDb(), person, name);
  unmake();
  return { ok: true, deleted: name, calendars, todos: released.taken };
}

/**
 * The employee is read again by name here, and must still be theirs: one removed while the request waited is one nobody made. A board member's row
 * whose file cannot be read is theirs to remove as well, and takes its own file with it.
 */
export function removeOwnEmployee(host: BoardHost, person: string, name: string): RemovedEmployee {
  const current = ownEmployeeNow(host, person, name);
  if (current) return removal(person, name, current.displayName, () => unmakeOwnEmployee(host, name, current.department));
  const unreadable = unreadableRowOf(person, name);
  if (!unreadable) return { ok: false, status: 404, gone: true };
  // A file moved out of their department is still on the roster: taking the row away would leave an ordinary employee with their words and
  // no row to hold it, and its file is not theirs to delete. An owner moved it, and an owner has to put it back or remove it.
  if (orgRegistry(host.getConfig()).has(name)) return { ok: false, status: 409, body: { error: ELSEWHERE_WORDS, code: "employee_file_elsewhere" } };
  return removal(person, name, UNREADABLE_EMPLOYEE, () => unmakeUnreadableEmployee(host, name, unreadable.department, person));
}
