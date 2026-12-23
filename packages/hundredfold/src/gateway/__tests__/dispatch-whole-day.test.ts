import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, context, startRouteHarness, stopRouteHarness, type Registry, type WorkItems } from "./todo-route-harness.js";

/**
 * Call C43: a dispatch armed on a start date that names a whole day fires at 00:00 of that day in the zone of the
 * calendar the Todo is on, and the hold on starting it lifts at the same moment.
 */

let registry: Registry;
let workItems: WorkItems;
let schedule: typeof import("../../work-items/dispatch-schedule.js");
let fire: typeof import("../dispatch-schedule-fire.js");
let store: typeof import("../../calendar/store.js");
let precision: typeof import("../../calendar/precision.js");
let holds: typeof import("../../work-items/start-date.js");
let db: import("better-sqlite3").Database;

const MINUTE = 60_000;
/** The zone of whoever has set none. */
const instanceZone = "Asia/Tokyo";
/** 00:00 on 20 July 2026: an hour before UTC's in London, four after it in New York. */
const LONDON = "2026-07-19T23:00:00.000Z";
const NEW_YORK = "2026-07-20T04:00:00.000Z";

const at = (instant: string, minutes = 0): void => { vi.setSystemTime(Date.parse(instant) + minutes * MINUTE); };
const zone = (name: string | null, owner = "@operator"): void => store.setOwnerTimeZone(db, owner, name);
const todo = (fields: Record<string, unknown> = {}): string => workItems.createWorkItem({ title: "whole day", ...fields } as never).id;
const arm = (id: string, when: string) => call("POST", `/api/work-items/${id}/dispatch`, { at: when });
const edit = (id: string, patch: Record<string, unknown>) =>
  call("PATCH", `/api/work-items/${id}`, { ...patch, expectedVersion: workItems.getWorkItem(id)!.version });
const armedAt = (id: string) => schedule.armedDispatchOf(db, id)?.at;
const starts = (id: string): number => {
  fire.fireDueDispatchSchedules(context);
  return registry.listSessionsByWorkItem(id).length;
};
const held = (id: string): boolean => holds.startDateHold(workItems.getWorkItem(id)!, Date.now()) !== undefined;

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
  schedule = await import("../../work-items/dispatch-schedule.js");
  fire = await import("../dispatch-schedule-fire.js");
  store = await import("../../calendar/store.js");
  precision = await import("../../calendar/precision.js");
  holds = await import("../../work-items/start-date.js");
  (await import("../../calendar/start-instant.js")).readZoneConfig(() => ({ calendar: { timeZone: instanceZone } }) as never);
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);
afterAll(stopRouteHarness);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-07-10T12:00:00.000Z");
  zone("Europe/London");
});
afterEach(() => { vi.useRealTimers(); });

