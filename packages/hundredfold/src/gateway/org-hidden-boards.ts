import type { Visibility } from "../calendar/privacy/readable.js";
import type { OrgWarning } from "../shared/types.js";

/**
 * What the organisation's routes say of a private board to somebody who is not on it: nothing that names it. Its agents
 * are the company's and stay in the roster, without the department that would name the board.
 */

type Boards = Pick<Visibility, "canReadBoard">;

/** The employee without its department where that is a private board the reader is not on. */
export function withoutHiddenDepartment<T extends { department?: unknown }>(employee: T, boards: Boards | undefined): T {
  return !boards || boards.canReadBoard(employee.department as string | undefined) ? employee : { ...employee, department: "" };
}

/** A cross-department warning spells out both departments in its message, so one that names a hidden board is left out. */
export function withoutHiddenWarnings(warnings: OrgWarning[], departments: Iterable<string>, boards: Boards | undefined): OrgWarning[] {
  if (!boards) return warnings;
  const hidden = [...new Set(departments)].filter((department) => !boards.canReadBoard(department));
  return warnings.filter((warning) => warning.type !== "cross_department" || !hidden.some((department) => warning.message.includes(`(${department})`)));
}

/**
 * Why an agent may not be moved between these departments, as the 409 body, or null. An agent is on its department's
 * board, so a move puts it on that board or takes it off: only somebody on a private board does either.
 */
export function hiddenBoardMoveRefusal(current: string, next: string | undefined, boards: Boards): Record<string, unknown> | null {
  if (next === undefined || next === current || (boards.canReadBoard(current) && boards.canReadBoard(next))) return null;
  return { error: "Only somebody on a private board can move an agent onto it or off it", code: "private_board" };
}
