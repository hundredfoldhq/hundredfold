import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, blocksOf, calendar, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, schedule, settle, spans,
  startCalendar, stopCalendar, type Block,
} from "./placement-harness.js";

let db: import("better-sqlite3").Database;
let registry: Awaited<ReturnType<typeof startCalendar>>["registry"];
let repair: Awaited<ReturnType<typeof startCalendar>>["repair"];
let context: Awaited<ReturnType<typeof startCalendar>>["context"];

beforeAll(async () => {
  ({ db, registry, repair, context } = await startCalendar());
});
afterAll(stopCalendar);
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
});

/** These routes take a body or none, and tell by its length, which the harness does not set. */
const sized = { "content-length": "1" };

/** The stored blocks, read without the read's own flush. */
const stored = () => db.prepare('SELECT todo_id AS todoId, "start" AS start, "end" AS end FROM calendar_work_blocks ORDER BY "start"')
  .all() as Array<{ todoId: string; start: string; end: string }>;

const changes = (entity: string) =>
  db.prepare("SELECT actor, source, before, after, reason FROM calendar_changes WHERE entity = ? ORDER BY rowid").all(entity) as
    Array<{ actor: string; source: string; before: string | null; after: string | null; reason: string | null }>;

/** A block a scheduler run placed, as it is stored. */
const storeRunBlock = (id: string, todoId: string, start: string, end: string) =>
  db.prepare(
    `INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, pinned, done_min, run_id, reason, version, created_at, updated_at)
     SELECT ?, todo_id, owner, ?, ?, 'run', 0, 0, NULL, reason, 1, created_at, updated_at FROM calendar_work_blocks WHERE todo_id = ? LIMIT 1`,
  ).run(id, start, end, todoId);

async function toolCaller(employee = "route-worker") {
  const identity = await import("../../mcp/identity.js");
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
}

