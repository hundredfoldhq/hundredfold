import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, blocksOf, call, choose, comments, conflicts, createTodo, expectOnlyMarkedWrites, expectStatus, freshGoogle, later, readCalendar,
  MONDAY, planned, schedule, settle, spans, startSync, stopSync, timed, WORK, writes, type SyncHarness,
} from "./sync-harness.js";

/** FR-061, FR-062, FR-064 and FR-065 for Hundredfold's own events. */

let h: SyncHarness;
beforeAll(async () => {
  h = await startSync();
});
afterAll(stopSync);
beforeEach(freshGoogle);
afterEach(() => expectOnlyMarkedWrites());

const own = () => h.google.own();
const ownNamed = (summary: string) => own().find((event) => event.summary === summary)!;
const times = (event: Record<string, unknown>) => [
  (event.start as { dateTime?: string; date?: string }).dateTime ?? (event.start as { date: string }).date,
  (event.end as { dateTime?: string; date?: string }).dateTime ?? (event.end as { date: string }).date,
];
const todoOf = async (id: string) => (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
const scheduleOf = async (id: string) => expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
const rename = async (id: string, title: string) => {
  const { version } = await todoOf(id);
  await expectStatus(call("PATCH", `/api/work-items/${id}`, { title, expectedVersion: version }), 200);
};
const fixedTodo = async (title: string, time = "14:00") => {
  const id = await createTodo({ title });
  await schedule(id, { fixedStart: at(MONDAY, time), fixedDurationMin: 60 });
  await settle();
  return id;
};
const blockTodo = async (title = "Write report") => {
  const id = await planned(title, { estimateMin: 60 });
  await settle();
  await h.sync();
  return id;
};

describe("writing to the dedicated calendar", () => {
  it("writes blocks, fixed times and deadlines, private and marked, once", async () => {
    await blockTodo();
    await fixedTodo("Review");
    await createTodo({ title: "File taxes", dueAt: "2027-01-08" });
    await h.sync();
    expect(ownNamed("Write report")).toMatchObject({ visibility: "private", transparency: "opaque" });
    expect(times(ownNamed("Review"))).toEqual([at(MONDAY, "14:00"), at(MONDAY, "15:00")]);
    expect(ownNamed("Deadline: File taxes")).toMatchObject({ transparency: "transparent" });
    expect(times(ownNamed("Deadline: File taxes"))).toEqual(["2027-01-08", "2027-01-09"]);
    expect(own()).toHaveLength(3);
    const before = h.fake.calls.length;
    await h.sync();
    expect(writes(before)).toEqual([]);
    const status = await expectStatus(call("GET", "/api/calendar/google/status"), 200);
    expect(status).toMatchObject({ status: "ok", lastError: null, lastSyncAt: at(MONDAY, "08:00") });
    // Hundredfold's own calendar is written, so it is not offered for reading.
    expect(status.calendars.map((calendar: { name: string }) => calendar.name)).not.toContain("Hundredfold");
  });

  it("hides every title when asked", async () => {
    await blockTodo();
    await createTodo({ title: "Secret filing", dueAt: at("2027-01-08", "12:00") });
    await expectStatus(call("PATCH", "/api/calendar/google", { hideTitles: true }), 200);
    await h.sync();
    expect(own().map((event) => event.summary)).toEqual(["Busy (Hundredfold)", "Busy (Hundredfold)"]);
  });

  it("hides the title of a Todo the calendar's owner may not read", async () => {
    const id = await blockTodo("Their secret");
    h.db.prepare("INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES ('secret', 1, 'user:x', 'user:x', ?)")
      .run(new Date().toISOString());
    h.db.prepare("UPDATE work_items SET department = 'secret' WHERE id = ?").run(id);
    await h.sync();
    expect(own().map((event) => event.summary)).toEqual(["Busy (Hundredfold)"]);
  });

  it("removes a closed Todo's events, past ones too, and leaves what the user added", async () => {
    const id = await blockTodo();
    const fixed = await fixedTodo("Review");
    await h.sync();
    h.google.userAdds(h.google.dedicatedId(), "mine", timed(MONDAY, "17:00", "17:30", "My own note"));
    await later(8 * 60);
    h.db.prepare("UPDATE work_items SET status = 'done' WHERE id IN (?, ?)").run(id, fixed);
    await h.sync();
    expect(own().map((event) => event.summary)).toEqual(["My own note"]);
  });

  it("removes the event of work marked done early on a Todo that stays open, and does not write it back once its time has passed", async () => {
    const id = await createTodo({ title: "Parent" });
    await createTodo({ title: "Child", parentId: id });
    const { block } = await expectStatus(call("POST", "/api/calendar/blocks", { todoId: id, start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00") }), 201);
    await h.sync();
    expect(own().map((event) => event.summary)).toEqual(["Parent"]);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block.id}`, { doneMin: 60 }), 200);
    await h.sync();
    expect((await todoOf(id)).status).not.toBe("done");
    expect(own()).toEqual([]);
    for (const time of ["14:30", "14:57", "16:00"]) {
      vi.setSystemTime(new Date(at(MONDAY, time)));
      await h.sync();
      expect(own(), time).toEqual([]);
    }
    expect(spans(await blocksOf(id))).toEqual(["04 14:00-15:00"]);
  });

  it("keeps the event of work marked done after its time", async () => {
    const id = await createTodo({ title: "Parent" });
    await createTodo({ title: "Child", parentId: id });
    const { block } = await expectStatus(call("POST", "/api/calendar/blocks", { todoId: id, start: at(MONDAY, "09:00"), end: at(MONDAY, "10:00") }), 201);
    await h.sync();
    vi.setSystemTime(new Date(at(MONDAY, "11:00")));
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block.id}`, { doneMin: 60 }), 200);
    await h.sync();
    expect(own().map((event) => event.summary)).toEqual(["Parent"]);
  });

  it("does not make a second calendar, and says when the one it made is gone", async () => {
    await blockTodo();
    await h.sync();
    expect([...h.google.calendars.values()].filter((calendar) => calendar.summary === "Hundredfold")).toHaveLength(1);
    h.google.calendars.delete(h.google.dedicatedId());
    await h.sync();
    const status = await expectStatus(call("GET", "/api/calendar/google/status"), 200);
    expect(status).toMatchObject({ status: "error", lastError: expect.stringContaining("was deleted in Google") });
    expect([...h.google.calendars.values()].some((calendar) => calendar.summary === "Hundredfold")).toBe(false);
  });
});

describe("meetings on the calendars the user chose", () => {
  it("moves a work block off a new meeting, and leaves it for a free one", async () => {
    const id = await blockTodo();
    await choose({ id: WORK });
    expect(spans(await blocksOf(id))).toEqual(["04 09:00-10:00"]);
    h.google.userAdds(WORK, "m1", timed(MONDAY, "09:00", "10:00", "Standup"));
    h.google.userAdds(WORK, "free", timed(MONDAY, "10:00", "17:00", "Optional", { transparency: "transparent" }));
    await h.sync();
    await settle();
    expect(spans(await blocksOf(id))).toEqual(["04 10:10-11:10"]);
    expect(ownNamed("Write report").start).toEqual({ dateTime: at(MONDAY, "10:10") });
  });

  it("frees the time of an ignored calendar", async () => {
    h.google.userAdds(WORK, "m1", timed(MONDAY, "09:00", "10:00", "Standup"));
    await choose({ id: WORK, ignore: true });
    const id = await blockTodo();
    expect(spans(await blocksOf(id))).toEqual(["04 09:00-10:00"]);
    expect((await readCalendar()).external).toEqual([expect.objectContaining({ title: "Standup", ignored: true, calendarIgnored: true })]);
  });

  it("reads everything again once Google drops the sync token, without the event gone meanwhile", async () => {
    h.google.userAdds(WORK, "m1", timed(MONDAY, "09:00", "10:00", "Standup"));
    await choose({ id: WORK });
    h.google.calendars.get(WORK)!.events.delete("m1");
    h.google.userAdds(WORK, "m2", timed(MONDAY, "11:00", "12:00", "Planning"));
    h.google.expiredBefore = Number.MAX_SAFE_INTEGER;
    await h.sync();
    expect(h.db.prepare("SELECT title FROM calendar_external_events").pluck().all()).toEqual(["Planning"]);
  });
});

describe("a work block's event changed in Google", () => {
  it("pins the block where it was moved, and does not write it back", async () => {
    const id = await blockTodo();
    const event = ownNamed("Write report");
    await later();
    h.google.userEdits(h.google.dedicatedId(), event.id, { start: { dateTime: at("2027-01-05", "13:02") }, end: { dateTime: at("2027-01-05", "14:02") } });
    const before = h.fake.calls.length;
    await h.sync();
    expect(await blocksOf(id)).toEqual([expect.objectContaining({
      start: at("2027-01-05", "13:00"), end: at("2027-01-05", "14:00"), pinned: true, source: "google",
    })]);
    expect(writes(before)).toEqual([]);
    expect(conflicts(id)).toEqual([]);
  });

  it("places a deleted block elsewhere, and does not put the event back where it was", async () => {
    const id = await blockTodo();
    h.google.userDeletes(h.google.dedicatedId(), ownNamed("Write report").id);
    await h.sync();
    await settle();
    expect(spans(await blocksOf(id))).toEqual(["04 10:00-11:00"]);
    await h.sync();
    expect(own().map((event) => times(event))).toEqual([[at(MONDAY, "10:00"), at(MONDAY, "11:00")]]);
  });

  it("brings the block back when its event is restored", async () => {
    const id = await blockTodo();
    const event = ownNamed("Write report");
    h.google.userDeletes(h.google.dedicatedId(), event.id);
    await h.sync();
    h.google.userEdits(h.google.dedicatedId(), event.id, {});
    await h.sync();
    expect((await blocksOf(id)).filter((block) => block.pinned)).toEqual([expect.objectContaining({ start: at(MONDAY, "09:00") })]);
    expect(own().map((each) => each.id)).toContain(event.id);
  });

  it("leaves a rename alone until the Todo's own title changes", async () => {
    const id = await blockTodo();
    const event = ownNamed("Write report");
    h.google.userEdits(h.google.dedicatedId(), event.id, { summary: "report!" });
    await h.sync();
    expect((await todoOf(id)).title).toBe("Write report");
    expect(own()[0]!.summary).toBe("report!");
    await rename(id, "Write the annual report");
    await h.sync();
    expect(own()[0]!.summary).toBe("Write the annual report");
  });

  it("takes Google's move and still writes the title changed here", async () => {
    const id = await blockTodo();
    const event = ownNamed("Write report");
    await rename(id, "Renamed here");
    await later();
    h.google.userEdits(h.google.dedicatedId(), event.id, { start: { dateTime: at(MONDAY, "15:00") }, end: { dateTime: at(MONDAY, "16:00") } });
    await h.sync();
    expect(spans(await blocksOf(id))).toEqual(["04 15:00-16:00"]);
    expect(own()[0]).toMatchObject({ summary: "Renamed here", start: { dateTime: at(MONDAY, "15:00") } });
  });
});

describe("a fixed time's event changed in Google", () => {
  it("moves and renames the Todo", async () => {
    const id = await fixedTodo("Review");
    await h.sync();
    await later();
    h.google.userEdits(h.google.dedicatedId(), ownNamed("Review").id,
      { summary: "Design review", start: { dateTime: at(MONDAY, "16:00") }, end: { dateTime: at(MONDAY, "16:30") } });
    const before = h.fake.calls.length;
    await h.sync();
    expect((await todoOf(id)).title).toBe("Design review");
    expect(await scheduleOf(id)).toMatchObject({ fixedStart: at(MONDAY, "16:00"), fixedDurationMin: 30 });
    expect(writes(before)).toEqual([]);
  });

  it("clears the fixed time and flags the Todo when deleted, and does not write it again", async () => {
    const id = await fixedTodo("Review");
    await h.sync();
    h.google.userDeletes(h.google.dedicatedId(), ownNamed("Review").id);
    await h.sync();
    await h.sync();
    expect(await scheduleOf(id)).toMatchObject({ fixedStart: null, fixedDurationMin: null });
    expect(comments(id)).toEqual([expect.stringContaining("deleted in Google Calendar")]);
    expect(h.told).toEqual([expect.stringContaining(id)]);
    expect(own()).toEqual([]);
  });

  it.each([
    ["Google", "15:00", "16:00"],
    ["Hundredfold", "14:00", "17:00"],
  ])("keeps the later change when %s is last, and the other in the Todo's history", async (last, googleAt, hereAt) => {
    const id = await fixedTodo("Review", "11:00");
    await h.sync();
    const event = ownNamed("Review");
    const inGoogle = () => h.google.userEdits(h.google.dedicatedId(), event.id,
      { start: { dateTime: at(MONDAY, googleAt) }, end: { dateTime: at(MONDAY, "18:00") } });
    const here = () => schedule(id, { fixedStart: at(MONDAY, hereAt), fixedDurationMin: 60 });
    await later();
    if (last === "Google") await here();
    else inGoogle();
    await later();
    if (last === "Google") inGoogle();
    else await here();
    await h.sync();
    const winner = at(MONDAY, last === "Google" ? googleAt : hereAt);
    expect(await scheduleOf(id)).toMatchObject({ fixedStart: winner });
    expect(ownNamed("Review").start).toEqual({ dateTime: winner });
    expect(conflicts(id)).toEqual([expect.objectContaining({ field: "time", kept: last.toLowerCase() })]);
  });

  it("is not taken for a block somebody put back when a sync settles its time after it ended", async () => {
    const id = await blockTodo();
    const [event] = own();
    h.google.userEdits(h.google.dedicatedId(), event!.id, { start: { dateTime: at(MONDAY, "13:00") }, end: { dateTime: at(MONDAY, "14:00") } });
    vi.setSystemTime(new Date(at(MONDAY, "08:10")));
    const { commitChangeSet } = await import("../../changes.js");
    const { listBlocks, updateBlock } = await import("../../placement-store.js");
    const [block] = listBlocks(h.db, "@operator");
    commitChangeSet(h.db, "@operator", { actor: "placer", source: "placer" }, (set) =>
      updateBlock(h.db, set, block!, { ...block!, start: at(MONDAY, "10:00"), end: at(MONDAY, "11:00") }));
    vi.setSystemTime(new Date(at(MONDAY, "11:01")));
    await h.sync();
    expect(conflicts(id)).toEqual([expect.objectContaining({ field: "time", kept: "hundredfold" })]);
    await settle();
    expect(spans(await blocksOf(id))).toEqual(["04 11:05-12:05"]);
  });

  it("keeps a move made here when the event was deleted before it was written", async () => {
    const id = await fixedTodo("Review");
    await h.sync();
    h.google.userDeletes(h.google.dedicatedId(), ownNamed("Review").id);
    await schedule(id, { fixedStart: at(MONDAY, "17:00"), fixedDurationMin: 60 });
    await h.sync();
    expect(await scheduleOf(id)).toMatchObject({ fixedStart: at(MONDAY, "17:00") });
    expect(ownNamed("Review").start).toEqual({ dateTime: at(MONDAY, "17:00") });
  });
});

describe("a deadline's event changed in Google", () => {
  it("is neither moved back nor put back until the deadline changes", async () => {
    const id = await createTodo({ title: "File taxes", dueAt: "2027-01-08" });
    await h.sync();
    h.google.userDeletes(h.google.dedicatedId(), ownNamed("Deadline: File taxes").id);
    await h.sync();
    await h.sync();
    expect(own()).toEqual([]);
    expect((await todoOf(id)).dueAt).toContain("2027-01-08");
    const { version } = await todoOf(id);
    await expectStatus(call("PATCH", `/api/work-items/${id}`, { dueAt: "2027-01-12", expectedVersion: version }), 200);
    await h.sync();
    expect(times(ownNamed("Deadline: File taxes"))).toEqual(["2027-01-12", "2027-01-13"]);
  });
});
