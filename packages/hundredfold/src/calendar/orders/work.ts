import type { Database as DatabaseType } from "better-sqlite3";
import type { ReadsEnd } from "./readers.js";
import type { World } from "./states.js";
import type { OrderTodo } from "./todos.js";

/** What of an earlier Todo's work counts on one calendar, as an order and a turn both ask it. */

type Parts = Pick<World, "todos" | "places">;

/** The Todos whose work is the earlier one's: it cannot be done before its open sub-Todos (FR-019). */
export function workOf({ todos, places }: Parts, earlier: string): OrderTodo[] {
  const item = todos.get(earlier)!;
  const ids = places.openBelow(earlier);
  todos.load(ids);
  const below = ids.flatMap((id) => todos.get(id) ?? []);
  const onlyBelow = !item.hasWork && below.some((sub) => sub.hasWork);
  return onlyBelow ? below : [item, ...below];
}

/** Those of them whose time on `owner`'s calendar may be used: they are on it, and its owner reads them. */
export const membersOn = (work: readonly OrderTodo[], reads: ReadsEnd, owner: string): string[] =>
  work.filter((one) => reads(one.id) && one.calendar === owner).map((one) => one.id);

/** When the planned time of these on `owner`'s calendar last ends; undefined where they hold none. */
export function lastEndOn(db: DatabaseType, owner: string, ids: readonly string[]): string | undefined {
  const ends = db.prepare(`SELECT "end" FROM calendar_work_blocks WHERE owner = ? AND todo_id IN (SELECT value FROM json_each(?))`)
    .pluck().all(owner, JSON.stringify(ids)) as string[];
  return ends.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
}
