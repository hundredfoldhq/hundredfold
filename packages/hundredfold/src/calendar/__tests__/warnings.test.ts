import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, blocksOf, calendar, call, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, sent, setDelivered, settle,
  spans, startCalendar, stopCalendar,
} from "./placement-harness.js";

let db: import("better-sqlite3").Database;
let repair: Awaited<ReturnType<typeof startCalendar>>["repair"];

beforeAll(async () => {
  ({ db, repair } = await startCalendar());
});
afterAll(stopCalendar);
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  sent.length = 0;
  setDelivered(true);
  // Past any wait a failed delivery left behind.
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
});

const state = (todoId: string) => db.prepare(
  "SELECT state, shortfall_min AS shortfallMin, told_state AS toldState, why FROM calendar_deadline_states WHERE todo_id = ?",
).get(todoId) as { state: string; shortfallMin: number; toldState: string | null; why: string | null } | undefined;

/** Ten hours of work due at the end of a Monday whose Work hours hold eight and a half. */
const tooMuch = (title = "too much") => planned(title, { estimateMin: 600 }, { dueAt: at(MONDAY, "18:00") });

const dueAt = async (id: string, value: string) => {
  const current = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
  await expectStatus(call("PATCH", `/api/work-items/${id}`, { expectedVersion: current.version, dueAt: value }), 200);
};
const fixesOf = async (id: string) => expectStatus(call("GET", `/api/work-items/${id}/deadline-fixes`), 200);
const apply = async (id: string, fix: Record<string, unknown>) =>
  expectStatus(call("POST", `/api/work-items/${id}/deadline-fixes`, fix), 200);

describe("deadline states", () => {
  it("shows on the Todo, its blocks, its deadline and the at-risk list", async () => {
    const id = await tooMuch();
    const view = await readCalendar();
    expect(view.deadlines).toEqual([expect.objectContaining({ todoId: id, state: "will_miss" })]);
    expect(view.blocks.every((block: { deadlineState: string }) => block.deadlineState === "will_miss")).toBe(true);
    expect(view.atRisk).toContainEqual(expect.objectContaining({
      kind: "deadline", todoId: id, title: "too much", state: "will_miss", shortfallMin: 90, reason: expect.stringContaining("Needs 10h"),
    }));
    expect(await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200)).toMatchObject({
      deadlineState: "will_miss", riskReason: expect.stringContaining("8h 30m free"),
    });
  });

  it("is missed once the time passes, on the sweep", async () => {
    const id = await tooMuch();
    await settle();
    vi.setSystemTime(new Date(at(MONDAY, "18:05")));
    repair.sweep();
    expect(state(id)).toMatchObject({ state: "missed" });
  });
});

