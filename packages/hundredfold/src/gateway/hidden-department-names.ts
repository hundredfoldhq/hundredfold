import type { ServerResponse } from "node:http";
import type { Visibility } from "../calendar/privacy/readable.js";
import type { ParsedRoute, ResWithEncoding } from "./route-helpers.js";

/**
 * A row somebody may read can still sit in a department whose board they may not: a sub-task moved off a private board onto
 * an open one keeps its own department, and a chat keeps the one it is bound to. The row is answered as one that is in no
 * department of its own, as a board member's is (accounts/member-serialise.ts). Only the replies about Todos, chats and the
 * logs of them: a setting that names a department is read back to be saved, and one blanked here would be lost.
 */
const ROUTES = ["work-items", "search", "sessions", "calendar", "sprints", "decisions", "delegations", "auto-dispatch", "board-walk", "hooks/runs", "work-grants"]
  .map((name) => `/api/${name}`);
const DEPARTMENT_KEYS = new Set(["department", "fromDepartment", "rootDepartment", "scopeDepartment"]);

const isPlain = (value: object): value is Record<string, unknown> => {
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

/** `value` without the hidden slugs its department fields name; the same object where it names none. */
export function withoutDepartments(value: unknown, hidden: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => withoutDepartments(item, hidden));
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  return value && typeof value === "object" && isPlain(value) ? fieldsWithout(value, hidden) : value;
}

function fieldsWithout(row: Record<string, unknown>, hidden: ReadonlySet<string>): Record<string, unknown> {
  const isHidden = (key: string, child: unknown) => DEPARTMENT_KEYS.has(key) && typeof child === "string" && hidden.has(child);
  const changed = Object.entries(row).flatMap(([key, child]) => {
    const told = isHidden(key, child) ? null : withoutDepartments(child, hidden);
    return told === child ? [] : [[key, told] as const];
  });
  return changed.length > 0 ? { ...row, ...Object.fromEntries(changed) } : row;
}

export function hideDepartmentNames(res: ServerResponse, route: ParsedRoute, visibility: () => Visibility): void {
  if (!ROUTES.some((prefix) => route.pathname === prefix || route.pathname.startsWith(`${prefix}/`))) return;
  const reply = res as ResWithEncoding;
  // What was armed before reads the whole reply: the notice of what a tool is handed is worked out from it.
  const before = reply.__annotate;
  reply.__annotate = (data) => {
    const annotated = before ? before(data) : data;
    const hidden = visibility().untoldBoards();
    return hidden.size > 0 ? withoutDepartments(annotated, hidden) : annotated;
  };
}