describe("repair with no session", () => {
  it("places auto-scheduled work in the schedule, a few seconds after it is asked for", async () => {
    const id = await planned("write", { estimateMin: 120 });
    await settle();
    expect(spans(stored())).toEqual(["04 09:00-11:00"]);
    const [block] = await blocksOf(id);
    expect(block).toMatchObject({ source: "placer", pinned: false, doneMin: 0, private: false, title: "write" });
    expect(Object.keys(block!).sort()).toEqual(
      ["deadlineState", "doneMin", "end", "estimateKind", "estimateMin", "id", "pinned", "private", "reason", "source", "start", "title", "todoId"],
    );
    expect(block!.reason).toContain("Work hours");
  });

  it("clears the lapsed blocks of a scheduler run already stored beside the block that holds the work", async () => {
    const id = await planned("short", { estimateMin: 20 });
    await settle();
    const [live] = await blocksOf(id);
    for (const [index, from] of ["06:00", "06:30", "07:00", "07:30"].entries()) {
      storeRunBlock(`wbk_run${index}`, id, at(MONDAY, from), at(MONDAY, from.replace(/0$/, "5")));
    }
    expect(stored()).toHaveLength(5);
    repair.run("@operator");
    expect(stored()).toEqual([{ todoId: id, start: live!.start, end: live!.end }]);
  });

  it("clears days marked off, without anybody reading the calendar (SC-002)", async () => {
    await planned("first", { estimateMin: 120 });
    await planned("second", { estimateMin: 90 });
    await settle();
    expect(stored().every((block) => block.start.startsWith(MONDAY))).toBe(true);
    await expectStatus(call("POST", "/api/calendar/changes/seen", {}), 200);
    vi.setSystemTime(new Date(at(MONDAY, "08:01")));

    const reply = await expectStatus(call("POST", "/api/calendar/time-off", { from: MONDAY, to: MONDAY, reason: "ill" }), 201);
    expect(reply.busy).toMatchObject({ title: "Days off", allDay: true, start: at(MONDAY, "00:00"), end: at("2027-01-05", "00:00") });
    await settle();
    expect(stored().filter((block) => block.start.startsWith(MONDAY))).toEqual([]);
    expect(spans(stored())).toEqual(["05 09:00-11:00", "05 11:00-12:30"]);
    expect((await readCalendar()).changedSinceSeen.map((entry: { kind: string }) => entry.kind)).toEqual(["moved", "moved"]);
  });

  it("never moves a pinned block or a fixed time, and reports what lies over them (SC-007)", async () => {
    const auto = await planned("auto", { estimateMin: 60 });
    const pinned = await createTodo({ title: "pinned" });
    const fixed = await createTodo({ title: "fixed" });
    await schedule(fixed, { fixedStart: at(MONDAY, "14:00"), fixedDurationMin: 45 });
    const placed = await expectStatus(
      call("POST", "/api/calendar/blocks", { todoId: pinned, start: at(MONDAY, "10:00"), end: at(MONDAY, "11:00") }), 201);
    expect(placed).toMatchObject({ version: 1, block: { source: "person", pinned: true } });
    await settle();
    const held = async () => spans((await readCalendar()).blocks.filter((block: Block) => block.todoId !== auto));
    expect(await held()).toEqual(["04 10:00-11:00", "04 14:00-14:45"]);

    await expectStatus(call("POST", "/api/calendar/time-off", { from: MONDAY, to: MONDAY }), 201);
    await expectStatus(call("PUT", `/api/calendar/overrides/${MONDAY}`, { kind: "off" }), 200);
    await expectStatus(call("POST", "/api/calendar/replan-from-now", {}), 200);
    expect(await held()).toEqual(["04 10:00-11:00", "04 14:00-14:45"]);
    // Placing a plan that already holds again changes nothing.
    expect(repair.run("@operator")).toMatchObject({ added: 0, moved: 0, removed: 0 });
    // The movable work left the day; what could not move is listed as a conflict.
    expect(spans(await blocksOf(auto))).toEqual(["05 09:00-10:00"]);
    const conflicts = (await readCalendar()).atRisk.filter((item: { kind: string }) => item.kind === "conflict");
    expect(new Set(conflicts.map((item: { todoId: string }) => item.todoId))).toEqual(new Set([pinned, fixed]));
  });

  it("takes a closed Todo's future blocks away", async () => {
    const id = await planned("drop", { estimateMin: 60 });
    await settle();
    expect(stored()).toHaveLength(1);
    await expectStatus(call("PUT", `/api/work-items/${id}/status`, { status: "cancelled", note: "no longer" }), 200);
    await settle();
    expect(stored()).toEqual([]);
  });

  it("moves a Todo's blocks off a calendar it leaves", async () => {
    const id = await planned("leaving", { estimateMin: 60 });
    await settle();
    db.prepare("INSERT INTO todo_people (todo_id, person, set_by, set_at) VALUES (?, 'user:other', 'test', ?)").run(id, at(MONDAY, "08:00"));
    // A change made behind the events, as another process would make it, is picked up by the sweep.
    repair.sweep();
    expect(stored()).toEqual([]);
  });
});