describe("warnings", () => {
  it("tells the operator once per change of state, naming the shortfall and fixes", async () => {
    const id = await tooMuch("report");
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`Deadline will be missed: ${id} report`);
    expect(sent[0]).toContain("short by 1h 30m");
    expect(sent[0]).toContain("Quick fixes: move the deadline to");
    repair.run("@operator");
    repair.sweep();
    await settle();
    expect(sent).toHaveLength(1);
    expect(state(id)).toMatchObject({ toldState: "will_miss" });

    await dueAt(id, at("2027-01-08", "18:00"));
    await settle();
    expect(state(id)).toMatchObject({ state: "on_track", toldState: null });
    await dueAt(id, at(MONDAY, "18:00"));
    await settle();
    expect(sent).toHaveLength(2);
  });

  it("releases the told marker when delivery fails, and sends again", async () => {
    setDelivered(false);
    const id = await tooMuch();
    await settle();
    expect(sent).toHaveLength(1);
    expect(state(id)).toMatchObject({ toldState: null });
    setDelivered(true);
    repair.sweep();
    await settle();
    expect(sent).toHaveLength(1);
    vi.setSystemTime(new Date(at(MONDAY, "08:06")));
    repair.sweep();
    await settle();
    repair.sweep();
    await settle();
    expect(sent).toHaveLength(2);
    expect(state(id)).toMatchObject({ toldState: "will_miss" });
  });

  it("puts several newly at risk into one message, with fixes for the first few", async () => {
    // Made with the calendar off, so all five are new to the first placement.
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    for (let number = 1; number <= 5; number += 1) await tooMuch(`piece ${number}`);
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    await settle();
    expect(sent).toHaveLength(1);
    for (let number = 1; number <= 5; number += 1) expect(sent[0]).toContain(`piece ${number}`);
    expect(sent[0]!.match(/Quick fixes:/g)!.length).toBe(3);
    expect(db.prepare("SELECT COUNT(*) FROM calendar_deadline_states WHERE told_state IS NULL").pluck().get()).toBe(0);
  });

  it("puts the Todo in the operator's attention queue while it is at risk", async () => {
    const id = await tooMuch();
    await settle();
    const queue = async () => (await expectStatus(call("GET", "/api/work-items?needsAttentionFor=me&status=backlog"), 200)).workItems;
    expect(await queue()).toEqual([expect.objectContaining({ id, attentionLane: "deadline" })]);
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    await settle();
    expect(await queue()).toEqual([]);
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
  });
});

describe("a skippable repeating Todo", () => {
  // Thursday, so that 17h of Work hours are left before the week's occurrence is due.
  beforeEach(() => {
    vi.setSystemTime(new Date(at("2027-01-07", "08:00")));
  });
  afterEach(() => {
    for (const table of ["calendar_series", "calendar_occurrences"]) db.prepare(`DELETE FROM ${table}`).run();
  });

  /** The week's occurrence of a repeating Todo, due as the next Monday begins. */
  const repeating = async (kind: "must_do" | "skippable", title: string, estimateMin: number): Promise<string> => {
    const { series } = await expectStatus(call("POST", "/api/calendar/series", {
      board: "platform", template: { title, estimateMin }, rule: { freq: "weekly", interval: 1 }, kind, startsOn: MONDAY,
    }), 201);
    return series.occurrences[0].todoId as string;
  };
  const ordinary = (title: string, estimateMin: number) => planned(title, { estimateMin }, { dueAt: at("2027-01-11", "00:00") });

  /** 15h ends inside the warning margin before the deadline; 20h cannot fit at all. */
  const sizes = [["at_risk", 15 * 60], ["will_miss", 20 * 60]] as const;

  it.each(sizes)("shows %s on the calendar and sends the operator nothing", async (expected, estimateMin) => {
    const id = await repeating("skippable", "habit", estimateMin);
    await settle();
    repair.sweep();
    await settle();
    expect(state(id)).toMatchObject({ state: expected, toldState: null });
    expect(sent).toEqual([]);
    const view = await readCalendar();
    expect(view.blocks).toContainEqual(expect.objectContaining({ todoId: id, deadlineState: expected }));
    expect(view.atRisk).toContainEqual(expect.objectContaining({ kind: "deadline", todoId: id, state: expected }));
    expect(await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200)).toMatchObject({ deadlineState: expected });
  });

  it.each(sizes)("still warns of a must-do occurrence and of a Todo that does not repeat when %s", async (expected, estimateMin) => {
    for (const make of [() => repeating("must_do", "review", estimateMin), () => ordinary("report", estimateMin)]) {
      emptyCalendar(db);
      sent.length = 0;
      const id = await make();
      await settle();
      expect(state(id)).toMatchObject({ state: expected, toldState: expected });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain(id);
    }
  });

  it("warns of one left open after its repeat is deleted, as nothing will skip it", async () => {
    const id = await repeating("skippable", "habit", 20 * 60);
    await settle();
    expect(sent).toEqual([]);
    const series = db.prepare("SELECT series_id FROM calendar_occurrences WHERE todo_id = ?").pluck().get(id);
    await expectStatus(call("DELETE", `/api/calendar/series/${series}`), 200);
    repair.sweep();
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`${id} habit`);
    expect(state(id)).toMatchObject({ state: "will_miss", toldState: "will_miss" });
  });

  it("is left out of a message that names the others", async () => {
    // Nothing gets through at first, so both deadlines wait for the same message.
    setDelivered(false);
    const skipped = await repeating("skippable", "habit", 20 * 60);
    const told = await ordinary("report", 20 * 60);
    await settle();
    setDelivered(true);
    sent.length = 0;
    vi.setSystemTime(new Date(at("2027-01-07", "08:06")));
    repair.sweep();
    await settle();
    expect(state(skipped)).toMatchObject({ state: "will_miss", toldState: null });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`${told} report`);
    expect(sent[0]).not.toContain(`${skipped} habit`);
  });
});

