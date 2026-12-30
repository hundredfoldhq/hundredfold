import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, schedule, settle, startCalendar, stopCalendar } from "./placement-harness.js";

/**
 * `GET /api/calendar` tells what is overdue whatever dates were asked for, and on each deadline when its Todo's next unfinished
 * block starts and which AI employee holds it. The clock is Monday 4 January 2027, 08:00 in London (UTC in winter).
 */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];

beforeAll(async () => {
  ({ db } = await startCalendar());
});
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  db.prepare("UPDATE calendar_owners SET time_zone = 'Europe/London'").run();
});

interface Row { todoId: string; title: string; dueAt: string; dateOnly: boolean; kind: string; state: string | null; nextBlock: string | null; employee: string | null }
const read = async (from = MONDAY, to = MONDAY) => (await expectStatus(call("GET", `/api/calendar?from=${from}&to=${to}`), 200)) as { overdue: Row[]; deadlines: Row[] };
const titles = (rows: readonly Row[]) => rows.map((row) => row.title);

describe("overdue", () => {
  it("lists a timed deadline once its instant has passed, and not before", async () => {
    await createTodo({ title: "passed", dueAt: at(MONDAY, "07:59") });
    await createTodo({ title: "later today", dueAt: at(MONDAY, "17:00") });
    await createTodo({ title: "next week", dueAt: at("2027-01-11", "17:00") });
    expect(titles((await read()).overdue)).toEqual(["passed"]);
    vi.setSystemTime(new Date(at(MONDAY, "17:01")));
    expect(titles((await read()).overdue)).toEqual(["passed", "later today"]);
  });

  it("lists a date-only deadline once its day is over, so one due today is not", async () => {
    await createTodo({ title: "yesterday", dueAt: "2027-01-03" });
    await createTodo({ title: "today", dueAt: MONDAY });
    await createTodo({ title: "tomorrow", dueAt: "2027-01-05" });
    const { overdue } = await read();
    expect(overdue.map((row) => [row.title, row.dateOnly])).toEqual([["yesterday", true]]);
    // The day is over at midnight in the calendar's zone, with nothing else changed.
    vi.setSystemTime(new Date(at("2027-01-05", "00:01")));
    expect(titles((await read()).overdue)).toEqual(["yesterday", "today"]);
  });

  it("reads the end of a day in the calendar's time zone", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { timeZone: "Pacific/Auckland" }), 200);
    try {
      await createTodo({ title: "dated", dueAt: MONDAY });
      // 11:30 UTC on Monday is 00:30 on Tuesday in Auckland (UTC+13), where Monday is over; in London it is not.
      vi.setSystemTime(new Date(at(MONDAY, "11:30")));
      expect(titles((await read()).overdue)).toEqual(["dated"]);
      await expectStatus(call("PATCH", "/api/calendar/settings", { timeZone: "Europe/London" }), 200);
      expect(titles((await read()).overdue)).toEqual([]);
    } finally {
      await call("PATCH", "/api/calendar/settings", { timeZone: null });
    }
  });

  it("says each is missed, oldest first, with the same fields as a deadline, whatever dates were asked for", async () => {
    await createTodo({ title: "newer", dueAt: at("2027-01-02", "09:00") });
    const older = await createTodo({ title: "older", dueAt: "2026-10-01" });
    await createTodo({ title: "closed", dueAt: "2026-10-02" }).then((id) => call("PUT", `/api/work-items/${id}/status`, { status: "cancelled", note: "no" }));
    for (const [from, to] of [[MONDAY, MONDAY], ["2027-02-01", "2027-02-10"], ["2026-01-01", "2026-01-02"]] as const) {
      const { overdue } = await read(from, to);
      expect(overdue.map((row) => [row.title, row.state]), `${from}..${to}`).toEqual([["older", "missed"], ["newer", "missed"]]);
    }
    expect((await read()).overdue[0]).toEqual({
      todoId: older, title: "older", dueAt: expect.stringMatching(/^2026-10-01/), dateOnly: true, kind: "soft", state: "missed", nextBlock: null, employee: null,
    });
  });

  it("leaves out a repeat's period end, which nobody set as a deadline", async () => {
    const reply = await expectStatus(call("POST", "/api/calendar/series", {
      board: "platform", template: { title: "Weekly review", estimateMin: 60 }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY,
    }), 201);
    expect(reply.series.id).toBeTruthy();
    await createTodo({ title: "set by a person", dueAt: MONDAY });
    vi.setSystemTime(new Date(at("2027-01-05", "08:00")));
    const { overdue } = await read("2027-01-05", "2027-01-05");
    expect(titles(overdue)).toEqual(["set by a person"]);
  });
});