describe("a dispatch armed on a whole day", () => {
  it.each([
    ["Pacific/Auckland", "2026-07-19T12:00:00.000Z"], ["Europe/London", LONDON], ["America/New_York", NEW_YORK], [null, "2026-07-19T15:00:00.000Z"],
  ])("for an owner whose zone is %s fires once, as the day begins there, when the hold lifts too, and not a minute before", async (name, begins) => {
    zone(name);
    const id = todo();
    expect((await arm(id, "2026-07-20")).status).toBe(200);
    at(begins, -1);
    expect([held(id), starts(id)]).toEqual([true, 0]);
    at(begins);
    expect([held(id), starts(id)]).toEqual([false, 1]);
    at(begins, 24 * 60);
    expect(starts(id)).toBe(1);
  });

  it("is told to readers as the day, since the instant would say what time zone its calendar keeps", async () => {
    const id = todo();
    expect((await arm(id, "2026-07-20")).body).toEqual({ scheduled: true, workItemId: id, at: "2026-07-20" });
    const { body } = await call("GET", `/api/work-items/${id}`);
    expect(body.scheduledDispatch).toEqual({ at: "2026-07-20", by: "operator" });
    expect(body.workItem).toMatchObject({ startAt: "2026-07-20T00:00:00.000Z", startDateOnly: true });
    expect((await edit(id, { startAt: "2026-07-21" })).body.scheduledDispatch.at).toBe("2026-07-21");
    expect((await arm(id, "2026-07-22")).body.at).toBe("2026-07-22");
    at("2026-07-21T23:00:00.000Z");
    expect(starts(id)).toBe(1);
    const told = workItems.listWorkItemEvents(id).filter((event) => event.kind.startsWith("dispatch_schedule")).map(({ kind, detail }) => [kind, detail?.at, detail?.previousAt]);
    expect(told).toEqual([
      ["dispatch_scheduled", "2026-07-20", undefined], ["dispatch_scheduled", "2026-07-22", "2026-07-21"], ["dispatch_schedule_fired", "2026-07-22", undefined],
    ]);
  });

  it("says it is late for a time alone: for a day that would give away when the day began", async () => {
    const late = async (when: string, start?: () => never): Promise<Record<string, unknown>> => {
      at("2026-07-10T12:00:00.000Z");
      const id = todo();
      await arm(id, when);
      at(LONDON, 9 * 60);
      fire.fireDueDispatchSchedules(context, start ? { start } : {});
      return workItems.listWorkItemEvents(id).at(-1)!.detail!;
    };
    const skipped = async (): Promise<Record<string, unknown>> => {
      at("2026-07-10T12:00:00.000Z");
      const id = todo();
      await arm(id, "2026-07-20");
      db.prepare("UPDATE work_items SET status = 'blocked' WHERE id = ?").run(id);
      at(LONDON, 9 * 60);
      fire.fireDueDispatchSchedules(context);
      return workItems.listWorkItemEvents(id).at(-1)!.detail!;
    };
    const broken = () => { throw new Error("no engine"); };
    expect(await late("2026-07-20", broken)).toEqual({ at: "2026-07-20", by: "operator", error: "no engine" });
    expect(await skipped()).toEqual({ at: "2026-07-20", by: "operator", status: "blocked", reason: expect.any(String) });
    expect(await late("2026-07-20")).toEqual({ at: "2026-07-20", by: "operator", sessionId: expect.any(String) });
    expect(await late(LONDON)).toMatchObject({ at: LONDON, lateMs: 9 * 60 * MINUTE });
  });

  it("begins at the first minute of a day whose midnight a clock change skips", async () => {
    at("2026-08-20T12:00:00.000Z");
    zone("America/Santiago");
    const id = todo();
    // Chile's clocks go from 00:00 to 01:00 on 6 September 2026.
    await arm(id, "2026-09-06");
    expect(armedAt(id)).toBe("2026-09-06T04:00:00.000Z");
  });

  it("is on the calendar of the Todo's person, and moves with the zone, the day and the calendar", async () => {
    zone("America/New_York", "user:usr_away");
    const id = todo();
    await arm(id, "2026-07-20");
    expect(armedAt(id)).toBe(LONDON);
    db.prepare("INSERT INTO todo_schedule (todo_id, owner, updated_at) VALUES (?, 'user:usr_away', ?)").run(id, LONDON);
    expect(armedAt(id)).toBe(NEW_YORK);
    zone("Europe/London", "user:usr_away");
    expect(armedAt(id)).toBe(LONDON);
    await edit(id, { startAt: "2026-07-21" });
    expect(armedAt(id)).toBe("2026-07-20T23:00:00.000Z");
  });

  it("is what the ticker wakes for, ahead of a later time", async () => {
    db.exec("DELETE FROM work_item_dispatch_schedules");
    const [whole, timed] = [todo(), todo()];
    await arm(timed, "2026-07-19T23:30:00Z");
    await arm(whole, "2026-07-20");
    expect(schedule.nextDispatchScheduleAt(db)).toBe(Date.parse(LONDON));
    expect(schedule.listDueDispatchSchedules(db, new Date(LONDON)).map((row) => row.workItemId)).toEqual([whole]);
    expect(schedule.claimDispatchSchedule(db, whole, new Date(Date.parse(LONDON) - 1))).toBeUndefined();
    expect(schedule.claimDispatchSchedule(db, whole, new Date(LONDON))?.at).toBe(LONDON);
  });

  it("starts now when the day has begun, and is refused as a time without a zone is", async () => {
    const id = todo();
    expect((await arm(id, "2026-07-10")).status).toBe(201);
    expect((await arm(todo(), "2026-07-20T09:00")).status).toBe(400);
    expect((await arm(todo(), "2026-02-30")).status).toBe(400);
  });
});

