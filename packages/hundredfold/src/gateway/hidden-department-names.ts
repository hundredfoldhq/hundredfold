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
/** A field that holds a department: any with the word in its name, so one added later is covered, and `movedTo` of a Todo's log. */
const DEPARTMENT_KEY = /department|^movedTo$/i;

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
  const isHidden = (key: string, child: unknown) => DEPARTMENT_KEY.test(key) && typeof child === "string" && hidden.has(child);
  const changed = Object.entries(row).flatMap(([key, child]) => {
    const told = isHidden(key, child) ? null : withoutDepartments(child, hidden);
    return told === child ? [] : [[key, told] as const];
  });
  return changed.length > 0 ? { ...row, ...Object.fromEntries(changed) } : row;
}

/** A refusal in words that name a hidden department, as the rules about scoped departments do in many places, without the name. */
function errorWithout(data: unknown, hidden: ReadonlySet<string>): unknown {
  if (!data || typeof data !== "object" || typeof (data as { error?: unknown }).error !== "string") return data;
  let { error } = data as { error: string };
  for (const slug of hidden) {
    for (const kind of ["non-open department ", "dedicated department ", "department ", ""]) error = error.replaceAll(`${kind}"${slug}"`, "a private department");
  }
  return { ...data, error };
}

/**
 * A refusal while the boards cannot be read, as when the database is damaged: it is still sent, with only its code and its
 * words, and nothing they quote, since any of it could be a hidden name.
 */
function errorUnchecked(data: unknown): unknown {
  const { error, code } = (data ?? {}) as { error?: unknown; code?: unknown };
  const words = typeof error === "string" ? error.replace(/"[^"]*"/g, '"…"') : "Request failed";
  return typeof code === "string" ? { error: words, code } : { error: words };
}

function hiddenNames(visibility: () => Visibility, refused: boolean): ReadonlySet<string> | undefined {
  try {
    return visibility().untoldBoards();
  } catch (err) {
    // An answer is not given unchecked: this reaches the request's own error path, whose refusal then comes through here.
    if (!refused) throw err;
    return undefined;
  }
}

/**
 * Armed on every request, ahead of every handler, so a refusal written anywhere is covered. It runs after what else a reply is
 * passed through, which reads the names.
 */
export function hideDepartmentNames(res: ServerResponse, route: ParsedRoute, visibility: () => Visibility): void {
  const rows = ROUTES.some((prefix) => route.pathname === prefix || route.pathname.startsWith(`${prefix}/`));
  (res as ResWithEncoding).__withhold = (data, status) => {
    const refused = status >= 400;
    if (!refused && !rows) return data;
    const hidden = hiddenNames(visibility, refused);
    if (!hidden) return errorUnchecked(data);
    if (hidden.size === 0) return data;
    const told = withoutDepartments(data, hidden);
    return refused ? errorWithout(told, hidden) : told;
  };
}
