/**
 * An earlier day whose time has passed has had its turn (specs/024-calendar-order, FR-021 and T023): under "Comes after" the
 * later day keeps its time, however late the calendar is next placed.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, blocksOf, call, expectStatus, MONDAY, spans, startCalendar, stopCalendar } from "./placement-harness.js";
import { clean, repeat, repeatOrder, quiet, todo, write } from "../orders/__tests__/harness.js";

const OWNER = "@operator";

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let harness: Harness;
let db: DatabaseType;
let lib: { apply: typeof import("../apply.js"); series: typeof import("../series.js") };

beforeAll(async () => {
  harness = await startCalendar();
  db = harness.db;
  quiet(harness.repair);
  lib = { apply: await import("../apply.js"), series: await import("../series.js") };
});

afterAll(stopCalendar);
beforeEach(() => {
  clean(db);
  db.prepare(`UPDATE calendar_owners SET default_schedule_id = (SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Any time') WHERE owner = ?`).run(OWNER, OWNER);
});

const now = (time: string) => vi.setSystemTime(new Date(at(MONDAY, time)));

function run() {
  const config = harness.context.getConfig();
  lib.series.sweepSeries(db, config, Date.now());
  lib.apply.repairCalendar(db, OWNER, { config, now: Date.now() });
}

const todoOf = (id: string): string =>
  db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = ?").pluck().get(id, MONDAY) as string;

const turns = () => db.prepare("SELECT todo_id, ended_at FROM calendar_turns").raw().all();

async function pair(estimateMin = 30) {
  const warm = await repeat("Warm-up", { template: { title: "Warm-up", estimateMin, preferredTime: "09:00" } });
  const practice = await repeat("Practice", { template: { title: "Practice", estimateMin: 30, preferredTime: "12:00" } });
  await repeatOrder(practice.id, warm.id);
  run();
  return { warm: todoOf(warm.id), practice: todoOf(practice.id) };
}

/** Where each is planned today, the block that ended unworked left out. */
const ahead = async (todoId: string) => spans((await blocksOf(todoId)).filter((block) => Date.parse(block.end) > Date.now()));

describe("an earlier day whose time has passed", () => {
  it.each([["soon after it ended", "09:40"], ["long after, as by a gateway that was down", "11:50"]])(
    "leaves the later day its time, placed %s", async (_, time) => {
      const { warm, practice } = await pair();
      expect(await ahead(practice)).toEqual(["04 12:00-12:30"]);
      // Its new place is after the later day's time, which the later day keeps.
      db.prepare("UPDATE todo_schedule SET estimate_min = 30 WHERE todo_id = ?").run(warm);
      now(time);
      run();
      expect(await ahead(practice)).toEqual(["04 12:00-12:30"]);
      expect(turns()).toEqual([[warm, at(MONDAY, "09:30")]]);
      // A later run finds it written and changes nothing of it.
      now("13:00");
      run();
      expect(turns()).toEqual([[warm, at(MONDAY, "09:30")]]);
    });

  it("is told of by a read between its end and the next sweep", async () => {
    const { warm } = await pair();
    now("09:40");
    expect(turns()).toEqual([]);
    const { calendarOrders } = await import("../orders/resolve.js");
    const { orders } = calendarOrders({ db, config: harness.context.getConfig(), owner: OWNER, now: Date.now() });
    expect(orders.filter((one) => one.members.includes(warm))).toEqual([]);
  });

  it("has its turn where the calendar is planned again from now before a repair has seen its block end", async () => {
    const { warm, practice } = await pair();
    // Out until just before the later day's time, so that a new place for the earlier one is after it.
    await expectStatus(call("POST", "/api/calendar/busy", { title: "Out", start: at(MONDAY, "09:35"), end: at(MONDAY, "11:50") }), 201);
    now("09:32");
    await expectStatus(call("POST", "/api/calendar/replan-from-now", {}), 200);
    expect(turns()).toEqual([[warm, at(MONDAY, "09:30")]]);
    expect(await ahead(practice)).toEqual(["04 12:00-12:30"]);
  });

  it("has no turn while an open sub-Todo of the earlier day has time still to come", async () => {
    const { warm, practice } = await pair();
    const sub = await todo("Stretch", { parentId: warm });
    await expectStatus(write(sub, undefined, { fixedStart: at(MONDAY, "16:00"), fixedDurationMin: 30 }), 200);
    run();
    expect(await ahead(practice)).toEqual(["04 16:30-17:00"]);
    now("09:40");
    run();
    expect(turns()).toEqual([]);
    expect(await ahead(practice)).toEqual(["04 16:30-17:00"]);
  });

  it("has no turn from a sub-Todo that ended on a calendar the day is not on", async () => {
    const { warm, practice } = await pair();
    const { createUser } = await import("../../accounts/users.js");
    const ana = `user:${createUser(db, { email: "ana@example.test", displayName: "Ana", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id}`;
    // The earlier day is on Ana's calendar, still to come, and its sub-Todo is on this one, where its time has ended.
    db.prepare("UPDATE todo_schedule SET owner = ? WHERE todo_id = ?").run(ana, warm);
    db.prepare("UPDATE calendar_work_blocks SET owner = ? WHERE todo_id = ?").run(ana, warm);
    const sub = await todo("Stretch", { parentId: warm });
    await expectStatus(write(sub, undefined, { fixedStart: at(MONDAY, "08:15"), fixedDurationMin: 15 }), 200);
    const repair = () => lib.apply.repairCalendar(db, OWNER, { config: harness.context.getConfig(), now: Date.now() });
    repair();
    now("08:45");
    repair();
    expect(turns()).toEqual([]);
    const { calendarOrders } = await import("../orders/resolve.js");
    const held = () => calendarOrders({ db, config: harness.context.getConfig(), owner: OWNER, now: Date.now() }).orders
      .filter((one) => one.later === practice).map(({ earlier, members, partial }) => ({ earlier, members, partial }));
    expect(held()).toEqual([{ earlier: warm, members: [sub], partial: true }]);
    // Its turn on Ana's calendar is not told here either.
    now("09:40");
    db.prepare("INSERT INTO calendar_turns (todo_id, ended_at) VALUES (?, ?)").run(warm, at(MONDAY, "09:30"));
    expect(held()).toEqual([{ earlier: warm, members: [sub], partial: true }]);
  });

  it("has its turn once the last of its blocks has ended", async () => {
    const { warm } = await pair(120);
    // Two blocks: an hour at 09:00 and one at 16:00.
    db.prepare(`UPDATE calendar_work_blocks SET "end" = ? WHERE todo_id = ?`).run(at(MONDAY, "10:00"), warm);
    db.prepare(`INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, pinned, done_min, reason, version, created_at, updated_at)
      VALUES ('blk_second', ?, ?, ?, ?, 'person', 1, 0, 'Placed', 1, ?, ?)`).run(warm, OWNER, at(MONDAY, "16:00"), at(MONDAY, "17:00"), at(MONDAY, "08:00"), at(MONDAY, "08:00"));
    now("11:00");
    run();
    expect(turns()).toEqual([]);
    now("17:05");
    run();
    expect(turns()).toEqual([[warm, at(MONDAY, "17:00")]]);
  });
});
