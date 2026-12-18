import { employeeStanding, isMemberOwnedEmployee, isPersonalDepartment } from "../calendar/privacy/personal-employees.js";
import { setMemberEmployeeHidden, setPersonaHidden } from "../shared/personal-persona.js";
import { initDb } from "../shared/db.js";
import type { Employee } from "../shared/types.js";
import { setPersonalEmployeeGuard } from "./org-yaml-files.js";

export { NO_PERSONAL_PERSONAS, personaReaderFor, type PersonaReader } from "../calendar/privacy/persona-reader.js";

/**
 * What the organisation's routes do about a person's own employees (spec 013, call C81). Loaded when a route needs it, not
 * with the route's module: it reads the database, which the organisation's own code does not.
 */

/** Called at boot: the organisation's file writer then refuses the file of a person's own employee, whatever asked it to write. */
export function installPersonalEmployeeGuard(): void {
  setPersonalEmployeeGuard((name) => employeeStanding(initDb(), name).kind === "personal");
  setPersonaHidden((name) => employeeStanding(initDb(), name).kind !== "ordinary");
  // A failed read hides it: a name that cannot be judged is not put in front of a turn.
  setMemberEmployeeHidden((name) => {
    try {
      return isMemberOwnedEmployee(initDb(), name);
    } catch {
      return true;
    }
  });
}

/** Whether an employee is in a personal department (a person's own, or a file there that no row backs): a team's bulk change skips it. */
export const isPersonalEmployee = (employee: Employee): boolean => isPersonalDepartment(initDb(), employee.department);

/**
 * What the organisation's route may not do in a personal department: change a person's own employee, which only that
 * person's route does, and move anybody into or out of such a department.
 */
export function personalEmployeeUpdateRefusal(name: string, current: Employee, next: string | undefined): Record<string, unknown> | null {
  const db = initDb();
  const standing = employeeStanding(db, name).kind;
  // A file in a personal department that no row backs is nobody's to change here either, and its answer would carry its persona.
  if (standing !== "ordinary") {
    return { error: `${name} is one of a person's own employees, or sits in a personal department: only that person changes it`, code: "personal_employee" };
  }
  if (next !== undefined && next !== current.department && (isPersonalDepartment(db, next) || isPersonalDepartment(db, current.department))) {
    return { error: "Nobody is moved into or out of a personal department here", code: "personal_department" };
  }
  return null;
}