describe("the instance switch", () => {
  it("shows no deadline in the attention queue while the calendar is off, keeping the stored state", async () => {
    const id = await tooMuch();
    await settle();
    const list = async (query: string) => (await expectStatus(call("GET", `/api/work-items?${query}`), 200)).workItems;
    const queue = () => list("needsAttentionFor=me&status=backlog");
    expect(await queue()).toEqual([expect.objectContaining({ id, attentionLane: "deadline" })]);

    calendar.enabled = false;
    try {
      expect(await queue()).toEqual([]);
      expect(await list("status=backlog")).toEqual([expect.objectContaining({ id, attentionLane: null })]);
      expect(state(id)).toMatchObject({ state: "will_miss" });
    } finally {
      calendar.enabled = true;
    }
    expect(await queue()).toEqual([expect.objectContaining({ id, attentionLane: "deadline" })]);
  });
});

describe("quick fixes", () => {
  it("offers only fixes the placer finds help, and applying one plans again", async () => {
    const id = await tooMuch();
    const listed = await fixesOf(id);
    expect(listed).toMatchObject({ todoId: id, deadlineState: "will_miss", shortfallMin: 90 });
    const kinds = listed.fixes.map((fix: { kind: string }) => fix.kind);
    expect(kinds).toEqual(expect.arrayContaining(["move_deadline", "make_hard", "shorten_estimate"]));
    expect(kinds).not.toContain("raise_priority");

    const move = listed.fixes.find((fix: { kind: string }) => fix.kind === "move_deadline");
    expect(move).toMatchObject({ state: "on_track", dateOnly: false });
    const after = await apply(id, { kind: "move_deadline", dueAt: move.dueAt });
    expect(after).toMatchObject({ deadlineState: "on_track", fixes: [] });
  });

  it("makes a deadline hard, so the work goes outside the schedule before it", async () => {
    const id = await planned("hard", { estimateMin: 600 }, { dueAt: at(MONDAY, "20:00") });
    await settle();
    expect((await apply(id, { kind: "make_hard" })).deadlineState).not.toBe("will_miss");
    expect((await blocksOf(id)).every((block) => block.end <= at(MONDAY, "20:00"))).toBe(true);
    expect((await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200)).deadlineKind).toBe("hard");
  });

  it("offers to free the busy block or pinned work in the way", async () => {
    const lunch = await expectStatus(call("POST", "/api/calendar/busy", { title: "Lunch", start: at(MONDAY, "12:00"), end: at(MONDAY, "14:00") }), 201);
    const other = await planned("pinned", { estimateMin: 120 });
    const [pin] = await blocksOf(other);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${pin!.id}`, { pinned: true }), 200);
    const id = await planned("squeezed", { estimateMin: 360 }, { dueAt: at(MONDAY, "17:30") });
    const listed = await fixesOf(id);
    const freed = listed.fixes.filter((fix: { kind: string }) => fix.kind === "free_block");
    expect(freed).toEqual(expect.arrayContaining([
      expect.objectContaining({ busyId: lunch.busy.id, title: "Lunch" }), expect.objectContaining({ blockId: pin!.id }),
    ]));
    await apply(id, { kind: "free_block", busyId: lunch.busy.id });
    expect((await readCalendar()).busy).toEqual([]);
    expect(spans(await blocksOf(id))).toEqual(["04 11:00-17:00"]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["repeats", { repeat: { freq: "weekly" } }],
    ["lasts whole days", { allDay: true, start: MONDAY, end: MONDAY }],
  ])("leaves alone a block that %s by the time its fix is applied", async (_change, patch) => {
    const { busy } = await expectStatus(call("POST", "/api/calendar/busy", { title: "Lunch", start: at(MONDAY, "12:00"), end: at(MONDAY, "14:00") }), 201);
    const id = await planned("squeezed", { estimateMin: 480 }, { dueAt: at(MONDAY, "17:30") });
    const offered = (await fixesOf(id)).fixes.find((fix: { busyId?: string }) => fix.busyId === busy.id);
    expect(offered).toMatchObject({ kind: "free_block" });
    await expectStatus(call("PATCH", `/api/calendar/busy/${busy.id}`, patch), 200);
    const before = db.prepare("SELECT * FROM calendar_busy_blocks WHERE id = ?").get(busy.id);

    const refused = await call("POST", `/api/work-items/${id}/deadline-fixes`, { kind: "free_block", busyId: busy.id });
    expect(refused).toMatchObject({ status: 409, body: { code: "calendar_fix_not_offered", error: expect.stringContaining("left alone") } });
    expect(db.prepare("SELECT * FROM calendar_busy_blocks WHERE id = ?").get(busy.id)).toEqual(before);
  });

  it("moves a deadline to a whole day the start time falls on, and not to one before it", async () => {
    const id = await planned("same day", { estimateMin: 60 }, { startAt: at("2027-01-05", "09:00"), dueAt: at("2027-01-07", "17:00") });
    const move = (dueAt: string) => call("POST", `/api/work-items/${id}/deadline-fixes`, { kind: "move_deadline", dueAt });
    expect((await move("2027-01-04")).status).toBe(400);
    expect((await move("2027-01-05")).status).toBe(200);
    expect(await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200)).toMatchObject({ dueDateOnly: true });
  });

  it("takes the day of a timed deadline made a whole day in the owner's zone", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { timeZone: "Pacific/Auckland" }), 200);
    const id = await planned("east", { estimateMin: 60 }, { dueAt: at("2027-01-07", "17:00") });
    // 09:00 on the 8th in Auckland is still the 7th in UTC.
    await apply(id, { kind: "move_deadline", dueAt: "2027-01-08T09:00:00+13:00", dateOnly: true });
    const item = await expectStatus(call("GET", `/api/work-items/${id}`), 200);
    expect(item.workItem.dueAt).toBe("2027-01-08T00:00:00.000Z");
    await expectStatus(call("PATCH", "/api/calendar/settings", { timeZone: null }), 200);
  });

  it("is the operator's to apply, and refuses what it does not know", async () => {
    const id = await tooMuch();
    const identity = await import("../../mcp/identity.js");
    const registry = await import("../../sessions/registry.js");
    const session = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:fix", employee: "route-worker" } as never);
    const headers = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: session.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
    };
    expect((await call("POST", `/api/work-items/${id}/deadline-fixes`, { kind: "make_hard" }, headers)).body.code).toBe("calendar_fix_forbidden");
    expect((await call("POST", `/api/work-items/${id}/deadline-fixes`, { kind: "delete_todo" })).status).toBe(400);
    expect((await call("POST", `/api/work-items/${id}/deadline-fixes`, { kind: "free_block", blockId: "blk_none" })).status).toBe(404);
    expect((await call("GET", "/api/work-items/JIN-999999/deadline-fixes")).status).toBe(404);
  });
});
