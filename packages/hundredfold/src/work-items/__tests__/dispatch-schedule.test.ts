import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

/** The storage half of a scheduled dispatch: an arm bit beside the Todo's start date, claimed by deleting it, dropped when
 *  the date is gone, and carried by the pen that edits the date. */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-dispatch-schedule-"));

let store: typeof import("../store.js");
let schedule: typeof import("../dispatch-schedule.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  schedule = await import("../dispatch-schedule.js");
  db = (await import("../../shared/db.js")).initDb();
});

const AT = "2026-12-20T09:00:00.000Z";
const BEFORE = new Date("2026-12-20T08:59:59.000Z");
const AFTER = new Date("2026-12-20T09:00:05.000Z");

function armed(startAt = AT, by = "operator") {
  const item = store.createWorkItem({ title: `armed ${startAt}`, startAt });
  schedule.armDispatchSchedule(db, item.id, by, "usr_1", new Date("2026-12-19T00:00:00Z"));
  return item;
}

describe("the arm beside a start date", () => {
  it("reads as {at, by} from the start date, singly and for a page", () => {
    const item = armed(AT, "session:abc");
    const plain = store.createWorkItem({ title: "not armed", startAt: AT });
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at: AT, by: "session:abc" });
    expect(schedule.scheduledDispatchOf(db, plain.id)).toBeUndefined();
    expect([...schedule.scheduledDispatchesOf(db, [item.id, plain.id])]).toEqual([[item.id, { at: AT, by: "session:abc" }]]);
  });

  it("re-arming keeps one row, under the newest owner", () => {
    const item = armed();
    schedule.armDispatchSchedule(db, item.id, "session:later", null);
    expect(db.prepare("SELECT COUNT(*) FROM work_item_dispatch_schedules WHERE work_item_id = ?").pluck().get(item.id)).toBe(1);
    expect(schedule.scheduledDispatchOf(db, item.id)?.by).toBe("session:later");
  });

  it("disarming keeps the start date and says whether there was an arm", () => {
    const item = armed();
    expect(schedule.disarmDispatchSchedule(db, item.id)).toBe(true);
    expect(schedule.disarmDispatchSchedule(db, item.id)).toBe(false);
    expect(store.getWorkItem(item.id)!.startAt).toBe(AT);
  });

  it("lists as due only the arms whose date has arrived, and knows the earliest", () => {
    const item = armed("2026-12-20T09:00:00.000Z");
    const later = armed("2027-01-05T09:00:00.000Z");
    expect(schedule.listDueDispatchSchedules(db, BEFORE).map((row) => row.workItemId)).not.toContain(item.id);
    const due = schedule.listDueDispatchSchedules(db, AFTER).map((row) => row.workItemId);
    expect(due).toContain(item.id);
    expect(due).not.toContain(later.id);
    expect(schedule.nextDispatchScheduleAt(db)).toBeLessThanOrEqual(Date.parse(AT));
  });

  it("goes with its Todo", () => {
    const item = armed();
    db.prepare("DELETE FROM work_items WHERE id = ?").run(item.id);
    expect(db.prepare("SELECT COUNT(*) FROM work_item_dispatch_schedules WHERE work_item_id = ?").pluck().get(item.id)).toBe(0);
  });
});

describe("claiming by delete", () => {
  it("gives the dispatch to one claimant and no other, and fires nothing before its date", () => {
    const item = armed();
    expect(schedule.claimDispatchSchedule(db, item.id, BEFORE)).toBeUndefined();
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeDefined();
    expect(schedule.claimDispatchSchedule(db, item.id, AFTER)).toMatchObject({ workItemId: item.id, armedBy: "operator", userId: "usr_1", at: AT });
    expect(schedule.claimDispatchSchedule(db, item.id, AFTER)).toBeUndefined();
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
  });

  it("does not claim a dispatch whose date was moved ahead after it was listed", () => {
    const item = armed();
    const listed = schedule.listDueDispatchSchedules(db, AFTER).filter((row) => row.workItemId === item.id);
    expect(listed).toHaveLength(1);
    store.updateWorkItemConditional(item.id, { startAt: "2027-02-01T09:00:00.000Z" }, { expectedVersion: store.getWorkItem(item.id)!.version, actor: "operator" });
    expect(schedule.claimDispatchSchedule(db, item.id, AFTER)).toBeUndefined();
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at: "2027-02-01T09:00:00.000Z", by: "operator" });
  });
});

describe("the arm with no start date", () => {
  it("is dropped, and an arm with one is not", () => {
    const orphan = armed();
    const kept = armed();
    db.prepare("DELETE FROM work_item_start_dates WHERE work_item_id = ?").run(orphan.id);
    expect(schedule.dropOrphanDispatchSchedules(db)).toBe(1);
    expect(schedule.scheduledDispatchOf(db, kept.id)).toBeDefined();
    expect(db.prepare("SELECT COUNT(*) FROM work_item_dispatch_schedules WHERE work_item_id = ?").pluck().get(orphan.id)).toBe(0);
  });
});

describe("the edit pen", () => {
  const edit = (id: string, input: Record<string, unknown>) =>
    store.updateWorkItemConditional(id, input, { expectedVersion: store.getWorkItem(id)!.version, actor: "operator" });
  const kinds = (id: string) => store.listWorkItemEvents(id).map((event) => event.kind);

  it("clearing the start date disarms the dispatch in the same write and says so", () => {
    const item = armed();
    edit(item.id, { startAt: null });
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
    expect(store.getWorkItem(item.id)!.startAt).toBeNull();
    expect(kinds(item.id)).toContain("dispatch_schedule_cancelled");
    expect(store.listWorkItemEvents(item.id).find((event) => event.kind === "dispatch_schedule_cancelled")?.detail).toMatchObject({ at: AT, reason: "start date cleared" });
  });

  it("moving the start date moves the dispatch", () => {
    const item = armed();
    edit(item.id, { startAt: "2026-12-25T10:30:00Z" });
    expect(schedule.scheduledDispatchOf(db, item.id)).toEqual({ at: "2026-12-25T10:30:00.000Z", by: "operator" });
    expect(kinds(item.id)).not.toContain("dispatch_schedule_cancelled");
  });

  it("clearing the start date of a Todo that is not armed records no cancellation", () => {
    const item = store.createWorkItem({ title: "plain", startAt: AT });
    edit(item.id, { startAt: null });
    expect(kinds(item.id)).not.toContain("dispatch_schedule_cancelled");
  });

  it("an edit that leaves the start date alone leaves the dispatch armed", () => {
    const item = armed();
    edit(item.id, { title: "renamed" });
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeDefined();
  });
});