describe("busy time", () => {
  it("keeps work off a repeating block and lists each occurrence", async () => {
    const reply = await expectStatus(call("POST", "/api/calendar/busy", {
      title: "school run", start: at(MONDAY, "09:00"), end: at(MONDAY, "09:30"), repeat: { freq: "daily" }, bufferAfterMin: 0,
    }), 201);
    expect(reply.version).toBe(1);
    const id = await planned("after", { estimateMin: 60 });
    const view = await readCalendar(MONDAY, "2027-01-05");
    expect(spans(view.blocks)).toEqual(["04 09:30-10:30"]);
    expect(spans(view.busy)).toEqual(["04 09:00-09:30", "05 09:00-09:30"]);
    expect(view.busy[0]).toMatchObject({ id: reply.busy.id, title: "school run", seriesStart: at(MONDAY, "09:00") });

    const patched = await expectStatus(call("PATCH", `/api/calendar/busy/${reply.busy.id}`, { end: at(MONDAY, "10:00") }), 200);
    expect(patched).toMatchObject({ version: 2, busy: { repeat: { freq: "daily", interval: 1 }, title: "school run" } });
    expect(spans(await blocksOf(id))).toEqual(["04 10:00-11:00"]);

    expect((await expectStatus(call("DELETE", `/api/calendar/busy/${reply.busy.id}`), 200))).toEqual({ deleted: true, version: 3 });
    expect((await readCalendar()).busy).toEqual([]);
    expect(changes("busy").map((change) => [change.actor, change.before === null, change.after === null])).toEqual([
      ["@operator", true, false], ["@operator", false, false], ["@operator", false, true],
    ]);
  });

  it("covers whole days for an all-day block, however its times were given", async () => {
    const reply = await expectStatus(call("POST", "/api/calendar/busy", {
      title: "away", start: "2027-01-06", end: "2027-01-07", allDay: true,
    }), 201);
    expect(reply.busy).toMatchObject({ start: at("2027-01-06", "00:00"), end: at("2027-01-08", "00:00") });
  });

  it("refuses what it cannot keep", async () => {
    const ok = { title: "x", start: at(MONDAY, "09:00"), end: at(MONDAY, "10:00") };
    for (const body of [
      { ...ok, title: "x".repeat(201) }, { ...ok, end: at(MONDAY, "09:00") }, { ...ok, start: "2027-01-04" }, { ...ok, colour: "red" },
      { ...ok, repeat: { freq: "yearly" } }, { ...ok, repeat: { freq: "daily", days: ["mon"] } }, { ...ok, bufferBeforeMin: -1 },
      { ...ok, end: at("2027-03-04", "10:00"), repeat: { freq: "weekly" } }, { title: "no times" },
    ]) {
      expect((await call("POST", "/api/calendar/busy", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call("POST", "/api/calendar/time-off", { from: MONDAY, to: "2027-01-03" })).status).toBe(400);
    expect((await call("PATCH", "/api/calendar/busy/busy_none", { title: "y" })).status).toBe(404);
    const made = await expectStatus(call("POST", "/api/calendar/busy", ok), 201);
    expect((await call("PATCH", `/api/calendar/busy/${made.busy.id}`, { owner: "user:other", title: "y" })).status).toBe(400);
  });

  it("applies the calendar's owner rules, and records a session's writes as its agent's", async () => {
    const mine = { title: "x", start: at(MONDAY, "09:00"), end: at(MONDAY, "10:00") };
    const agent = await toolCaller();
    expect((await call("POST", "/api/calendar/busy", mine, agent)).body.code).toBe("calendar_owner_required");
    expect((await call("POST", "/api/calendar/busy", { ...mine, owner: "user:other" }, agent)).status).toBe(403);
    expect((await call("POST", "/api/calendar/busy", { ...mine, owner: "user:other" })).status).toBe(403);
    const made = await expectStatus(call("POST", "/api/calendar/busy", { ...mine, owner: "@operator", reason: "asked" }, agent), 201);
    expect(changes("busy")).toEqual([expect.objectContaining({ actor: "employee:route-worker", source: "tool", reason: "asked" })]);
    db.prepare("UPDATE calendar_busy_blocks SET owner = 'user:other'").run();
    expect((await call("DELETE", `/api/calendar/busy/${made.busy.id}`)).status).toBe(403);
  });
});

describe("day overrides", () => {
  it("keeps open only the hours the mask names, for that day", async () => {
    const id = await planned("later", { estimateMin: 60 });
    const reply = await expectStatus(call("PUT", `/api/calendar/overrides/${MONDAY}`, { kind: "start_later", ranges: [["11:00", "24:00"]] }), 200);
    expect(reply).toEqual({ override: { date: MONDAY, kind: "start_later", ranges: [["11:00", "24:00"]], reason: null }, version: 1 });
    expect(spans(await blocksOf(id))).toEqual(["04 11:00-12:00"]);
    expect((await readCalendar()).overrides).toEqual([{ date: MONDAY, kind: "start_later", ranges: [["11:00", "24:00"]], reason: null }]);

    await expectStatus(call("PUT", `/api/calendar/overrides/${MONDAY}`, { kind: "off" }), 200);
    expect(spans(await blocksOf(id))).toEqual(["05 09:00-10:00"]);
    expect(await expectStatus(call("DELETE", `/api/calendar/overrides/${MONDAY}`), 200)).toEqual({ deleted: true, version: 3 });
    expect((await readCalendar()).overrides).toEqual([]);
    expect((await call("DELETE", `/api/calendar/overrides/${MONDAY}`)).status).toBe(404);
  });

  it("refuses ranges that would read as the hours to close", async () => {
    for (const body of [
      { kind: "start_later", ranges: [["00:00", "11:00"]] }, { kind: "stop_early", ranges: [["15:00", "24:00"]] },
      { kind: "off", ranges: [["09:00", "10:00"]] }, { kind: "block" }, { kind: "block", ranges: [["10:00", "09:00"]] }, { kind: "later" },
    ]) {
      expect((await call("PUT", `/api/calendar/overrides/${MONDAY}`, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call("PUT", "/api/calendar/overrides/monday", { kind: "off" })).status).toBe(400);
  });
});

describe("schedules", () => {
  it("writes one, keeps work in it, and refuses to delete one in use or the default", async () => {
    const weekly = { mon: [["18:00", "20:00"]] };
    const put = await expectStatus(call("PUT", "/api/calendar/schedules/evenings", { name: "Evenings", weekly }), 200);
    expect(put).toEqual({ schedule: { id: "evenings", name: "Evenings", timeZone: null, weekly }, version: 1 });
    const id = await planned("evening", { estimateMin: 60, scheduleId: "evenings" });
    expect(spans(await blocksOf(id))).toEqual(["04 18:00-19:00"]);

    expect((await call("PUT", "/api/calendar/schedules/other", { name: "Evenings", weekly })).body.code).toBe("calendar_schedule_name_taken");
    expect((await call("PUT", "/api/calendar/schedules/evenings", { name: "E", weekly: { mon: [["20:00", "18:00"]] } })).status).toBe(400);
    expect((await call("DELETE", "/api/calendar/schedules/evenings")).body.code).toBe("calendar_schedule_in_use");
    const settings = await expectStatus(call("GET", "/api/calendar/settings"), 200);
    expect((await call("DELETE", `/api/calendar/schedules/${settings.defaultScheduleId}`)).body.code).toBe("calendar_schedule_default");

    await schedule(id, { scheduleId: null });
    expect(await expectStatus(call("DELETE", "/api/calendar/schedules/evenings"), 200)).toEqual({ deleted: true, version: 2 });
    expect((await call("DELETE", "/api/calendar/schedules/evenings")).status).toBe(404);
  });
});

describe("blocks", () => {
  it("pins a block that is moved, and keeps the rest of the work placed around it", async () => {
    const id = await planned("move me", { estimateMin: 120 });
    const [block] = await blocksOf(id);
    const moved = await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { start: at(MONDAY, "15:00") }), 200);
    expect(moved).toMatchObject({ version: 2, block: { pinned: true, start: at(MONDAY, "15:00"), end: at(MONDAY, "17:00") } });
    const resized = await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { end: at(MONDAY, "16:00") }), 200);
    expect(resized.version).toBe(3);
    // Half is left unplanned, so repair gives it the earliest time.
    expect(spans(await blocksOf(id))).toEqual(["04 09:00-10:00", "04 15:00-16:00"]);
  });

  it("records what is marked done as the Todo's progress", async () => {
    const id = await planned("progress", { estimateMin: 120 });
    const [block] = await blocksOf(id);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 30 }), 200);
    const view = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
    expect(view).toMatchObject({ progressMin: 30, remainingMin: 90 });
    const left = (await blocksOf(id)).reduce((sum, item) => sum + (Date.parse(item.end) - Date.parse(item.start)) / 60_000 - item.doneMin, 0);
    expect(left).toBe(90);
    expect(changes("todo_schedule").at(-1)).toMatchObject({ before: '{"progressMin":0}', after: '{"progressMin":30}' });

    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 0 }), 200);
    expect((await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200)).progressMin).toBe(0);
    expect((await call("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 121 })).status).toBe(400);
  });

  it("refuses a block off the grid, on another calendar or for a closed Todo, and a move of a fixed time", async () => {
    const id = await createTodo({ title: "rules" });
    const make = (body: Record<string, unknown>) =>
      call("POST", "/api/calendar/blocks", { todoId: id, start: at(MONDAY, "10:00"), end: at(MONDAY, "11:00"), ...body });
    expect((await make({ start: at(MONDAY, "10:02") })).status).toBe(400);
    expect((await make({ end: at(MONDAY, "09:00") })).status).toBe(400);
    expect((await make({ todoId: "JIN-999999" })).status).toBe(404);
    expect((await make({ todoId: "not a Todo id" })).status).toBe(404);
    db.prepare("INSERT INTO todo_people (todo_id, person, set_by, set_at) VALUES (?, 'user:other', 'test', ?)").run(id, at(MONDAY, "08:00"));
    expect((await make({})).body.code).toBe("calendar_todo_elsewhere");
    db.prepare("DELETE FROM todo_people WHERE todo_id = ?").run(id);
    await expectStatus(call("PUT", `/api/work-items/${id}/status`, { status: "cancelled", note: "no" }), 200);
    expect((await make({})).body.code).toBe("calendar_todo_closed");

    const fixed = await createTodo({ title: "at three" });
    await schedule(fixed, { fixedStart: at(MONDAY, "15:00"), fixedDurationMin: 30 });
    const [block] = await blocksOf(fixed);
    expect(block).toMatchObject({ source: "fixed", pinned: true });
    for (const reply of [
      await call("PATCH", `/api/calendar/blocks/${block!.id}`, { start: at(MONDAY, "16:00") }),
      await call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: false }),
      await call("DELETE", `/api/calendar/blocks/${block!.id}`),
    ]) expect(reply.body.code).toBe("calendar_fixed_block");
  });

  it("drops a fixed time's missed block once the fixed time is cleared, so the Todo has only its planned block", async () => {
    const id = await createTodo({ title: "standup" });
    await schedule(id, { fixedStart: at(MONDAY, "08:30"), fixedDurationMin: 45 });
    expect(spans(await blocksOf(id))).toEqual(["04 08:30-09:15"]);

    // The fixed time has passed with nothing done on it, then the Todo is switched to a preferred time.
    vi.setSystemTime(new Date(at(MONDAY, "10:00")));
    await schedule(id, { fixedStart: null, preferredTime: "14:00", preferredFlexMin: 30, autoSchedule: true });
    await settle();

    const blocks = await blocksOf(id);
    expect(blocks.filter((block) => block.source === "fixed")).toEqual([]);
    expect(blocks.length).toBeGreaterThan(0);
  });

  it("lets a person remove a fixed block its Todo no longer stands on, but not move it", async () => {
    const id = await createTodo({ title: "worked" });
    await schedule(id, { fixedStart: at(MONDAY, "08:30"), fixedDurationMin: 60 });
    const [block] = await blocksOf(id);
    // Work done on it keeps it as a record, past the fixed time.
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 30 }), 200);
    vi.setSystemTime(new Date(at(MONDAY, "10:00")));
    await schedule(id, { fixedStart: null, autoSchedule: false });
    await settle();
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: block!.id, source: "fixed", doneMin: 30 })]);

    expect((await call("PATCH", `/api/calendar/blocks/${block!.id}`, { start: at(MONDAY, "15:00") })).body.code).toBe("calendar_fixed_block");
    expect(await expectStatus(call("DELETE", `/api/calendar/blocks/${block!.id}`), 200)).toMatchObject({ deleted: true });
    expect(await blocksOf(id)).toEqual([]);

    // A leftover of an earlier fixed time is removable while the Todo's current one stays refused.
    const other = await createTodo({ title: "moved on" });
    await schedule(other, { fixedStart: at("2027-01-05", "09:00"), fixedDurationMin: 30 });
    const [current] = await blocksOf(other);
    db.prepare(
      `INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, pinned, done_min, reason, version, created_at, updated_at)
       SELECT ?, todo_id, owner, ?, ?, 'fixed', 1, 0, reason, 1, created_at, updated_at FROM calendar_work_blocks WHERE id = ?`,
    ).run("leftover-block", at(MONDAY, "08:00"), at(MONDAY, "08:30"), current!.id);
    expect((await call("DELETE", `/api/calendar/blocks/${current!.id}`)).body.code).toBe("calendar_fixed_block");
    await expectStatus(call("DELETE", "/api/calendar/blocks/leftover-block"), 200);
  });

  it("deletes a block", async () => {
    const id = await createTodo({ title: "by hand" });
    const made = await expectStatus(
      call("POST", "/api/calendar/blocks", { todoId: id, start: at(MONDAY, "10:00"), end: at(MONDAY, "11:00") }), 201);
    expect(await expectStatus(call("DELETE", `/api/calendar/blocks/${made.block.id}`), 200)).toEqual({ deleted: true, version: 2 });
    expect(await blocksOf(id)).toEqual([]);
  });
});

