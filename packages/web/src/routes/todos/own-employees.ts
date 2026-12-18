import type { Employee } from "@/lib/api"

/* Whom a Todo may be given to. A Todo on a personal board takes the employees of that board's department, which are its
 * person's own, and nobody else, by any route; every other Todo takes any employee that is not a system one. */

/** The Todo as far as who may take it goes: where it sits, and whether that is a personal board. */
export interface OfferedTo {
  department: string | null
  personalBoard?: true
}

export function offeredEmployees<T extends Pick<Employee, "department" | "system">>(employees: readonly T[], todo: OfferedTo): T[] {
  const open = employees.filter((employee) => !employee.system)
  if (todo.personalBoard !== true) return open
  // A member's own employees are listed under their personal board's department (the member source files them there), so the
  // same rule serves both: the board's own and nobody else, whoever asks.
  return open.filter((employee) => todo.department !== null && employee.department === todo.department)
}

/** Whether `name` is one of the employees a Todo on a personal board may be given to: the board's own, not one "Added before". */
export function isOwnEmployee(employees: readonly Pick<Employee, "name" | "department">[], todo: OfferedTo, name: string): boolean {
  return todo.personalBoard === true && todo.department !== null && employees.some((employee) => employee.name === name && employee.department === todo.department)
}

/** Whether a member may give this Todo, take it off, or start it: it is on their personal board, and whoever holds it (if anyone) is
 *  one of their own, and it is not in progress. An employee "Added before" holds it as the company's: the gateway lets a member only comment there, so the
 *  screen offers none of it. The operator is always offered what the gateway then decides. */
export function mayGive(employees: readonly Pick<Employee, "name" | "department">[], todo: OfferedTo & { assignee?: string | null; status?: string }, viewer: "operator" | "member"): boolean {
  if (viewer === "operator") return true
  // While it is in progress the gateway refuses both giving and taking off (put it back to To do first, which the member can do once nothing
  // runs on it), so neither is offered on the screen.
  return todo.status !== "executing" && heldByNoCompanyEmployee(employees, todo)
}

/** Whether nobody, or one of the person's own employees, holds a Todo on their personal board: where a member does anything by hand with it.
 *  An employee "Added before" holds it as the company's, and the gateway lets a member only comment there. `@operator` in the slot is the marker for a Todo waiting on the operator, not an employee. */
export function heldByNoCompanyEmployee(employees: readonly Pick<Employee, "name" | "department">[], todo: OfferedTo & { assignee?: string | null }): boolean {
  if (todo.personalBoard !== true) return false
  return !todo.assignee || todo.assignee === "@operator" || isOwnEmployee(employees, todo, todo.assignee)
}

/** What the list says when a personal board has no employee of its own to offer. */
export const noneOfYourOwn = (viewer: "operator" | "member" = "operator"): string =>
  (viewer === "member" ? "You have no employees of your own yet. Add one under Employees." : "You have no employees yet. Add one under Employees on your personal board.")
