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
  return todo.personalBoard === true ? open.filter((employee) => todo.department !== null && employee.department === todo.department) : open
}

/** What the list says when a personal board has no employee of its own to offer. */
export const NONE_OF_YOUR_OWN = "You have no employees yet. Add one under Employees on your personal board."