describe("what moved since seen", () => {
  it("nets each block's changes into one, and forgets them once seen", async () => {
    const id = await planned("seen", { estimateMin: 60 });
    await expectStatus(call("PUT", `/api/calendar/overrides/${MONDAY}`, { kind: "start_later", ranges: [["11:00", "24:00"]] }), 200);
    const first = (await readCalendar()).changedSinceSeen;
    expect(first).toEqual([expect.objectContaining({ kind: "added", todoId: id, title: "seen", start: at(MONDAY, "11:00"), from: null })]);

    vi.setSystemTime(new Date(at(MONDAY, "08:05")));
    const seen = await expectStatus(call("POST", "/api/calendar/changes/seen", {}), 200);
    expect(seen).toEqual({ owner: "@operator", seenAt: at(MONDAY, "08:05") });
    expect((await readCalendar()).changedSinceSeen).toEqual([]);

    vi.setSystemTime(new Date(at(MONDAY, "08:10")));
    await expectStatus(call("PUT", `/api/calendar/overrides/${MONDAY}`, { kind: "off" }), 200);
    expect((await readCalendar()).changedSinceSeen).toEqual([expect.objectContaining({
      kind: "moved", from: { start: at(MONDAY, "11:00"), end: at(MONDAY, "12:00") }, start: at("2027-01-05", "09:00"), actor: "placer",
      reason: expect.stringContaining("days off"),
    })]);
    expect((await call("POST", "/api/calendar/changes/seen", { owner: "@operator" }, await toolCaller())).status).toBe(403);
  });
});

