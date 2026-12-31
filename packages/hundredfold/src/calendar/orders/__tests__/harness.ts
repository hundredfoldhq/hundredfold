import type { Database as DatabaseType } from "better-sqlite3";
import { vi } from "vitest";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, schedule } from "../../__tests__/placement-harness.js";

/** What the order tests share, over the real routes of `placement-harness.ts`. Names are invented. */

/** A later moment on Monday each time, so that which of two rows is newer is never a tie. */
let minutes = 0;
export function tick(): void {
  minutes += 1;
  vi.setSystemTime(new Date(Date.parse(at(MONDAY, "08:00")) + minutes * 60_000));
}

export function clean(db: DatabaseType): void {
  minutes = 0;
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  for (const table of ["calendar_orders", "calendar_links_set_aside", "calendar_turns", "calendar_made_early", "work_item_relations", "calendar_series", "calendar_series_parents", "calendar_occurrences"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
}

export const todo = (title: string, extra: Record<string, unknown> = {}): Promise<string> => createTodo({ title, department: "platform", ...extra });

export const scheduleOf = async (id: string, headers?: Record<string, string>) =>
  expectStatus(call("GET", `/api/work-items/${id}/schedule`, undefined, headers), 200);

/** `orders` written to a Todo's schedule; the reply, whatever its status. */
export async function write(id: string, orders: unknown, extra: Record<string, unknown> = {}, headers?: Record<string, string>) {
  tick();
  const { version } = await scheduleOf(id);
  return call("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, orders, ...extra }, headers);
}

export const set = (id: string, earlier: string, kind: "after" | "must_after" = "after") => write(id, [{ do: "set", earlier, kind }]);

export async function order(id: string, earlier: string, kind: "after" | "must_after" = "after") {
  const reply = await set(id, earlier, kind);
  if (reply.status !== 200) throw new Error(`order refused: ${JSON.stringify(reply.body)}`);
  return reply.body;
}

/** `blocker` blocks `blocked`: a "Blocked by" link. */
export async function link(blocker: string, blocked: string): Promise<void> {
  tick();
  const reply = await call("POST", `/api/work-items/${blocker}/relations`, { dstId: blocked, kind: "blocks" });
  if (reply.status >= 300) throw new Error(`link refused: ${JSON.stringify(reply.body)}`);
}

export async function unlink(blocker: string, blocked: string): Promise<void> {
  tick();
  const reply = await call("DELETE", `/api/work-items/${blocker}/relations`, { dstId: blocked, kind: "blocks" });
  if (reply.status >= 300) throw new Error(`unlink refused: ${JSON.stringify(reply.body)}`);
}

export async function repeatBody(extra: Record<string, unknown> = {}) {
  return { board: "platform", template: { title: "Walk" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY, ...extra };
}

export async function repeat(title: string, extra: Record<string, unknown> = {}) {
  tick();
  const body = await repeatBody({ template: { title }, ...extra });
  return (await expectStatus(call("POST", "/api/calendar/series", body), 201)).series;
}

export const patchRepeat = (id: string, body: Record<string, unknown>, headers?: Record<string, string>) => {
  tick();
  return call("PATCH", `/api/calendar/series/${id}`, body, headers);
};

export const repeatOrder = async (id: string, earlier: string, kind: "after" | "must_after" = "after") =>
  expectStatus(patchRepeat(id, { orders: [{ do: "set", earlier, kind }] }), 200);

export const close = (id: string, status: "done" | "cancelled") => {
  tick();
  return expectStatus(call("POST", `/api/work-items/${id}/status`, { status }), 200);
};

/** `kind:state:earlier` of each order a reply says the thing comes after. */
export const afters = (reply: { orders: { after: Array<{ kind: string; state: string; earlier: { id: string } | null }> } }): string[] =>
  reply.orders.after.map((entry) => `${entry.kind}:${entry.state}:${entry.earlier?.id ?? "hidden"}`);

export { schedule };

/**
 * No repair runs unless a test runs one. The service stays where the routes look for it, or they would make another, and it
 * hears nothing and arms nothing.
 */
export function quiet(repair: { stop(): void; request(owner: string): void }): void {
  repair.stop();
  vi.spyOn(repair, "request").mockImplementation(() => {});
}