// The ticker sleeps until the earliest instant it knew of, so a change that brings one nearer has to wake it.
it("the ticker is woken by whatever moves a whole day's instant, and not by a deadline", async () => {
  const id = todo({ startAt: "2026-07-20T00:00:00.000Z" });
  const heard = vi.fn();
  const stop = schedule.onDispatchScheduleChanged(heard);
  const wakes = async (change: () => unknown): Promise<boolean> => {
    heard.mockClear();
    await change();
    await new Promise((resolve) => setImmediate(resolve));
    return heard.mock.calls.length > 0;
  };
  const people = await import("../../work-items/todo-people.js");
  const fields = await import("../../calendar/todo-schedule.js");
  const person = (write: () => unknown) => wakes(() => db.transaction(() => void write())());
  try {
    expect({
      zone: await wakes(() => zone("Pacific/Auckland")),
      person: await person(() => people.writeTodoPerson(db, id, "@operator", "operator", LONDON)),
      noPerson: await person(() => people.clearTodoPerson(db, id)),
      calendar: await wakes(() => fields.writeScheduleFields(db, id, { ...fields.readScheduleFields(db, id), owner: "user:usr_away" }, LONDON)),
      wholeDay: await wakes(() => edit(id, { startAt: "2026-07-20" })),
      deadline: await wakes(() => edit(id, { dueAt: "2026-07-30", dueDateOnly: true })),
    }).toEqual({ zone: true, person: true, noPerson: true, calendar: true, wholeDay: true, deadline: false });
  } finally {
    stop();
  }
});

describe("arming, moving and clearing", () => {
  it("a time replaces a whole day, and a press or a cleared date leaves no whole day behind", async () => {
    const id = todo({ startAt: "2026-07-20", startDateOnly: true });
    await arm(id, "2026-07-20T09:00:00Z");
    expect(precision.readDateOnly(db, id).start).toBe(false);
    expect(armedAt(id)).toBe("2026-07-20T09:00:00.000Z");
    await arm(id, "2026-07-20");
    expect((await call("POST", `/api/work-items/${id}/dispatch`, {})).status).toBe(201);
    expect([workItems.getWorkItem(id)!.startAt, precision.readDateOnly(db, id).start, armedAt(id)]).toEqual([null, false, undefined]);
  });

  it("clearing the date disarms it, and says so", async () => {
    const id = todo();
    await arm(id, "2026-07-20");
    expect((await edit(id, { startAt: null })).body).not.toHaveProperty("scheduledDispatch");
    expect(armedAt(id)).toBeUndefined();
    expect(workItems.listWorkItemEvents(id).find((event) => event.kind === "dispatch_schedule_cancelled")?.detail).toEqual({ at: "2026-07-20", reason: "start date cleared" });
  });

  it("moving it to a whole day that has begun starts it at once", async () => {
    const id = todo();
    await arm(id, "2026-07-20T09:00:00Z");
    await edit(id, { startAt: "2026-07-10" });
    expect(starts(id)).toBe(1);
  });

  it("may be at a time on the day a whole-day deadline falls, and not after it, read in the writer's zone", async () => {
    const id = todo({ dueAt: "2026-07-20", dueDateOnly: true });
    expect((await arm(id, "2026-07-20T22:59:00Z")).status).toBe(200);
    expect((await arm(id, "2026-07-20")).status).toBe(200);
    expect((await arm(id, "2026-07-20T23:00:00Z")).status).toBe(400);
    expect((await arm(id, "2026-07-21")).status).toBe(400);
    expect((await edit(id, { dueAt: "2026-07-19" })).status).toBe(400);
  });
});

it("the hold names a whole day as the day it is", () => {
  const id = todo({ startAt: "2026-07-20", startDateOnly: true });
  expect(holds.startDateHold(workItems.getWorkItem(id)!, Date.now())).toContain("has a start date of 2026-07-20 and");
});

// An instance upgraded from a build that had scheduled dispatches and no whole days.
it("a dispatch armed at 00:00 UTC before the upgrade keeps its instant, and no later boot makes its date a whole day", async () => {
  const { backfillDateOnly, DATE_ONLY_BACKFILL_MARKER } = await import("../../calendar/backfill.js");
  const midnight = "2026-07-20T00:00:00.000Z";
  const [fired, disarmed, plain] = [todo({ startAt: midnight }), todo({ startAt: midnight }), todo({ startAt: midnight })];
  const wholeDays = () => [fired, disarmed, plain].map((id) => precision.readDateOnly(db, id).start);
  for (const id of [fired, disarmed]) schedule.armDispatchSchedule(db, id, "operator", null);
  db.prepare("DELETE FROM meta WHERE key = ?").run(DATE_ONLY_BACKFILL_MARKER);
  backfillDateOnly(db);
  expect(wholeDays()).toEqual([false, false, true]);
  expect([armedAt(fired), armedAt(disarmed)]).toEqual([midnight, midnight]);
  // Booted again with both armed, then with neither.
  backfillDateOnly(db);
  at(midnight);
  schedule.disarmDispatchSchedule(db, disarmed);
  expect(starts(fired)).toBe(1);
  backfillDateOnly(db);
  expect(wholeDays()).toEqual([false, false, true]);
});