describe("re-plan from now", () => {
  it("lets go of unfinished past blocks, keeping the part marked done, and places the rest from now", async () => {
    const half = await planned("half done", { estimateMin: 120 });
    const untouched = await planned("untouched", { estimateMin: 60 });
    const [block] = await blocksOf(half);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { doneMin: 30 }), 200);
    vi.setSystemTime(new Date(at(MONDAY, "13:00")));
    const reply = await expectStatus(call("POST", "/api/calendar/replan-from-now", { reason: "lost the morning" }), 200);
    expect(reply).toMatchObject({ owner: "@operator", released: expect.arrayContaining([block!.id]) });
    expect(spans(await blocksOf(half))).toEqual(["04 09:00-09:30", "04 13:00-14:30"]);
    expect(spans(await blocksOf(untouched))).toEqual(["04 14:30-15:30"]);
  });

  it("is refused for a calendar that is off, so nothing is let go that would not be placed again", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    expect((await call("POST", "/api/calendar/replan-from-now", {})).body.code).toBe("calendar_not_enabled");
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
  });
});

describe("lightening a day", () => {
  it("moves the lowest-priority work to later days until the day has room", async () => {
    // Work hours hold 510 minutes; these fill 480 of them, past the 85 % mark.
    const high = await planned("high", { estimateMin: 240 }, { priority: 3 });
    const medium = await planned("medium", { estimateMin: 120 }, { priority: 2 });
    const low = await planned("low", { estimateMin: 120 }, { priority: 1 });
    await settle();
    expect((await readCalendar()).days[0]).toMatchObject({ date: MONDAY, plannedMin: 480, level: "near" });

    const reply = await expectStatus(call("POST", `/api/calendar/day-load/${MONDAY}/defer`, {}), 200);
    expect(reply.moved).toEqual([expect.objectContaining({ todoId: low, to: { start: at("2027-01-05", "09:00"), end: at("2027-01-05", "11:00") } })]);
    expect((await readCalendar()).days[0]).toMatchObject({ plannedMin: 360, level: "ok" });
    expect((await blocksOf(high)).concat(await blocksOf(medium)).every((block) => block.start.startsWith(MONDAY))).toBe(true);
    expect((await expectStatus(call("POST", `/api/calendar/day-load/${MONDAY}/defer`, {}), 200)).moved).toEqual([]);
  });

  it.each(["soft", "hard"])("leaves %s work where it is when a later day would miss its deadline", async (deadlineKind) => {
    const due = { dueAt: at("2027-01-05", "17:30") };
    const first = await planned("first", { estimateMin: 510, deadlineKind }, due);
    const second = await planned("second", { estimateMin: 450, deadlineKind }, due);
    await settle();
    const before = [spans(await blocksOf(first)), spans(await blocksOf(second))];
    expect(before).toEqual([["04 09:00-17:30"], ["05 09:00-16:30"]]);

    const reply = await call("POST", `/api/calendar/day-load/${MONDAY}/defer`, {});
    expect(reply).toMatchObject({ status: 409, body: { code: "calendar_nothing_to_defer" } });
    await settle();
    expect([spans(await blocksOf(first)), spans(await blocksOf(second))]).toEqual(before);
  });

  it("passes over work that cannot wait and moves the next in line", async () => {
    const tight = await planned("tight", { estimateMin: 120 }, { priority: 1, dueAt: at("2027-01-05", "09:30") });
    const free = await planned("free", { estimateMin: 360 }, { priority: 2 });
    await settle();
    const stays = spans(await blocksOf(tight));

    const reply = await expectStatus(call("POST", `/api/calendar/day-load/${MONDAY}/defer`, {}), 200);
    expect(reply.moved.map((move: { todoId: string }) => move.todoId)).toEqual([free]);
    expect(spans(await blocksOf(tight))).toEqual(stays);
    expect(spans(await blocksOf(free))).toEqual(["05 09:00-15:00"]);
  });

  it("moves work whose short later block is then taken up with it", async () => {
    const todo = await planned("long", { estimateMin: 135 });
    await settle();
    const [block] = await blocksOf(todo);
    db.prepare(`UPDATE calendar_work_blocks SET "end" = ? WHERE id = ?`).run(at(MONDAY, "11:00"), block!.id);
    db.prepare(
      `INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, pinned, done_min, run_id, reason, version,
         created_at, updated_at)
       SELECT 'wbk_short', todo_id, owner, ?, ?, source, 0, 0, NULL, reason, 1, created_at, updated_at
       FROM calendar_work_blocks WHERE id = ?`,
    ).run(at("2027-01-11", "09:00"), at("2027-01-11", "09:15"), block!.id);
    await expectStatus(call("POST", "/api/calendar/busy", { title: "Full", start: at(MONDAY, "11:00"), end: at(MONDAY, "17:30") }), 201);
    await settle();
    expect(spans(await blocksOf(todo))).toEqual(["04 09:00-11:00", "11 09:00-09:15"]);

    await expectStatus(call("POST", `/api/calendar/day-load/${MONDAY}/defer`, {}), 200);
    await settle();
    expect(spans(await blocksOf(todo))).toEqual(["05 09:00-11:15"]);
  });

  it.each(["07:19:30", "08:00:00"])("moves work whose earlier block, over at 07:20, has not been cleared yet at %s", async (clock) => {
    const todo = await planned("slid", { estimateMin: 480 });
    await settle();
    expect(spans(await blocksOf(todo))).toEqual(["04 09:00-17:00"]);
    storeRunBlock("wbk_lapsed", todo, at(MONDAY, "07:00"), at(MONDAY, "07:20"));
    vi.setSystemTime(new Date(`${MONDAY}T${clock}.000Z`));

    const reply = await expectStatus(call("POST", `/api/calendar/day-load/${MONDAY}/defer`, {}), 200);
    expect(reply.moved.map((move: { todoId: string }) => move.todoId)).toEqual([todo]);
    vi.setSystemTime(new Date(at(MONDAY, "08:05")));
    repair.run("@operator");
    expect(spans(stored())).toEqual(["05 09:00-17:00"]);
  });

  it("records the caller's reason on each change, and its own only when none is given", async () => {
    const reasons = (entityId: string) =>
      db.prepare("SELECT reason FROM calendar_changes WHERE entity_id = ? ORDER BY rowid").pluck().all(entityId);
    const placed = await createTodo({ title: "by hand" });
    const body = { todoId: placed, start: at("2027-01-06", "09:00"), end: at("2027-01-06", "10:00") };
    const mine = await expectStatus(call("POST", "/api/calendar/blocks", { ...body, reason: "Customer call prep" }), 201);
    expect(reasons(mine.block.id)).toEqual(["Customer call prep"]);
    const bare = await expectStatus(call("POST", "/api/calendar/blocks", { ...body, start: at("2027-01-06", "11:00"), end: at("2027-01-06", "12:00") }), 201);
    expect(reasons(bare.block.id)).toEqual(["Placed by hand"]);

    const free = await planned("free", { estimateMin: 480 });
    await settle();
    const moved = await expectStatus(call("POST", `/api/calendar/day-load/${MONDAY}/defer`, { reason: "Lighter Monday" }, sized), 200);
    expect(reasons(moved.moved[0].blockId).at(-1)).toBe("Lighter Monday");

    vi.setSystemTime(new Date(at("2027-01-05", "13:00")));
    const again = await expectStatus(call("POST", "/api/calendar/replan-from-now", { reason: "Lost the morning" }, sized), 200);
    expect(again.released.length).toBeGreaterThan(0);
    expect(reasons(again.released[0])).toContain("Lost the morning");
    expect((await blocksOf(free)).length).toBeGreaterThan(0);
  });

  it("refuses a day outside what is placed", async () => {
    expect((await call("POST", "/api/calendar/day-load/2027-03-01/defer", {})).body.code).toBe("calendar_day_out_of_range");
    expect((await call("POST", "/api/calendar/day-load/soon/defer", {})).status).toBe(400);
  });
});