describe("nextBlock", () => {
  const block = async (todoId: string, day: string, from: string, to: string, doneMin = 0) => {
    const made = await expectStatus(call("POST", "/api/calendar/blocks", { todoId, start: at(day, from), end: at(day, to) }), 201);
    // Written on the row: marking the Todo's only work done through the route would close it, and these are about open ones.
    if (doneMin > 0) db.prepare("UPDATE calendar_work_blocks SET done_min = ? WHERE id = ?").run(doneMin, made.block.id);
  };
  const open = async (title: string, dueAt: string) => {
    const id = await createTodo({ title, dueAt });
    await schedule(id, { autoSchedule: false });
    return id;
  };

  it("is when the next unfinished block that has not ended starts", async () => {
    const id = await open("blocked", "2027-01-20");
    await block(id, "2027-01-04", "06:00", "07:00");
    await block(id, "2027-01-05", "10:00", "11:00", 60);
    await block(id, "2027-01-06", "14:00", "15:00");
    await block(id, "2027-01-07", "09:00", "10:00");
    await settle();
    const { deadlines } = await read("2027-01-04", "2027-01-31");
    expect(deadlines.find((row) => row.todoId === id)?.nextBlock).toBe(at("2027-01-06", "14:00"));
  });

  it("counts a block that has begun and has not ended, and says null when none is left", async () => {
    const begun = await open("begun", "2027-01-20");
    await block(begun, MONDAY, "07:30", "09:00");
    const finished = await open("finished", "2027-01-20");
    await block(finished, MONDAY, "09:00", "10:00", 60);
    await open("none", "2027-01-20");
    await settle();
    const { deadlines } = await read(MONDAY, "2027-01-31");
    expect(Object.fromEntries(deadlines.map((row) => [row.title, row.nextBlock]))).toEqual({ begun: at(MONDAY, "07:30"), finished: null, none: null });
  });

  it("is on what is overdue too, and does not depend on the range", async () => {
    const id = await createTodo({ title: "late", dueAt: "2027-01-02" });
    await schedule(id, { autoSchedule: false });
    await block(id, "2027-02-02", "10:00", "11:00");
    await settle();
    expect((await read("2027-01-04", "2027-01-05")).overdue[0]).toMatchObject({ title: "late", nextBlock: at("2027-02-02", "10:00") });
  });
});

describe("employee", () => {
  it("is the AI employee holding a Todo when no person is assigned, else null", async () => {
    const give = async (title: string, dueAt: string, assignee: string) => {
      const id = await createTodo({ title, dueAt });
      await expectStatus(call("POST", `/api/work-items/${id}/assign`, { assignee }), 200);
      return id;
    };
    await give("held", "2027-01-02", "route-worker");
    await createTodo({ title: "nobody", dueAt: "2027-01-02" });
    const person = await give("person", "2027-01-02", "route-worker");
    const { workItem } = await expectStatus(call("GET", `/api/work-items/${person}`), 200);
    await expectStatus(call("PATCH", `/api/work-items/${person}`, { humanAssignee: "@operator", expectedVersion: workItem.version }), 200);
    await give("operator", MONDAY, "@operator");
    const { overdue, deadlines } = await read("2027-01-02", "2027-01-05");
    const by = (rows: Row[]) => Object.fromEntries(rows.map((row) => [row.title, row.employee]));
    expect(by(overdue)).toEqual({ held: "route-worker", nobody: null, person: null });
    expect(by(deadlines)).toEqual({ held: "route-worker", nobody: null, person: null, operator: null });
  });
});
