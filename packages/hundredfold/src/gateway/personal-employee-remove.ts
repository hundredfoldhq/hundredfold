import { initDb } from "../shared/db.js";
import { releaseEmployee } from "../calendar/planner.js";
import { takeOffTodos, workingOn, workingWords } from "./personal-employee-todos.js";
import { ownEmployeeNow, unmakeOwnEmployee } from "./personal-employee-make.js";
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

/** The employee is read again by name here, and must still be theirs: one removed while the request waited is one nobody made. */
export function removeOwnEmployee(host: BoardHost, person: string, name: string): RemovedEmployee {
  const current = ownEmployeeNow(host, person, name);
  if (!current) return { ok: false, status: 404, gone: true };
  const working = workingOn(current.name);
  if (working.length > 0) return { ok: false, status: 409, body: { error: workingWords(current.displayName, working), code: "employee_working", todos: working } };
  const released = takeOffTodos(current.name, person);
  if ("failed" in released) {
    return { ok: false, status: 409, body: { error: `${current.displayName} could not be taken off ${released.failed}, so nothing was changed; try again`, code: "todos_not_released", todos: [released.failed] } };
  }
  // A calendar that named it as the scheduler's employee names none from now on, in the same action: they asked for it to go.
  const calendars = releaseEmployee(initDb(), person, current.name);
  unmakeOwnEmployee(host, current.name, current.department);
  return { ok: true, deleted: current.name, calendars, todos: released.taken };
}
