/**
 * What orders cost a whole repair (SC-005): the snapshot read, the days to come planned, the placement and the writes, for 200
 * open Todos and 50 orders against the same calendar without them. Timing says nothing on a busy machine, so this runs only when
 * asked: `PLACER_TIMING=1 vitest run src/calendar/__tests__/orders-repair-speed.test.ts`.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { at, calendar, emptyCalendar, expectStatus, MONDAY, startCalendar, stopCalendar, call } from "./placement-harness.js";
import { quiet } from "../orders/__tests__/harness.js";

type Harness = Awaited<ReturnType<typeof startCalendar>>;

const OWNER = "@operator";
const RUNS = 15;

let db: DatabaseType;
let harness: Harness;
let lib: {
  create: typeof import("../../work-items/store.js").createWorkItem;
  fields: typeof import("../todo-schedule.js").writeScheduleFields;
  order: typeof import("../orders/rows.js").insertOrder;
  repair: typeof import("../apply.js").repairCalendar;
  snapshot: typeof import("../snapshot.js").buildPlanningSnapshot;
  place: typeof import("../placer/place.js").placeSince;
  rounds: typeof import("../placer/__tests__/order-fixtures.js").roundsOf;
  minutes: typeof import("../time.js").toMin;
};

beforeAll(async () => {
  if (!process.env.PLACER_TIMING) return;
  harness = await startCalendar();
  db = harness.db;
  quiet(harness.repair);
  lib = {
    create: (await import("../../work-items/store.js")).createWorkItem,
    fields: (await import("../todo-schedule.js")).writeScheduleFields,
    order: (await import("../orders/rows.js")).insertOrder,
    repair: (await import("../apply.js")).repairCalendar,
    snapshot: (await import("../snapshot.js")).buildPlanningSnapshot,
    place: (await import("../placer/place.js")).placeSince,
    rounds: (await import("../placer/__tests__/order-fixtures.js")).roundsOf,
    minutes: (await import("../time.js")).toMin,
  };
});

afterAll(async () => {
  if (process.env.PLACER_TIMING) await stopCalendar();
});

let seed = 4242;
const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));

const config = () => ({ config: harness.context.getConfig(), now: Date.now() });
const day = (date: number) => `2027-01-${String(date).padStart(2, "0")}`;

function schedule(id: string, estimateMin: number, preferredTime: string | null): void {
  lib.fields(db, id, {
    owner: null, estimateMin, estimateKind: "confirmed", progressMin: 0, autoSchedule: true, minChunkMin: null, noChunks: false,
    scheduleId: null, deadlineKind: "soft", fixedStart: null, fixedDurationMin: null, seriesId: null, dailyCapMin: null,
    preferredTime, preferredFlexMin: preferredTime ? 60 : null,
  }, new Date().toISOString());
}

function todos(longest: number): string[] {
  return Array.from({ length: 200 }, (_, i) => {
    const priority = int(0, 3);
    const estimate = int(1, longest) * 15;
    const due = next() < 0.6 ? at(day(int(5, 17)), "17:00") : undefined;
    const preferred = next() < 0.2 ? `${String(int(8, 19)).padStart(2, "0")}:00` : null;
    const item = lib.create({ title: `Work ${i}`, department: "platform", priority, createdBy: "operator", ...(due ? { dueAt: due } : {}) });
    schedule(item.id, estimate, preferred);
    return item.id;
  });
}

function meetings(from: number): void {
  const insert = db.prepare(`INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, repeat, buffer_before_min,
    buffer_after_min, created_by, created_at, updated_at) VALUES (?, '${OWNER}', 'Meeting', ?, ?, 0, NULL, 0, 0, '${OWNER}', ?, ?)`);
  for (let i = from; i < 20; i++) {
    const hour = String(int(8, 19)).padStart(2, "0");
    const date = day(4 + (i % 12));
    insert.run(`busy_${i}`, at(date, `${hour}:00`), at(date, `${hour}:30`), at(MONDAY, "08:00"), at(MONDAY, "08:00"));
  }
}

interface Pair { later: string; earlier: string; kind: "after" | "must_after" }

/** A chain of the first `links` Todos, and pairs of others, none sharing a Todo: 50 orders in all. */
function manyOrders(ids: readonly string[], links: number): Pair[] {
  const chain = ids.slice(0, links);
  const rest = ids.slice(links);
  return [
    ...chain.slice(1).map((later, i): Pair => ({ later, earlier: chain[i]!, kind: i % 2 === 0 ? "must_after" : "after" })),
    ...Array.from({ length: 51 - links }, (_, i): Pair => ({ later: rest[i * 2 + 1]!, earlier: rest[i * 2]!, kind: "after" })),
  ];
}

