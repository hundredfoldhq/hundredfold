/**
 * What the tests of skipping a pair and bringing it back share (specs/024-calendar-order, T040 and T041): a gateway with a
 * board member, the repair service, board and calendar hooks, and a recorder of what one Todo's move sets off. A test file
 * mocks `spawn-session.js`, so that a hook's start is only counted.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { vi } from "vitest";
import type { BoardHarness, Member } from "../../accounts/__tests__/board-harness.js";
import type { ChangeAuthor } from "../changes.js";

export const MONDAY = "2027-01-04";
export const TUESDAY = "2027-01-05";
export const at = (day: string, time: string): string => `${day}T${time}:00.000Z`;

const calendar = { enabled: true, timeZone: "Europe/London" };
const hook = (name: string, event: string) => ({ name, event, action: { spawn: { employee: "alice", prompt: "{{event}}" } } });
const HOOKS = [hook("moves", "todo.status_changed"), hook("late", "calendar.at_risk_changed")];

export type Who = "operator" | "member" | "member's employee" | "agent";

/** What one Todo's move set off: the operator's automations, board hooks, the at-risk hook and its parent's wake. */
export interface SetOff {
  automations: number;
  boardHooks: number;
  atRiskHooks: number;
  parentWake: boolean;
}

export const NOTHING: SetOff = { automations: 0, boardHooks: 0, atRiskHooks: 0, parentWake: false };

export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(() => setImmediate(resolve), 60));

