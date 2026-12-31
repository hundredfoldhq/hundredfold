import type { Database as DatabaseType } from "better-sqlite3";
import { NOBODY_BEHIND, NOTE_NOBODY } from "../calendar/privacy/session-people.js";
import { personalEmployeePerson, personalSlots, personIsActiveMember, personIsActiveOwner } from "../calendar/privacy/personal-employees.js";
import { ownerStanding, seriesProblem } from "../calendar/series-access.js";
import { startsEmployee } from "../calendar/series-start.js";
import { readSeries, type Series } from "../calendar/series.js";
import { boardOfTodo } from "../work-items/board-of.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import type { WorkItem } from "../work-items/store.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { orgRegistry } from "./org-registry.js";
import { ownEmployeeRefusal } from "./member-start.js";
import { startRefusal, type StartTodoDispatcherOptions } from "./todo-dispatch.js";

/**
 * What is judged when a repeating Todo's dispatch comes due (call C89). It is judged then and not only when the series was
 * saved, because everything it rests on can change in between: the series, the employee, the employee's department, the
 * person and the Todo. The first thing that fails is the reason, and the Todo is then left as it was made with that reason on
 * it, once: the dispatch is claimed before it is judged, so a refusal is never tried again.
 */

/** Why the employee of this Todo is not started now, or undefined when it may be. `seriesId` is the series that armed it. */
export function seriesStartRefusal(db: DatabaseType, config: HundredfoldConfig, item: WorkItem, seriesId: string): string | undefined {
  const series = readSeries(db, seriesId);
  const gone = seriesGone(series);
  if (gone || !series) return gone;
  const employee = item.assignee && item.assignee !== OPERATOR_ASSIGNEE ? item.assignee : undefined;
  if (!employee) return "the Todo names no agent to start";
  return employeeRefusal(db, config, series, employee) ?? seriesProblem(db, series)?.message ?? startRefusalOf(db, config, item, series, employee);
}

/** Whatever a person pressing Dispatch is held to, then the member's allowance: the checks that come once the series and its employee stand. */
function startRefusalOf(db: DatabaseType, config: HundredfoldConfig, item: WorkItem, series: Series, employee: string): string | undefined {
  const moved = todoRefusal(db, series, item, employee);
  if (moved) return moved;
  // A personal board takes only its own department's employees, and a personal employee is reached on its person's own board by a repeating Todo and nowhere else.
  return startRefusal(item, { kind: "hook", series: series.owner })?.message ?? allowanceRefusal(db, config, series, employee);
}

/**
 * A board member's own employee runs on the member's allowance, as it does when the member presses Start: no limit left, assistants off, a model or
 * an engine that cannot take the turn. The words are the ones their chat says. Nobody else's is asked: an owner's own employees have no allowance.
 */
function allowanceRefusal(db: DatabaseType, config: HundredfoldConfig, series: Series, employee: string): string | undefined {
  return personIsActiveMember(db, series.owner) ? ownEmployeeRefusal(db, config, series.owner, employee)?.body.error : undefined;
}

/** Why the series itself starts nobody now, or undefined when it still starts its employee. */
function seriesGone(series: Series | undefined): string | undefined {
  if (!series || series.endedAt !== null) return "its repeating Todo has been deleted";
  if (series.paused) return "its repeating Todo is paused";
  if (!startsEmployee(series.template)) return "its repeating Todo no longer starts an agent";
  return undefined;
}

/**
 * Why this Todo is no longer one the series' person may start for: it was moved to a board they may not write on (the root's, for a
 * sub-Todo), or its employee is another person's own. Judged against where the Todo is now, as a hand-armed dispatch is, and it names
 * no board: the reason is read by anyone who reads the Todo.
 */
function todoRefusal(db: DatabaseType, series: Series, item: WorkItem, employee: string): string | undefined {
  const board = boardOfTodo(item);
  const mayWrite = board === null ? series.owner === OPERATOR_ASSIGNEE : ownerStanding(db, series.owner, board) === "write";
  if (!mayWrite) return "its repeating Todo's person may no longer write to the board this Todo is on";
  const person = personalEmployeePerson(db, employee);
  if (person !== undefined && !personalSlots(db, series.owner).includes(person)) return `"${employee}" is not its repeating Todo's person's own agent`;
  return undefined;
}

/** Why this employee may not be started for this series' person, or undefined when it may. */
function employeeRefusal(db: DatabaseType, config: HundredfoldConfig, series: Series, employee: string): string | undefined {
  if (!orgRegistry(config).get(employee)) return `"${employee}" is no longer in the roster`;
  // A board member's calendar starts only that member's own employee (held, as every session of theirs is), whoever named another.
  if (!personIsActiveOwner(db, series.owner) && personalEmployeePerson(db, employee) !== series.owner) {
    return "its calendar is a board member's, whose repeating Todos start only that member's own agent";
  }
  return undefined;
}

/** How the Dispatcher is started for a repeating Todo: acting for nobody, as every start by a schedule does. */
export function seriesStartOptions(armedBy: string, scheduled: string, owner: string, emitProjectionEvent: StartTodoDispatcherOptions["emitProjectionEvent"]): StartTodoDispatcherOptions {
  return {
    actor: armedBy,
    behind: NOBODY_BEHIND,
    // The series' writers are the Todo's, which the Dispatcher's brief quotes.
    noteBehind: NOTE_NOBODY,
    by: { kind: "hook", series: owner },
    promptSuffix: `This start was scheduled for ${scheduled}, by the repeating Todo this one was made by.`,
    emitProjectionEvent,
  };
}
