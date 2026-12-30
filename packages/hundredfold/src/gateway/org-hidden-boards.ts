import type { Visibility } from "../calendar/privacy/readable.js";
import type { OrgWarning } from "../shared/types.js";

/**
 * What the organisation's routes say of a private board to somebody who is not on it: nothing that names it. Its agents
 * are the company's and stay in the roster, without the department that would name the board.
 */

type Boards = Pick<Visibility, "mayBeToldOf">;

/** The employee without its department where that is a private board the reader is not on. */
export function withoutHiddenDepartment<T extends { department?: unknown }>(employee: T, boards: Boards | undefined): T {
  return !boards || boards.mayBeToldOf(employee.department as string | undefined) ? employee : { ...employee, department: "" };
}

/** A cross-department warning spells out both departments in its message, so one that names a hidden board is left out. */
export function withoutHiddenWarnings(warnings: OrgWarning[], departments: Iterable<string>, boards: Boards | undefined): OrgWarning[] {
  if (!boards) return warnings;
  const hidden = [...new Set(departments)].filter((department) => !boards.mayBeToldOf(department));
  return warnings.filter((warning) => warning.type !== "cross_department" || !hidden.some((department) => warning.message.includes(`(${department})`)));
}

/** A refusal of a change to an agent, without the name of its department where that is a hidden board. */
export function withoutHiddenName(refusal: Record<string, unknown> | null, department: string, boards: Boards): Record<string, unknown> | null {
  if (!refusal || boards.mayBeToldOf(department)) return refusal;
  const error = String(refusal.error).replaceAll(`non-open department "${department}"`, "a department that is not open");
  return { ...refusal, error: error.includes(`"${department}"`) ? "This change is not allowed in the agent's department" : error };
}