function orderRows(orders: readonly Pair[]): void {
  db.prepare("DELETE FROM calendar_orders").run();
  orders.forEach((order, i) => lib.order(db, order, { by: OWNER, at: new Date(Date.now() + i).toISOString() }));
}

const repair = (mode: "repair" | "replan" = "repair") => lib.repair(db, OWNER, { ...config(), mode })!;

interface Block { todoId: string; start: string; end: string }
const blocks = (): Block[] => db.prepare(`SELECT todo_id AS todoId, "start", "end" FROM calendar_work_blocks ORDER BY "start"`).all() as Block[];

/** Orders between two Todos whose blocks stand the wrong way round, taking no Todo another order has. */
function reversed(orders: readonly Pair[], count: number): Pair[] {
  const used = new Set(orders.flatMap((order) => [order.later, order.earlier]));
  const free = [...new Set(blocks().map((block) => block.todoId))].filter((id) => !used.has(id));
  return Array.from({ length: count }, (_, i): Pair => ({ later: free[i]!, earlier: free[free.length - 1 - i]!, kind: "after" }));
}

class Rollback extends Error {}

/** Runs `body` and takes back everything it wrote. */
function undone(body: () => void): void {
  try {
    db.transaction(() => {
      body();
      throw new Rollback();
    })();
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

/** A chain planned back to back from the first morning, with `then` changing its first one. */
function movedChain(ids: readonly string[], links: number, then: (first: string) => void): void {
  for (const id of ids.slice(0, links)) {
    db.prepare("UPDATE work_items SET priority = 3, due_at = ? WHERE id = ?").run(at(day(5), "12:00"), id);
    schedule(id, 60, null);
  }
  orderRows(manyOrders(ids, links));
  repair();
  then(ids[0]!);
}

const SCENARIOS: ReadonlyArray<readonly [string, (ids: readonly string[]) => void]> = [
  ["none broken", (ids) => { orderRows(manyOrders(ids, 10)); repair(); }],
  ["one broken at the start", (ids) => {
    const orders = manyOrders(ids, 10).slice(0, -1);
    orderRows(orders);
    repair();
    orderRows([...orders, ...reversed(orders, 1)]);
  }],
  ["one only the placement breaks", (ids) => {
    const orders = manyOrders(ids, 10);
    orderRows(orders);
    repair();
    const found = blocks();
    const grown = orders.slice(9).find((order) => {
      const earlier = found.find((block) => block.todoId === order.earlier);
      return earlier && found.some((block) => block.todoId === order.later && block.start >= earlier.end);
    })!;
    db.prepare("UPDATE work_items SET due_at = NULL WHERE id = ?").run(grown.earlier);
    db.prepare("UPDATE todo_schedule SET estimate_min = estimate_min + 240 WHERE todo_id = ?").run(grown.earlier);
  }],
  ["a chain of 10 back to front", (ids) => {
    const orders = manyOrders(ids, 10);
    orderRows(orders.map((order, i) => (i < 9 ? { later: order.earlier, earlier: order.later, kind: order.kind } : order)));
    repair();
    orderRows(orders);
  }],
  ...[10, 20].flatMap((links) => [
    [`a chain of ${links} back to back, a meeting on its first`, (ids: readonly string[]) => movedChain(ids, links, (first) => {
      const block = blocks().find((one) => one.todoId === first)!;
      db.prepare(`INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, buffer_before_min, buffer_after_min, created_by, created_at, updated_at)
        VALUES ('busy_zz', '${OWNER}', 'Meeting', ?, ?, 0, 0, 0, '${OWNER}', ?, ?)`).run(block.start, block.end, block.start, block.start);
    })] as const,
    [`a chain of ${links} back to back, its first grows`, (ids: readonly string[]) => movedChain(ids, links, (first) => {
      db.prepare("UPDATE todo_schedule SET estimate_min = 120 WHERE todo_id = ?").run(first);
    })] as const,
  ]),
];

const median = (times: number[]) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)]!;

const quartiles = (times: number[]) => {
  const sorted = [...times].sort((a, b) => a - b);
  return `${median(times).toFixed(0)} ms (${sorted[Math.floor(sorted.length / 4)]!.toFixed(0)}-${sorted[Math.floor((sorted.length * 3) / 4)]!.toFixed(0)})`;
};

function time(mode: "repair" | "replan", ordered: boolean): number {
  let spent = 0;
  undone(() => {
    if (!ordered) db.prepare("DELETE FROM calendar_orders").run();
    const started = performance.now();
    repair(mode);
    spent = performance.now() - started;
  });
  return spent;
}

