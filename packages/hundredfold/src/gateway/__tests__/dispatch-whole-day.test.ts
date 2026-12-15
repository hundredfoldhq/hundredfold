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
/** 00:00 on 20 July 2026: an hour before UTC's in London, four after it in New York. */
const LONDON = "2026-07-19T23:00:00.000Z";
const NEW_YORK = "2026-07-20T04:00:00.000Z";

const at = (instant: string, minutes = 0): void => { vi.setSystemTime(Date.parse(instant) + minutes * MINUTE); };
const zone = (name: string | null, owner = "@operator"): void => store.setOwnerTimeZone(db, owner, name);
const todo = (fields: Record<string, unknown> = {}): string => workItems.createWorkItem({ title: "whole day", ...fields } as never).id;
const arm = (id: string, when: string) => call("POST", `/api/work-items/${id}/dispatch`, { at: when });
const edit = (id: string, patch: Record<string, unknown>) =>
  call("PATCH", `/api/work-items/${id}`, { ...patch, expectedVersion: workItems.getWorkItem(id)!.version });
const armedAt = (id: string) => schedule.scheduledDispatchOf(db, id)?.at;
const started = (id: string): boolean => {
  fire.fireDueDispatchSchedules(context);
  return registry.listSessionsByWorkItem(id).length > 0;
};
const held = (id: string): boolean => holds.startDateHold(workItems.getWorkItem(id)!, Date.now()) !== undefined;

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
  schedule = await import("../../work-items/dispatch-schedule.js");
  fire = await import("../dispatch-schedule-fire.js");
  store = await import("../../calendar/store.js");
  precision = await import("../../calendar/precision.js");
  holds = await import("../../work-items/start-date.js");
  (await import("../../calendar/start-instant.js")).readZoneConfig(() => ({ calendar: { timeZone: "UTC" } }) as never);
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
  it.each([["Europe/London", LONDON], ["America/New_York", NEW_YORK], ["UTC", "2026-07-20T00:00:00.000Z"]])(
    "in %s fires as the day begins there, when the hold lifts too, and not a minute before", async (name, begins) => {
      zone(name);
      const id = todo();
      expect((await arm(id, "2026-07-20")).body).toEqual({ scheduled: true, workItemId: id, at: begins });
      const { body } = await call("GET", `/api/work-items/${id}`);
      expect(body.scheduledDispatch).toEqual({ at: begins, by: "operator" });
      expect(body.workItem).toMatchObject({ startAt: "2026-07-20T00:00:00.000Z", startDateOnly: true });
      at(begins, -1);
      expect([held(id), started(id)]).toEqual([true, false]);
      at(begins);
      expect([held(id), started(id)]).toEqual([false, true]);
    });

  it("begins at the first minute of a day whose midnight a clock change skips", async () => {
    at("2026-08-20T12:00:00.000Z");
    zone("America/Santiago");
    const id = todo();
    // Chile's clocks go from 00:00 to 01:00 on 6 September 2026.
    expect((await arm(id, "2026-09-06")).body.at).toBe("2026-09-06T04:00:00.000Z");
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
    expect(workItems.listWorkItemEvents(id).some((event) => event.kind === "dispatch_schedule_cancelled")).toBe(true);
  });

  it("moving it to a whole day that has begun starts it at once", async () => {
    const id = todo();
    await arm(id, "2026-07-20T09:00:00Z");
    await edit(id, { startAt: "2026-07-10" });
    expect(started(id)).toBe(true);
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
it("a dispatch already armed at 00:00 UTC keeps the instant it was armed for", async () => {
  const { backfillDateOnly, DATE_ONLY_BACKFILL_MARKER } = await import("../../calendar/backfill.js");
  const midnight = "2026-07-20T00:00:00.000Z";
  const [armed, plain] = [todo({ startAt: midnight }), todo({ startAt: midnight })];
  schedule.armDispatchSchedule(db, armed, "operator", null);
  db.prepare("DELETE FROM meta WHERE key = ?").run(DATE_ONLY_BACKFILL_MARKER);
  backfillDateOnly(db);
  expect([precision.readDateOnly(db, armed).start, precision.readDateOnly(db, plain).start]).toEqual([false, true]);
  expect(armedAt(armed)).toBe(midnight);
});
