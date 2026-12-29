import { vi } from "vitest";
import type { Database as DatabaseType } from "better-sqlite3";
import type { CalendarRepair } from "../repair-service.js";
import fs from "node:fs";
import path from "node:path";
import { call, config, context, home, startRouteHarness, stopRouteHarness } from "../../gateway/__tests__/todo-route-harness.js";

/**
 * A gateway with the calendar on, on a clock the test sets: Monday 4 January 2027, 08:00 in London (UTC in winter).
 * Only `Date` is faked, so the repair service's own debounce runs on real timers.
 */

// Compiling the gateway's module graph is nearly all a suite's setup takes: ten seconds and more on a busy machine, a
// fifth of a second for the rest. It is loaded here, as a test file is imported, and not in a hook with a time limit.
await import("../../gateway/api.js");

export const MONDAY = "2027-01-04";
export const at = (day: string, time: string): string => `${day}T${time}:00.000Z`;
export const calendar = { enabled: true, timeZone: "Europe/London" };

export interface Block {
  id: string; todoId: string; start: string; end: string; source: string; pinned: boolean; doneMin: number; reason: string;
  title: string | null; deadlineState: string | null; private: boolean;
}

export const sent: string[] = [];
export let delivered = true;
export const setDelivered = (value: boolean): void => void (delivered = value);

type Harness = Awaited<ReturnType<typeof startRouteHarness>>;

export async function startCalendar(): Promise<Harness & { db: DatabaseType; repair: CalendarRepair; context: typeof context }> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  const harness = await startRouteHarness();
  const db: DatabaseType = (await import("../../shared/db.js")).initDb();
  const { CalendarRepair: Repair } = await import("../repair-service.js");
  (context as { getConfig: typeof config }).getConfig = () => ({ ...config(), calendar });
  const repair = new Repair({
    config: () => context.getConfig(),
    debounceMs: 10,
    notify: (message, onResult) => {
      sent.push(message);
      onResult?.(delivered);
    },
  });
  context.calendarRepair = repair;
  await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
  dropPlanner(db);
  return { ...harness, db, repair, context };
}

/**
 * Turning a calendar on makes its planner (call C86), which these tests are not about: they run the scheduler as no employee. What
 * was made is taken away again, and the file is as it was seeded, so the privacy fixtures they reset leave nothing standing for it.
 */
export function dropPlanner(db: DatabaseType): void {
  const made = db.prepare("SELECT employee, department FROM personal_employees").all() as Array<{ employee: string; department: string }>;
  for (const { employee, department } of made) fs.rmSync(path.join(home, "org", department, `${employee}.yaml`), { force: true });
  db.prepare("DELETE FROM personal_employees").run();
  const dir = path.join(home, "calendar");
  for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const text = fs.readFileSync(path.join(dir, file), "utf-8");
    const bare = text.replace(/^employee: planner(-\d+)?$/m, "employee: null");
    if (bare !== text) fs.writeFileSync(path.join(dir, file), bare);
  }
}

export async function stopCalendar(): Promise<void> {
  context.calendarRepair?.stop();
  context.calendarRepair = undefined;
  vi.useRealTimers();
  await stopRouteHarness();
}

export async function expectStatus(pending: ReturnType<typeof call>, status: number) {
  const reply = await pending;
  if (reply.status !== status) throw new Error(`expected ${status}, got ${reply.status}: ${JSON.stringify(reply.body)}`);
  return reply.body;
}

export const createTodo = async (body: Record<string, unknown>): Promise<string> =>
  (await expectStatus(call("POST", "/api/work-items", body), 201)).workItem.id as string;

/** A Todo the placer gives time: created, then auto-scheduled with these fields. */
export async function planned(title: string, fields: Record<string, unknown>, todo: Record<string, unknown> = {}): Promise<string> {
  const id = await createTodo({ title, ...todo });
  await schedule(id, { autoSchedule: true, ...fields });
  return id;
}

export async function schedule(id: string, fields: Record<string, unknown>) {
  const current = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
  return expectStatus(call("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: current.version, ...fields }), 200);
}

export const readCalendar = async (from = MONDAY, to = "2027-01-17") =>
  expectStatus(call("GET", `/api/calendar?from=${from}&to=${to}`), 200);

export const blocksOf = async (todoId: string): Promise<Block[]> =>
  ((await readCalendar()).blocks as Block[]).filter((block) => block.todoId === todoId);

/** `start-end` of each block, as `04 09:00-10:00`. */
export const spans = (blocks: readonly { start: string; end: string }[]): string[] =>
  blocks.map((block) => `${block.start.slice(8, 10)} ${block.start.slice(11, 16)}-${block.end.slice(11, 16)}`);

/** Wait out the repair service's debounce without reading, and the warnings it sends once it has answered. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(() => setImmediate(resolve), 60));

/** Take every Todo and calendar entry off, so the next test starts on an empty calendar. */
export function emptyCalendar(db: DatabaseType): void {
  db.prepare("UPDATE work_items SET status = 'cancelled' WHERE status NOT IN ('done', 'cancelled')").run();
  for (const table of ["calendar_work_blocks", "calendar_busy_blocks", "calendar_busy_kinds", "calendar_day_overrides", "calendar_deadline_states", "calendar_changes"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  db.prepare("UPDATE calendar_owners SET changes_seen_at = NULL").run();
}

export { call };
