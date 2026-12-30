import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, schedule, settle, spans, startCalendar, stopCalendar, type Block } from "./placement-harness.js";
import { DAY_MS, LOOK_BACK_MS } from "../time.js";

/** A Todo done before its time on the calendar began keeps its place there, and gives the time up to other work. */

const TUESDAY = "2027-01-05";
let h: Awaited<ReturnType<typeof startCalendar>>;

beforeAll(async () => {
  h = await startCalendar();
  await createTodo({ title: "seed", department: "platform" });
}, 60_000);
afterAll(stopCalendar);
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  for (const table of ["calendar_series", "calendar_occurrences"]) h.db.prepare(`DELETE FROM ${table}`).run();
});

const move = async (id: string, status: string) => {
  await expectStatus(call("PUT", `/api/work-items/${id}/status`, { status }), 200);
  vi.setSystemTime(Date.now() + 1_000);
  await settle();
};
const repairAt = (day: string, time: string) => {
  vi.setSystemTime(new Date(at(day, time)));
  h.repair.run("@operator");
};
const place = (todoId: string, from: string, to: string) =>
  expectStatus(call("POST", "/api/calendar/blocks", { todoId, start: at(MONDAY, from), end: at(MONDAY, to) }), 201);
const plan = async (id: string) => spans(await blocksOf(id));
const fixedAt = async (title: string, time: string) => {
  const id = await createTodo({ title });
  await schedule(id, { fixedStart: at(MONDAY, time), fixedDurationMin: 60 });
  return id;
};
const repeat = async (body: Record<string, unknown> = {}) => {
  const { series } = await expectStatus(call("POST", "/api/calendar/series", {
    board: "platform", template: { title: "Stretch", estimateMin: 60 }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY, stackLimit: 20, ...body,
  }), 201);
  await settle();
  return series.occurrences[0].todoId as string;
};
const toCome = async () => ((await readCalendar(TUESDAY, "2027-01-07")).previews as Block[]).map(({ start, end }) => spans([{ start, end }])[0]);

describe("a repeating Todo done before its time", () => {
  it.each([
    ["at a fixed time", { fixedTime: "14:00" }, "04 14:00-15:00"],
    ["at the time the calendar gave it", {}, "04 09:00-10:00"],
  ])("%s, stays there, and those to come are as they were", async (_, how, when) => {
    const id = await repeat(how);
    const [before] = await blocksOf(id);
    expect(spans([before!])).toEqual([when]);
    const next = await toCome();
    expect(next).toHaveLength(3);
    await move(id, "done");
    expect((await blocksOf(id)).map((block) => block.id)).toEqual([before!.id]);
    expect(await plan(id)).toEqual([when]);
    expect(await toCome()).toEqual(next);
  });

  it("is still there, at its whole length, as its time comes and once it has gone", async () => {
    const id = await repeat({ fixedTime: "14:00" });
    await move(id, "done");
    for (const [day, time] of [[MONDAY, "14:20"], [MONDAY, "16:00"], [TUESDAY, "10:00"]] as const) {
      repairAt(day, time);
      expect(await plan(id), `${day} ${time}`).toEqual(["04 14:00-15:00"]);
    }
  });

  it("goes when it is skipped", async () => {
    const id = await repeat({ fixedTime: "14:00" });
    await expectStatus(call("POST", `/api/calendar/occurrences/${id}/skip`, {}), 200);
    await settle();
    expect(await plan(id)).toEqual([]);
  });
});