/** How many times the calendar is placed, the run that deadline states are read from counted, and what is left out of order. */
function passes(mode: "repair" | "replan"): { passes: number; broken: number } {
  const now = new Date().toISOString();
  let found = { passes: 0, broken: 0 };
  undone(() => {
    const { snapshot } = lib.snapshot(db, OWNER, harness.context.getConfig(), Date.now(), mode);
    const broken = lib.place(snapshot, now, mode, undefined).atRisk.filter((item) => item.kind === "out_of_order").length;
    found = { passes: Math.max(lib.rounds(snapshot, mode, now), lib.rounds(snapshot, "replan", now)), broken };
  });
  return found;
}

/** SC-005: 1.5 times where one placement is enough, 3 where the plan has to be made again. */
const limitFor = (rounds: number) => (rounds === 1 ? 1.5 : 3);

function setUp(longest: number): string[] {
  emptyCalendar(db);
  for (const table of ["calendar_orders", "calendar_occurrences", "calendar_series"]) db.prepare(`DELETE FROM ${table}`).run();
  const hours = db.prepare("SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Any time'").pluck().get(OWNER) as string;
  db.prepare("UPDATE calendar_owners SET default_schedule_id = ? WHERE owner = ?").run(hours, OWNER);
  seed = 4242;
  const ids = todos(longest);
  meetings(longest ? 0 : 8);
  return ids;
}

/** Ten daily repeats with no set time, five of them after another five: the days to come that a repair plans. */
async function repeats(): Promise<void> {
  const made: string[] = [];
  for (let i = 0; i < 10; i++) {
    const body = { board: "platform", template: { title: `Walk ${i}`, estimateMin: 30 }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY };
    made.push((await expectStatus(call("POST", "/api/calendar/series", body), 201)).series.id);
  }
  for (let i = 0; i < 5; i++) lib.order(db, { later: made[i + 5]!, earlier: made[i]!, kind: "after" }, { by: OWNER, at: new Date().toISOString() });
}

describe.skipIf(!process.env.PLACER_TIMING)("what orders cost a whole repair", () => {
  it.each([["work that fits", 5], ["more work than fits", 8]] as const)("repairs 200 Todos with 50 orders, %s, within the limit", { timeout: 900_000 }, async (name, longest) => {
    expect(calendar.enabled).toBe(true);
    vi.setSystemTime(new Date(at(MONDAY, "08:00")));
    const ids = setUp(longest);
    const lines: string[] = [];
    const over: string[] = [];
    for (const [scenario, arrange] of SCENARIOS) {
      const run = () => {
        arrange(ids);
        for (let i = 0; i < 4; i++) time("repair", true);
        for (const mode of ["repair", "replan"] as const) {
          const without: number[] = [];
          const kept: number[] = [];
          for (let i = 0; i < RUNS; i++) {
            without.push(time(mode, false));
            kept.push(time(mode, true));
          }
          const ratio = median(kept) / median(without);
          const found = passes(mode);
          const told = `${name}, ${scenario}, ${mode}: ${found.passes} pass(es); without ${quartiles(without)}, with ${quartiles(kept)}, ${ratio.toFixed(2)} times`;
          lines.push(told);
          expect(found.broken).toBe(0);
          if (ratio > limitFor(found.passes)) over.push(told);
        }
      };
      undone(run);
    }
    process.stdout.write(`${lines.join("\n")}\n`);
    expect(over).toEqual([]);
  });

  it("repairs a calendar whose repeats have days to come, with orders between them, within the limit", { timeout: 900_000 }, async () => {
    const ids = setUp(5);
    await repeats();
    const between = db.prepare("SELECT later_id AS later, earlier_id AS earlier, kind FROM calendar_orders").all() as Pair[];
    orderRows([...between, ...manyOrders(ids, 10).slice(0, 45)]);
    repair();
    for (let i = 0; i < 4; i++) time("repair", true);
    const lines: string[] = [];
    const over: string[] = [];
    for (const mode of ["repair", "replan"] as const) {
      const without: number[] = [];
      const kept: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        without.push(time(mode, false));
        kept.push(time(mode, true));
      }
      const ratio = median(kept) / median(without);
      const found = passes(mode);
      const told = `repeats, ${mode}: ${found.passes} pass(es); without ${quartiles(without)}, with ${quartiles(kept)}, ${ratio.toFixed(2)} times`;
      lines.push(told);
      if (ratio > limitFor(found.passes)) over.push(told);
    }
    process.stdout.write(`${lines.join("\n")}\n`);
    expect(over).toEqual([]);
  });
});
