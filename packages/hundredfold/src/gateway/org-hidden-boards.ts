import type { Visibility } from "../calendar/privacy/readable.js";
import type { OrgWarning } from "../shared/types.js";

/**
 * What the organisation's routes say of a private board to somebody who is not on it: nothing that names it. Its agents
 * are the company's and stay in the roster, without the department that would name the board.
 */

type Boards = Pick<Visibility, "mayBeToldOf">;

/** The employee without its department where that is a private board the reader is not on. */
export function withoutHiddenDepartment<T extends { department?: unknown }>(employee: T, boards: Boards): T {
  return boards.mayBeToldOf(employee.department as string | undefined) ? employee : { ...employee, department: "" };
}

/** A cross-department warning spells out both departments in its message, so one that names a hidden board is left out. */
export function withoutHiddenWarnings(warnings: OrgWarning[], departments: Iterable<string>, boards: Boards): OrgWarning[] {
  const hidden = [...new Set(departments)].filter((department) => !boards.mayBeToldOf(department));
  return warnings.filter((warning) => warning.type !== "cross_department" || !hidden.some((department) => warning.message.includes(`(${department})`)));
}