describe("any other Todo done before its time", () => {
  it.each([
    ["with a fixed time", () => fixedAt("Call", "14:00"), "04 14:00-15:00"],
    ["placed by hand", async () => { const id = await createTodo({ title: "By hand" }); await place(id, "14:00", "15:00"); return id; }, "04 14:00-15:00"],
    ["planned by the calendar", () => planned("Planned", { estimateMin: 60 }), "04 09:00-10:00"],
  ])("%s, stays where it was; cancelled, it goes", async (_, make, when) => {
    const done = await make();
    await settle();
    expect(await plan(done)).toEqual([when]);
    await move(done, "done");
    expect(await plan(done)).toEqual([when]);
    await move(done, "backlog");
    expect(await plan(done)).toEqual([when]);
    await move(done, "cancelled");
    expect(await plan(done)).toEqual([]);
  });

  it("holds no time: work moves up into it, the day has that much more room, and nothing is said to clash", async () => {
    const [first, second] = [await planned("First", { estimateMin: 60 }), await planned("Second", { estimateMin: 60 })];
    const loadOf = async () => ((await readCalendar()).days as Array<{ date: string; plannedMin: number }>).find((day) => day.date === MONDAY)!.plannedMin;
    expect(await loadOf()).toBe(120);
    await move(first, "done");
    expect(await plan(first)).toEqual(["04 09:00-10:00"]);
    expect(await plan(second)).toEqual(["04 09:00-10:00"]);
    expect(await loadOf()).toBe(60);
    const call14 = await fixedAt("Call", "14:00");
    await move(call14, "done");
    await fixedAt("Another call", "14:00");
    expect((await readCalendar()).atRisk).toEqual([]);
  });

  describe("opened again", () => {
    const closedTogether = async (gapMs: number) => {
      const [a, b] = [await planned("A", { estimateMin: 60 }), await planned("B", { estimateMin: 60 })];
      const c = await createTodo({ title: "C" });
      await place(c, "14:00", "15:00");
      vi.setSystemTime(Date.now() + 20_000);
      await settle();
      const set = (id: string) => expectStatus(call("PUT", `/api/work-items/${id}/status`, { status: "done" }), 200);
      await set(c);
      if (gapMs > 0) { await settle(); vi.setSystemTime(Date.now() + gapMs); }
      await set(a);
      // The repair answers the close a moment later, and time then passes.
      await settle();
      vi.setSystemTime(Date.now() + 60_000);
      expect([await plan(a), await plan(b), await plan(c)]).toEqual([["04 09:00-10:00"], ["04 09:00-10:00"], ["04 14:00-15:00"]]);
      return { a, b, c };
    };
    const reopen = async (id: string, how: object) => {
      await expectStatus(call("PUT", `/api/work-items/${id}/status`, { status: "backlog", ...how }), 200);
      await settle();
      vi.setSystemTime(Date.now() + 60_000);
      h.repair.run("@operator");
    };

    it.each([
      ["its close undone", { undoClose: true }, 2_000], ["opened again", {}, 2_000],
      ["its close undone, both closed at once", { undoClose: true }, 0], ["opened again, both closed at once", {}, 0],
    ])("%s, leaves what another Todo's close moved, and that Todo still puts it back", async (_, how, gapMs) => {
      const { a, b, c } = await closedTogether(gapMs);
      await reopen(c, how);
      expect([await plan(a), await plan(b), await plan(c)]).toEqual([["04 09:00-10:00"], ["04 09:00-10:00"], ["04 14:00-15:00"]]);
      await reopen(a, how);
      expect([await plan(a), await plan(b)]).toEqual([["04 09:00-10:00"], ["04 10:00-11:00"]]);
    });

    it.each([["its close undone", { undoClose: true }], ["opened again", {}]])(
      "%s, has its own time back when another Todo closed just after gave up the same time", async (_, how) => {
        const ids: string[] = [];
        for (const title of ["A", "B", "Next", "After"]) ids.push(await planned(title, { estimateMin: 60 }));
        const plans = () => Promise.all(ids.map(plan));
        vi.setSystemTime(Date.now() + 20_000);
        await settle();
        for (const id of ids.slice(0, 2)) {
          await expectStatus(call("PUT", `/api/work-items/${id}/status`, { status: "done" }), 200);
          await settle();
          vi.setSystemTime(Date.now() + 1_500);
        }
        // B had moved up into A's hour by the time it was done.
        expect(await plans()).toEqual([["04 09:00-10:00"], ["04 09:00-10:00"], ["04 09:00-10:00"], ["04 10:00-11:00"]]);
        await reopen(ids[0]!, how);
        expect(await plans()).toEqual([["04 09:00-10:00"], ["04 09:00-10:00"], ["04 10:00-11:00"], ["04 11:00-12:00"]]);
      });

    it.each([
      ["work placed by hand", "hand", {}], ["an event", "event", {}],
      ["work placed by hand, its close undone", "hand", { undoClose: true }], ["an event, its close undone", "event", { undoClose: true }],
    ])("keeps what was marked done on a fixed time that now has %s over it", async (_, what, how) => {
      const id = await fixedAt("Call", "14:00");
      await settle();
      const [block] = await blocksOf(id);
      const mark = () => expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 60 }), 200);
      const progress = () => h.db.prepare("SELECT progress_min FROM todo_schedule WHERE todo_id = ?").pluck().get(id);
      await mark();
      vi.setSystemTime(Date.now() + 1_000);
      await settle();
      if (what === "hand") await place(await createTodo({ title: "Other" }), "14:30", "15:30");
      else await expectStatus(call("POST", "/api/calendar/busy", { kind: "event", title: "Visit", start: at(MONDAY, "14:30"), end: at(MONDAY, "15:00") }), 201);
      await reopen(id, how);
      expect((await blocksOf(id)).map((one) => [one.id, one.doneMin])).toEqual([[block!.id, 60]]);
      expect(progress()).toBe(60);
      await mark();
      expect(progress()).toBe(60);
    });
  });

  describe("whose work was marked done early while it stays open", () => {
    /** Its sub-Todo is open, so it can't be closed. */
    const markedEarly = async () => {
      const id = await createTodo({ title: "Parent" });
      await createTodo({ title: "Child", parentId: id });
      const { block } = await place(id, "14:00", "15:00");
      await expectStatus(call("PATCH", `/api/calendar/blocks/${block.id}`, { doneMin: 60 }), 200);
      return id;
    };

    it.each(["work placed by hand", "an event"])("goes when its mark is undone and %s has taken its time since", async (what) => {
      const id = await createTodo({ title: "Parent" });
      await createTodo({ title: "Child", parentId: id });
      const { block } = await place(id, "14:00", "15:00");
      const { changeId } = await expectStatus(call("PATCH", `/api/calendar/blocks/${block.id}`, { doneMin: 60 }), 200);
      vi.setSystemTime(Date.now() + 20_000);
      await settle();
      const other = await createTodo({ title: "Other" });
      if (what === "an event") await expectStatus(call("POST", "/api/calendar/busy", { kind: "event", title: "Visit", start: at(MONDAY, "14:30"), end: at(MONDAY, "15:00") }), 201);
      else await place(other, "14:30", "15:30");
      vi.setSystemTime(Date.now() + 1_000);
      await settle();
      expect(await plan(id)).toEqual(["04 14:00-15:00"]);
      await expectStatus(call("POST", `/api/calendar/changes/${changeId}/undo`, {}), 200);
      vi.setSystemTime(Date.now() + 1_000);
      await settle();
      expect(await plan(id)).toEqual([]);
      expect(await plan(other)).toEqual(what === "an event" ? [] : ["04 14:30-15:30"]);
      expect((await readCalendar()).atRisk).toEqual([]);
    });

    it("has no next time on its card", async () => {
      const id = await markedEarly();
      const { planned: next } = await expectStatus(call("GET", `/api/calendar/planned?ids=${id}`), 200);
      expect(next).toEqual({});
    });

    it("holds none of its time once that has passed either", async () => {
      const id = await markedEarly();
      const { holdingBlocks, doneAhead } = await import("../done-ahead.js");
      for (const time of ["08:00", "14:02", "14:57", "15:01", "17:00"]) {
        const now = Date.parse(at(MONDAY, time));
        expect([holdingBlocks(h.db, "@operator", now), doneAhead(h.db, "@operator", now).map(({ todoId }) => todoId)], time).toEqual([[], [id]]);
      }
    });

    it("is looked up in the record for as long as Google's calendar is written, and is history after that", async () => {
      const id = await markedEarly();
      const { holdingBlocks, doneAhead } = await import("../done-ahead.js");
      const end = Date.parse(at(MONDAY, "15:00"));
      const lookups = (now: number) => {
        const prepare = vi.spyOn(h.db, "prepare");
        const ahead = doneAhead(h.db, "@operator", now).length;
        const count = prepare.mock.calls.filter(([sql]) => sql.includes("calendar_changes")).length;
        prepare.mockRestore();
        return { ahead, count };
      };
      expect(lookups(end + LOOK_BACK_MS)).toEqual({ ahead: 1, count: 1 });
      expect(lookups(end + LOOK_BACK_MS + 2 * DAY_MS)).toEqual({ ahead: 0, count: 0 });
      expect(holdingBlocks(h.db, "@operator", end + LOOK_BACK_MS + 2 * DAY_MS).map(({ todoId }) => todoId)).toEqual([id]);
    });
  });

  it("is not taken off to make room for what an undo puts back over it", async () => {
    const other = await createTodo({ title: "Other" });
    const { block } = await place(other, "09:00", "10:00");
    await expectStatus(call("DELETE", `/api/calendar/blocks/${block.id}`, {}), 200);
    await settle();
    const done = await planned("Done", { estimateMin: 60 });
    expect(await plan(done)).toEqual(["04 09:00-10:00"]);
    await move(done, "done");
    const removal = h.db.prepare("SELECT id FROM calendar_changes WHERE entity_id = ? AND after IS NULL").pluck().get(block.id);
    await expectStatus(call("POST", `/api/calendar/changes/${removal}/undo`, {}), 200);
    expect(await plan(other)).toEqual(["04 09:00-10:00"]);
    expect(await plan(done)).toEqual(["04 09:00-10:00"]);
  });
});