describe("an external event linked to a Todo's fixed time", () => {
  const event = (id: string, linkedTodoId: string | null) => ({
    id, linkedTodoId, start: at(MONDAY, "10:00"), end: at(MONDAY, "11:00"), allDay: false, busy: true, ignored: false,
    bufferBeforeMin: null, bufferAfterMin: null,
  });

  it("is passed to the placer as ignored, so the Todo's own block is no conflict", async () => {
    const { buildSnapshot } = await import("../snapshot.js");
    const { place } = await import("../placer/place.js");
    const fixed = await createTodo({ title: "meeting" });
    await schedule(fixed, { fixedStart: at(MONDAY, "10:00"), fixedDurationMin: 60 });
    const plain = await planned("plain", { estimateMin: 30 });
    await settle();
    const events = [event("linked", fixed), event("unfixed", plain), event("unlinked", null)];
    const { snapshot } = buildSnapshot(db, "@operator", context.getConfig(), events);
    expect(snapshot.external.map((item) => [item.id, item.ignored])).toEqual([["linked", true], ["unfixed", false], ["unlinked", false]]);
    const conflicts = (external: typeof snapshot.external) => place({ ...snapshot, external }, at(MONDAY, "08:00"), "repair").atRisk
      .flatMap((item) => (item.kind === "conflict" ? [item.with.id] : []));
    const [linked] = snapshot.external;
    expect(conflicts([linked!])).toEqual([]);
    expect(conflicts([{ ...linked!, ignored: false }])).toContain("linked");
  });

  it("has its time counted once in the day's load: as the Todo's, and not as a meeting too", async () => {
    const { buildSnapshot } = await import("../snapshot.js");
    const { place } = await import("../placer/place.js");
    const fixed = await createTodo({ title: "meeting" });
    await schedule(fixed, { fixedStart: at(MONDAY, "10:00"), fixedDurationMin: 60 });
    await settle();
    const loadWith = (events: Array<ReturnType<typeof event>>) =>
      place(buildSnapshot(db, "@operator", context.getConfig(), events).snapshot, at(MONDAY, "08:00"), "repair").days.find((day) => day.date === MONDAY)!;
    const alone = loadWith([]);
    expect(alone.plannedMin).toBe(60);
    expect(loadWith([event("linked", fixed)])).toEqual(alone);
    expect(loadWith([event("unlinked", null)]).freeMin).toBeLessThan(alone.freeMin);
  });
});

describe("changes that never pause", () => {
  it("are repaired once the first has waited the longest allowed", async () => {
    const { CalendarRepair } = await import("../repair-service.js");
    const repair = new CalendarRepair({ config: () => ({ calendar }), debounceMs: 200, maxWaitMs: 400 });
    const run = vi.spyOn(repair, "run").mockReturnValue(undefined);
    const steady = setInterval(() => repair.request("@operator"), 20);
    await new Promise((resolve) => setTimeout(resolve, 700));
    clearInterval(steady);
    repair.stop();
    expect(run).toHaveBeenCalledWith("@operator");
  });
});
