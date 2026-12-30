import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, resetSettings, sized, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, schedule, settle, spans } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/** What the placer does about a deadline and a sprint, and how an event made into a Todo is read. */

const WEDNESDAY = "2027-01-06";
let h: RunsHarness;

beforeAll(async () => {
  h = await startRuns({ nextTick: () => null });
}, 60_000);
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  resetSettings();
  h.db.exec("DELETE FROM work_item_sprints; DELETE FROM sprints");
});

const busy = async (start: string, end: string): Promise<string> =>
  (await expectStatus(call("POST", "/api/calendar/busy", { start, end }), 201)).busy.id;
const free = (id: string) => expectStatus(call("DELETE", `/api/calendar/busy/${id}`, {}, sized), 200);

describe("a block placed after its deadline", () => {
  /** Busy until after the deadline, so the one block of the Todo is placed late; then the time is freed. */
  async function late(fields: Record<string, unknown> = {}) {
    const meeting = await busy(at(MONDAY, "08:00"), at(WEDNESDAY, "13:50"));
    const todoId = await planned("Report", { estimateMin: 60, ...fields }, { dueAt: at(WEDNESDAY, "12:00") });
    const [block] = await blocksOf(todoId);
    expect(spans([block!])).toEqual(["06 14:00-15:00"]);
    expect(block!.deadlineState).toBe("will_miss");
    return { todoId, block: block!, free: () => free(meeting) };
  }

  it.each(["soft", "hard"])("moves up by itself when earlier time frees, and its Todo reads on track, for a %s deadline", async (deadlineKind) => {
    const made = await late({ deadlineKind });
    await made.free();
    expect(await blocksOf(made.todoId)).toEqual([expect.objectContaining({ id: made.block.id, start: at(MONDAY, "09:00"), deadlineState: "on_track" })]);
    // Where nothing is earlier it is where it is, and a second look changes nothing.
    h.repair.run("@operator");
    expect(spans(await blocksOf(made.todoId))).toEqual(["04 09:00-10:00"]);
  });

  it("stays where it is while nothing earlier is free", async () => {
    const made = await late();
    h.repair.run("@operator");
    await settle();
    expect(await blocksOf(made.todoId)).toEqual([expect.objectContaining({ id: made.block.id, start: made.block.start })]);
  });

  it("stays when a person pinned it, or it has started", async () => {
    const pinned = await late();
    await expectStatus(call("PATCH", `/api/calendar/blocks/${pinned.block.id}`, { pinned: true }, sized), 200);
    await pinned.free();
    expect(spans(await blocksOf(pinned.todoId))).toEqual(["06 14:00-15:00"]);

    emptyCalendar(h.db);
    const started = await late();
    vi.setSystemTime(new Date(at(WEDNESDAY, "14:10")));
    await started.free();
    expect(spans(await blocksOf(started.todoId))).toEqual(["06 14:00-15:00"]);
  });

  it("does not move when it meets its deadline, though earlier time has been free all along", async () => {
    const meeting = await busy(at(MONDAY, "08:00"), at(MONDAY, "13:50"));
    const todoId = await planned("Report", { estimateMin: 60 }, { dueAt: at(WEDNESDAY, "17:00") });
    expect(spans(await blocksOf(todoId))).toEqual(["04 14:00-15:00"]);
    // As a restart leaves it: the gateway has not seen the time open.
    h.db.prepare("DELETE FROM calendar_busy_blocks WHERE id = ?").run(meeting);
    h.repair.settle("@operator");
    h.repair.run("@operator");
    expect(spans(await blocksOf(todoId))).toEqual(["04 14:00-15:00"]);
  });
});