export async function startSkips() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  const h: BoardHarness = await (await import("../../accounts/__tests__/board-harness.js")).startBoardHarness({ calendar });
  const config = () => ({ gateway: { host: "0.0.0.0" }, calendar, engines: { default: "claude" }, hooks: HOOKS }) as never;
  h.context.getConfig = config;
  const db: DatabaseType = h.db;
  const series = await import("../series.js");
  const store = await import("../../work-items/store.js");
  const registry = await import("../../sessions/registry.js");
  const { transition, addTodoStatusChangeListener } = await import("../../work-items/transitions.js");
  const settles = await import("../../work-items/child-settles.js");
  const { recordHold } = await import("../../sessions/held/held-sessions.js");
  const { CalendarRepair } = await import("../repair-service.js");
  const { insertOrder } = await import("../orders/rows.js");
  const repair = new CalendarRepair({ config, debounceMs: 10, notify: (_message, onResult) => onResult?.(true) });
  h.context.calendarRepair = repair;
  const board = await import("../../board-hooks/dispatcher.js");
  board.installBoardHooks(h.context);
  const { calendarServices } = await import("../../gateway/api.js");
  const stopCalendarHooks = (await import("../hooks/dispatcher.js")).installCalendarHooks(h.context, calendarServices(h.context).googleSync());

  const mia: Member = await h.join("mia@example.test", "collaborator", "ops", "Mia");
  const ok = async (pending: ReturnType<BoardHarness["operator"]>, status = 200) => {
    const reply = await pending;
    if (reply.status !== status) throw new Error(`expected ${status}, got ${reply.status}: ${reply.text}`);
    return reply.body;
  };
  await ok(h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true }));
  await ok(h.operator("PATCH", "/api/calendar/settings", { enabled: true }));

  const automations: string[] = [];
  addTodoStatusChangeListener((event) => void automations.push(event.workItemId));
  const session = (name: string) => registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${name}-${Math.random()}`, employee: "alice" } as never).id;

  /** A daily repeat of `who`'s own, made on the ops board unless told otherwise. */
  async function repeat(title: string, who: "operator" | "member" = "operator", extra: Record<string, unknown> = {}): Promise<string> {
    vi.setSystemTime(Date.now() + 1_000);
    const body = { board: "ops", template: { title, estimateMin: 30 }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0, ...extra };
    const request = who === "operator" ? h.operator("POST", "/api/calendar/series", body) : h.as(mia, "POST", "/api/calendar/series", body);
    return (await ok(request, 201)).series.id as string;
  }

  /** The clock moves on after an order: only a skip made later than it takes a day with it. */
  const order = async (later: string, earlier: string, kind: "after" | "must_after" = "must_after") => {
    vi.setSystemTime(Date.now() + 1_000);
    const reply = await ok(h.operator("PATCH", `/api/calendar/series/${later}`, { orders: [{ do: "set", earlier, kind }] }));
    vi.setSystemTime(Date.now() + 1_000);
    return reply;
  };

  /** An order no route would take from one caller, as between two people's calendars, written as `orders/store.ts` keeps one. */
  const orderRow = (later: string, earlier: string): void => {
    insertOrder(db, { later, earlier, kind: "must_after" }, { by: "@operator", at: new Date().toISOString() });
    vi.setSystemTime(Date.now() + 1_000);
  };

  const days = (seriesId: string) => db.prepare(`SELECT todo_id AS todoId, period_start AS date, outcome, closed_at AS closedAt, reopened_at AS reopenedAt
    FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start`).all(seriesId) as
    Array<{ todoId: string; date: string; outcome: string | null; closedAt: string | null; reopenedAt: string | null }>;
  const today = (seriesId: string) => days(seriesId)[0]!.todoId;
  const statusOf = (todoId: string) => store.getWorkItem(todoId)!.status;
  const eventsOf = (todoId: string) => store.listWorkItemEvents(todoId);

  /** Skip as `who`, by the route where there is one for them and otherwise by the write that route makes. */
  async function skip(who: Who, todoId: string): Promise<void> {
    vi.setSystemTime(Date.now() + 1_000);
    if (who === "operator") return void await ok(h.operator("POST", `/api/calendar/occurrences/${todoId}/skip`, {}));
    const skipped = series.skipByHand(db, authorOf(who), todoId);
    if (!skipped.ok) throw new Error(`skip refused: ${skipped.refusal}`);
  }

  function authorOf(who: Exclude<Who, "operator">): ChangeAuthor {
    if (who === "member") return { actor: `user:${mia.userId}`, source: "web" };
    const sessionId = session(who);
    if (who === "member's employee") recordHold(db, sessionId, { person: `user:${mia.userId}`, toolset: "held-chat", tools: [] });
    return { actor: "employee:alice", source: "tool", sessionId };
  }

  /** Open a skipped Todo again, as `who` does by hand. */
  async function reopen(who: "operator" | "member", todoId: string): Promise<void> {
    vi.setSystemTime(Date.now() + 1_000);
    if (who === "operator") return void await ok(h.operator("PUT", `/api/work-items/${todoId}/status`, { status: "backlog" }));
    transition(todoId, "backlog", `user:${mia.userId}`, { human: true, detail: { memberMove: true } });
  }

  const sweep = () => series.sweepSeries(db, config(), Date.now());
  const sweepOne = (seriesId: string) => series.sweepOneSeries({ db, config: config(), now: Date.now() }, seriesId);

  /** Everything that follows a write has run: repairs, the sweeps a close asks for, and the hooks. */
  async function quiet(): Promise<void> {
    for (let round = 0; round < 3; round++) await settle();
  }

  const boardRuns = (todoId: string): number => db.prepare("SELECT COUNT(*) FROM board_hook_runs WHERE todo_id = ?").pluck().get(todoId) as number;
  /** Only the at-risk hook is a calendar hook here, and nothing but the move under test changes what is at risk. */
  const atRiskRuns = (): number => db.prepare("SELECT COUNT(*) FROM calendar_hook_runs").pluck().get() as number;

  /** Forget what has been set off so far. */
  function forget(): void {
    automations.length = 0;
    db.exec("DELETE FROM board_hook_runs; DELETE FROM calendar_hook_runs; DELETE FROM work_item_child_settles");
  }

  const setOff = (todoId: string, parentId?: string): SetOff => ({
    automations: automations.filter((id) => id === todoId).length,
    boardHooks: boardRuns(todoId),
    atRiskHooks: atRiskRuns(),
    parentWake: parentId !== undefined && settles.parentsWithPendingSettles().some((entry) => entry.parentId === parentId),
  });

  /** An empty company again: no repeats, orders or open Todos. */
  async function clean(): Promise<void> {
    await quiet();
    db.prepare("UPDATE work_items SET status = 'cancelled' WHERE status NOT IN ('done', 'cancelled')").run();
    for (const table of ["calendar_orders", "calendar_turns", "calendar_made_early", "calendar_series", "calendar_series_parents",
      "calendar_occurrences", "calendar_work_blocks", "calendar_busy_blocks", "calendar_deadline_states", "calendar_changes"]) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
    vi.setSystemTime(new Date(at(MONDAY, "08:00")));
    forget();
  }

  async function close(): Promise<void> {
    repair.stop();
    stopCalendarHooks();
    board.stopBoardHooks();
    vi.useRealTimers();
    await h.close();
  }

  return {
    h, mia, repair, series, store, transition, ok, session, repeat, order, orderRow, days, today, statusOf, eventsOf,
    skip, authorOf, reopen, sweep, sweepOne, quiet, forget, setOff, clean, close,
  };
}

export type Skips = Awaited<ReturnType<typeof startSkips>>;
