import { employeeStanding, isPersonalDepartment, personalSlots } from "../calendar/privacy/personal-employees.js";
import { initDb } from "../shared/db.js";
import type { Employee } from "../shared/types.js";
import { setPersonalEmployeeGuard } from "./org-yaml-files.js";

/**
 * What the organisation's routes do about a person's own employees (spec 013, call C81). Loaded when a route needs it, not
 * with the route's module: it reads the database, which the organisation's own code does not.
 */

/**
 * Whether the reader may read this employee's persona, and the role made from it. Everybody may, except for a person's own
 * employee: its persona can say private things, so it is the person's alone. Others see its name, display name and engine.
 */
export type PersonaReader = (employee: string) => boolean;

/** Called at boot: the organisation's file writer then refuses the file of a person's own employee, whatever asked it to write. */
export function installPersonalEmployeeGuard(): void {
  setPersonalEmployeeGuard((name) => employeeStanding(initDb(), name).kind === "personal");
}

/** What a caller with no person behind it reads: no personal employee's persona. */
export const NO_PERSONAL_PERSONAS: PersonaReader = (employee) => employeeStanding(initDb(), employee).kind === "ordinary";

/** The personas a person under these slots may read: everybody's ordinary ones, and their own employees'. */
export function personaReaderFor(slots: readonly string[] | undefined): PersonaReader {
  return (employee) => {
    const db = initDb();
    const standing = employeeStanding(db, employee);
    if (standing.kind === "ordinary") return true;
    return standing.kind === "personal" && !!slots && personalSlots(db, standing.person).some((slot) => slots.includes(slot));
  };
}

/** Whether an employee is in a personal department (a person's own, or a file there that no row backs): a team's bulk change skips it. */
export const isPersonalEmployee = (employee: Employee): boolean => isPersonalDepartment(initDb(), employee.department);

/**
 * What the organisation's route may not do in a personal department: change a person's own employee, which only that
 * person's route does, and move anybody into or out of such a department.
 */
export function personalEmployeeUpdateRefusal(name: string, current: Employee, next: string | undefined): Record<string, unknown> | null {
  const db = initDb();
  if (employeeStanding(db, name).kind === "personal") {
    return { error: `${name} is one of a person's own employees: only that person changes it`, code: "personal_employee" };
  }
  if (next !== undefined && next !== current.department && (isPersonalDepartment(db, next) || isPersonalDepartment(db, current.department))) {
    return { error: "Nobody is moved into or out of a personal department here", code: "personal_department" };
  }
  return null;
}