describe("work in a sprint", () => {
  const sprints = () => import("../../work-items/sprints.js");
  const inSprint = async (todoId: string, name: string) =>
    (await import("../../work-items/sprint-membership.js")).setWorkItemSprint(todoId, name, "test");
  const unscheduled = async () => (await readCalendar()).unscheduled as Array<{ todoId: string; reason: string | null }>;

  it("is not placed while its sprint has not started, and says why", async () => {
    const { createSprint } = await sprints();
    createSprint({ name: "Next" });
    const todoId = await planned("Report", { estimateMin: 60 });
    expect(await blocksOf(todoId)).toHaveLength(1);
    await inSprint(todoId, "Next");
    await settle();
    expect(await blocksOf(todoId)).toEqual([]);
    expect((await unscheduled()).find((item) => item.todoId === todoId)).toMatchObject({ reason: "sprint_not_started" });
    // It is no fault of the calendar's, so the at-risk list does not carry it.
    expect((await readCalendar()).atRisk.filter((item: { todoId: string }) => item.todoId === todoId)).toEqual([]);
  });

  it("is placed when it has no sprint, or its sprint is running", async () => {
    const { createSprint, startSprint } = await sprints();
    createSprint({ name: "Now" });
    const none = await planned("No sprint", { estimateMin: 60 });
    expect(await blocksOf(none)).toHaveLength(1);
    startSprint("Now");
    const live = await planned("In sprint", { estimateMin: 60 });
    await inSprint(live, "Now");
    await settle();
    expect(await blocksOf(live)).toHaveLength(1);
  });

  it("is placed as soon as its sprint starts, with no re-plan asked for", async () => {
    const { createSprint, startSprint } = await sprints();
    createSprint({ name: "Next" });
    const todoId = await planned("Report", { estimateMin: 60 });
    await inSprint(todoId, "Next");
    await settle();
    expect(await blocksOf(todoId)).toEqual([]);
    startSprint("Next");
    await settle();
    expect(spans(await blocksOf(todoId))).toEqual(["04 09:00-10:00"]);
  });

  it("follows its root: a sub-Todo waits with it", async () => {
    const { createSprint } = await sprints();
    createSprint({ name: "Next" });
    const root = await planned("Parent", { autoSchedule: false });
    await inSprint(root, "Next");
    const sub = (await expectStatus(call("POST", "/api/work-items", { title: "Child", parentId: root }), 201)).workItem.id as string;
    await schedule(sub, { autoSchedule: true, estimateMin: 60 });
    await settle();
    expect(await blocksOf(sub)).toEqual([]);
    expect((await unscheduled()).find((item) => item.todoId === sub)).toMatchObject({ reason: "sprint_not_started" });
  });

  it("keeps what a person pinned, and a fixed time", async () => {
    const { createSprint } = await sprints();
    createSprint({ name: "Next" });
    const pinned = await planned("Pinned", { autoSchedule: false });
    await expectStatus(call("POST", "/api/calendar/blocks", { todoId: pinned, start: at(MONDAY, "11:00"), end: at(MONDAY, "12:00") }), 201);
    const fixed = await planned("Fixed", { fixedStart: at(MONDAY, "13:00"), fixedDurationMin: 60 });
    await inSprint(pinned, "Next");
    await inSprint(fixed, "Next");
    await settle();
    expect([spans(await blocksOf(pinned)), spans(await blocksOf(fixed))]).toEqual([["04 11:00-12:00"], ["04 13:00-14:00"]]);
  });

  describe("carried from a sprint that closed", () => {
    it("keeps the blocks it had, gets no new ones, and is placed once the next sprint starts", async () => {
      const { createSprint, startSprint, completeSprint } = await sprints();
      createSprint({ name: "One" });
      createSprint({ name: "Two" });
      startSprint("One");
      const todoId = await planned("Report", { estimateMin: 60 });
      await inSprint(todoId, "One");
      const [block] = await blocksOf(todoId);
      completeSprint("One", { carryTo: "Two" }, "test");
      await settle();
      expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ id: block!.id, start: block!.start })]);
      // More work than the block holds: none of it is placed, and the block it has stays.
      await schedule(todoId, { estimateMin: 180 });
      await settle();
      expect(spans(await blocksOf(todoId))).toEqual(spans([block!]));
      expect((await unscheduled()).find((item) => item.todoId === todoId)).toBeUndefined();
      startSprint("Two");
      await settle();
      expect(spans(await blocksOf(todoId))).toHaveLength(2);
    });

    it("is not carried work once somebody moves it to another planned sprint by hand: its blocks go", async () => {
      const { createSprint, startSprint, completeSprint } = await sprints();
      createSprint({ name: "One" });
      createSprint({ name: "Two" });
      createSprint({ name: "Three" });
      startSprint("One");
      const todoId = await planned("Report", { estimateMin: 60 });
      await inSprint(todoId, "One");
      expect(await blocksOf(todoId)).toHaveLength(1);
      completeSprint("One", { carryTo: "Two" }, "test");
      await settle();
      expect(await blocksOf(todoId)).toHaveLength(1);
      await inSprint(todoId, "Three");
      await settle();
      expect(await blocksOf(todoId)).toEqual([]);
    });
  });
});

describe("an event made into a Todo", () => {
  const event = "/api/calendar/events/work/e1";

  async function eventTodo(): Promise<string> {
    (await import("../../work-items/store.js")).ensureDepartmentRegistered("ops");
    h.db.exec("DELETE FROM calendar_external_events; DELETE FROM calendar_google_events");
    h.db.prepare(`INSERT INTO calendar_external_events (owner, calendar_id, event_id, title, "start", "end", all_day, busy, organizer_self, attendee_count, editable, etag, updated)
      VALUES ('@operator', 'work', 'e1', 'Standup', ?, ?, 0, 1, 1, 0, 1, 'x', ?)`).run(at(MONDAY, "10:00"), at(MONDAY, "10:30"), at(MONDAY, "07:00"));
    const { calendarServices } = await import("../../gateway/api.js");
    const { google, googleSync } = calendarServices(h.context);
    const client = { eventDetail: async () => ({ description: "", attendees: [] }) };
    vi.spyOn(google(), "calendar").mockReturnValue(client as never);
    vi.spyOn(googleSync(), "contextFor").mockReturnValue({ db: h.db, owner: "@operator", config: h.context.getConfig(), now: Date.now(), client, personalBoard: () => "ops", tell: () => undefined } as never);
    return (await expectStatus(call("POST", `${event}/todo`, { owner: "@operator", board: "ops" }), 201)).todoId;
  }

  /** Everything the read draws at 10:00 on Monday, whatever it is. */
  const drawn = async () => {
    const read = await readCalendar();
    const there = (item: { start: string; end: string }) => item.start === at(MONDAY, "10:00") && item.end === at(MONDAY, "10:30");
    return { blocks: read.blocks.filter(there), external: read.external.filter(there), busy: read.busy.filter(there) };
  };

  it("is one item in the read: the event, which names the Todo, and not the Todo's block as well", async () => {
    const todoId = await eventTodo();
    await settle();
    await readCalendar();
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(todoId)).toBe(1);
    expect(await drawn()).toEqual({ blocks: [], external: [expect.objectContaining({ eventId: "e1", todoId })], busy: [] });
  });

  it("is two again once the two are unlinked: both were asked to stay", async () => {
    const todoId = await eventTodo();
    await settle();
    await expectStatus(call("DELETE", `${event}/todo`, { owner: "@operator" }, sized), 200);
    await settle();
    await readCalendar();
    expect(await drawn()).toEqual({ blocks: [expect.objectContaining({ todoId })], external: [expect.objectContaining({ eventId: "e1" })], busy: [] });
  });

  it("names the block that holds its Todo's time, and how much of it is done, so the event can be marked done", async () => {
    const todoId = await eventTodo();
    await settle();
    const [shown] = (await drawn()).external;
    const [fixed] = h.db.prepare("SELECT id, source FROM calendar_work_blocks WHERE todo_id = ?").all(todoId) as Array<{ id: string; source: string }>;
    expect(fixed!.source).toBe("fixed");
    expect(shown).toEqual(expect.objectContaining({ todoId, blockId: fixed!.id, doneMin: 0 }));
    // Marking that block done is what "Mark done" on the event does: the whole block, which is the whole event.
    await expectStatus(call("PATCH", `/api/calendar/blocks/${fixed!.id}`, { doneMin: 30 }, sized), 200);
    expect((await drawn()).external[0]).toEqual(expect.objectContaining({ blockId: fixed!.id, doneMin: 30 }));
    expect(h.db.prepare("SELECT progress_min FROM todo_schedule WHERE todo_id = ?").pluck().get(todoId)).toBe(30);
  });

  it("reads as done once its Todo is, the block it stood for gone or not", async () => {
    const todoId = await eventTodo();
    await settle();
    expect((await drawn()).external[0]).not.toHaveProperty("todoDone");
    const { transition } = await import("../../work-items/transitions.js");
    transition(todoId, "done", "operator", { human: true, manual: true });
    await settle();
    expect((await drawn()).external[0]).toEqual(expect.objectContaining({ todoId, todoDone: true }));
  });

  it("says nothing of the block for an event that is not linked", async () => {
    await eventTodo();
    await settle();
    await expectStatus(call("DELETE", `${event}/todo`, { owner: "@operator" }, sized), 200);
    await settle();
    const [shown] = (await drawn()).external;
    expect(shown).not.toHaveProperty("blockId");
    expect(shown).not.toHaveProperty("doneMin");
  });
});

describe("a Todo made on a slot of the grid", () => {
  /** What the grid does: a Todo is made, a pinned block placed at the slot, and the estimate suggested from its length. */
  async function onSlot(todoId: string, start: string, end: string): Promise<void> {
    await expectStatus(call("POST", "/api/calendar/blocks", { todoId, start, end }), 201);
    await schedule(todoId, { estimateMin: (Date.parse(end) - Date.parse(start)) / 60_000, estimateKind: "suggested" });
  }

  it("keeps the one block it was given, and the scheduler adds no second for the same work", async () => {
    const todoId = await createTodo({ title: "Write it up" });
    await onSlot(todoId, at(MONDAY, "14:00"), at(MONDAY, "14:30"));
    await settle();
    h.repair.run("@operator");
    await settle();
    expect(spans(await blocksOf(todoId))).toEqual(["04 14:00-14:30"]);
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ source: "person", pinned: true })]);
  });

  it("is not planned a second time when the scheduler had already given it time before the block came", async () => {
    // Auto-scheduled with no estimate of its own: the scheduler places the default length at once.
    const todoId = await planned("Write it up", {});
    await settle();
    const before = await blocksOf(todoId);
    expect(before.length).toBeGreaterThan(0);
    await onSlot(todoId, at(MONDAY, "16:00"), at(MONDAY, "16:30"));
    await settle();
    h.repair.run("@operator");
    await settle();
    expect(await blocksOf(todoId)).toEqual([expect.objectContaining({ start: at(MONDAY, "16:00"), end: at(MONDAY, "16:30"), pinned: true })]);
  });
});
