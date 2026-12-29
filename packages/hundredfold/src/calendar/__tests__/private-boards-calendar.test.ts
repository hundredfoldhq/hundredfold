import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";
import {
  at, call, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, sent, settle, startCalendar, stopCalendar, type Block,
} from "./placement-harness.js";

/**
 * FR-073 on the calendar: `home` is a private board, `route-worker` is not on it and `insider` is. Each surface that
 * answers with a calendar's Todos is asked by someone who may not read them, and nothing private comes back.
 */

for (const [name, department] of [["insider", "platform"], ["resident", "home"]]) {
  fs.writeFileSync(path.join(home, "org", `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n`);
}

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let repair: Harness["repair"];
let context: Harness["context"];
let identity: typeof import("../../mcp/identity.js");
let outsider: Record<string, string>;
let insider: Record<string, string>;

/** A tool call from a new session of `employee`. */
function toolCaller(employee: string): Record<string, string> {
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
}

beforeAll(async () => {
  ({ db, registry, repair, context } = await startCalendar());
  identity = await import("../../mcp/identity.js");
  outsider = toolCaller("route-worker");
  insider = toolCaller("insider");
});
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
});

const hidden = (title: string, fields: Record<string, unknown>, todo: Record<string, unknown> = {}) =>
  planned(`zebrafish ${title}`, fields, { department: "home", ...todo });

const leaks = (body: unknown, ...ids: string[]) => {
  const text = JSON.stringify(body);
  return text.includes("zebrafish") || ids.some((id) => new RegExp(`${id}(?!\\d)`).test(text));
};

const asOperatorCalendar = (who: Record<string, string>) =>
  expectStatus(call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-17`, undefined, who), 200);

/** Private work in every list a calendar answers with, beside one open Todo it conflicts with. */
async function mixedCalendar() {
  const late = await hidden("late", { estimateMin: 1000 }, { dueAt: at(MONDAY, "17:00") });
  const unplaced = await hidden("unplaced", { estimateMin: 600, noChunks: true });
  const pinned = await hidden("pinned", { autoSchedule: false });
  const open = await planned("release", { autoSchedule: false }, { department: "platform" });
  // Past its deadline, holding a block still to come, and held by an employee of the private board.
  const overdue = await hidden("overdue", { autoSchedule: false }, { dueAt: "2027-01-03" });
  await expectStatus(call("POST", `/api/work-items/${overdue}/assign`, { assignee: "resident" }), 200);
  const block = (todoId: string, from: string, to: string) =>
    expectStatus(call("POST", "/api/calendar/blocks", { todoId, start: at("2027-01-06", from), end: at("2027-01-06", to) }), 201);
  await block(open, "10:00", "11:00");
  await block(pinned, "10:30", "11:30");
  await block(overdue, "12:00", "13:00");
  await settle();
  return { late, unplaced, pinned, open, overdue, secrets: [late, unplaced, pinned, overdue] };
}

describe("private work done before its time", () => {
  it("is not there for someone who may not read it, whose view of that time is that it is free", async () => {
    const done = await hidden("done", { estimateMin: 60 });
    await settle();
    await expectStatus(call("PUT", `/api/work-items/${done}/status`, { status: "done" }), 200);
    vi.setSystemTime(new Date(at(MONDAY, "08:01")));
    await settle();
    const open = await planned("open", { estimateMin: 60 }, { department: "platform" });
    const seen = async (who: Record<string, string>) =>
      ((await asOperatorCalendar(who)).blocks as Block[]).map(({ todoId, start }) => [todoId, start]).sort();
    expect(await seen(outsider)).toEqual([[open, at(MONDAY, "09:00")]]);
    expect(await seen(insider)).toEqual([[done, at(MONDAY, "09:00")], [open, at(MONDAY, "09:00")]].sort());
  });
});

describe("GET /api/calendar", () => {
  it("shows a non-member the time of private work as busy and nothing else of it", async () => {
    const { late, unplaced, pinned, open, overdue, secrets } = await mixedCalendar();
    const full = await asOperatorCalendar(insider);
    // The member's reply holds private work in each list, so an empty one below is the filter's doing.
    for (const [list, id] of [["blocks", late], ["deadlines", late], ["overdue", overdue], ["unscheduled", unplaced], ["atRisk", unplaced], ["changedSinceSeen", late]] as const) {
      expect(full[list].map((row: { todoId: string }) => row.todoId), list).toContain(id);
    }
    expect(full.atRisk).toContainEqual(expect.objectContaining({ kind: "conflict", todoId: open, with: { kind: "todo", id: pinned } }));
    expect(full.blocks.filter((row: Block) => row.private).map((row: Block) => row.todoId).sort()).toContain(late);

    const reply = await asOperatorCalendar(outsider);
    expect(leaks(reply, ...secrets)).toBe(false);
    const times = (rows: Block[]) => rows.map((row) => [row.id, row.start, row.end]);
    expect(times(reply.blocks)).toEqual(times(full.blocks));
    const busy = reply.blocks.filter((row: Block) => row.private);
    expect(busy.length).toBeGreaterThan(0);
    for (const row of busy) {
      expect(row).toMatchObject({ doneMin: 0, deadlineState: null, reason: "" });
      expect(Object.keys(row)).not.toContain("todoId");
      expect(Object.keys(row)).not.toContain("title");
    }
    expect(reply.atRisk).toContainEqual(expect.objectContaining({ kind: "conflict", todoId: open, with: { kind: "busy" } }));
    expect(reply.blocks).toContainEqual(expect.objectContaining({ todoId: open, title: "release", private: false }));
  });

  it("leaves a private Todo out of what is overdue, with when its block starts and who holds it, and keeps an open one's", async () => {
    const { overdue, secrets } = await mixedCalendar();
    const open = await planned("shipping", { autoSchedule: false }, { department: "platform", dueAt: "2027-01-02" });
    await expectStatus(call("POST", `/api/work-items/${open}/assign`, { assignee: "route-worker" }), 200);
    await expectStatus(call("POST", "/api/calendar/blocks", { todoId: open, start: at("2027-01-07", "09:00"), end: at("2027-01-07", "10:00") }), 201);
    await settle();

    const full = await asOperatorCalendar(insider);
    expect(full.overdue.map((row: { todoId: string }) => row.todoId)).toEqual([open, overdue]);
    expect(full.overdue[1]).toMatchObject({ title: "zebrafish overdue", state: "missed", employee: "resident", nextBlock: at("2027-01-06", "12:00"), board: "home" });

    const reply = await asOperatorCalendar(outsider);
    expect(reply.overdue).toEqual([expect.objectContaining({ todoId: open, title: "shipping", state: "missed", employee: "route-worker", nextBlock: at("2027-01-07", "09:00"), board: "platform" })]);
    // The hidden Todo's deadline row is gone with its block's times, and neither its employee nor its next block is anywhere in the reply.
    expect(leaks(reply, ...secrets)).toBe(false);
    expect(JSON.stringify(reply)).not.toContain("resident");
    expect(JSON.stringify(reply.deadlines)).not.toContain(at("2027-01-06", "12:00"));
    // Nor is the board it is on, which names where the Todo is.
    expect(reply.boards.map((board: { slug: string }) => board.slug)).not.toContain("home");
  });

  it("leaves a private Todo out of the starts a repeat has armed, and keeps the line of an open one", async () => {
    const secret = await hidden("starts", { autoSchedule: false });
    const open = await planned("standup", { autoSchedule: false }, { department: "platform" });
    const { writeWorkItemStartAt } = await import("../../work-items/start-date.js");
    const { armDispatchSchedule } = await import("../../work-items/dispatch-schedule.js");
    for (const id of [secret, open]) {
      writeWorkItemStartAt(db, id, at("2027-01-06", "09:00"));
      armDispatchSchedule(db, id, "series:ser_example", null);
    }
    const full = await asOperatorCalendar(insider);
    expect(full.starts.map((row: { todoId: string }) => row.todoId)).toContain(secret);
    const reply = await asOperatorCalendar(outsider);
    expect(reply.starts.map((row: { todoId: string }) => row.todoId)).toEqual([open]);
    expect(leaks(reply, secret)).toBe(false);
  });

  it("keeps a reader's conflict when the hidden block is the one that starts first", async () => {
    const pinned = await hidden("first", { autoSchedule: false });
    const second = await hidden("second", { autoSchedule: false });
    const open = await planned("release", { autoSchedule: false }, { department: "platform" });
    const block = async (todoId: string, from: string, to: string) => (await expectStatus(
      call("POST", "/api/calendar/blocks", { todoId, start: at("2027-01-06", from), end: at("2027-01-06", to) }), 201)).block.id as string;
    await block(pinned, "09:00", "11:00");
    await block(second, "09:30", "11:00");
    const mine = await block(open, "10:00", "11:00");
    await settle();

    const conflicts = (await asOperatorCalendar(outsider)).atRisk.filter((item: { kind: string }) => item.kind === "conflict");
    // Once, however many hidden blocks lie over it, under the reader's own Todo and block.
    expect(conflicts).toEqual([{ kind: "conflict", todoId: open, title: "release", board: "platform", blockId: mine, with: { kind: "busy" } }]);
    expect(leaks(conflicts, pinned, second)).toBe(false);
  });

  it("leaves the reply whole while no board is private", async () => {
    const { late, overdue } = await mixedCalendar();
    clearPrivacy(db);
    const reply = await asOperatorCalendar(outsider);
    expect(reply.blocks).toContainEqual(expect.objectContaining({ todoId: late, title: "zebrafish late", private: false }));
    expect(reply.overdue.map((row: { todoId: string }) => row.todoId)).toContain(overdue);
  });
});

describe("GET /api/calendar, one viewer kind at a time (T039a)", () => {
  let scope: typeof import("../../work-items/department-scope.js");
  beforeAll(async () => {
    scope = await import("../../work-items/department-scope.js");
    scope.setEmployeeDepartmentResolver((name) => (name === "resident" ? "home" : undefined));
  });
  afterAll(() => scope.setEmployeeDepartmentResolver(null));

  /** A session of `employee` that also acts for `person`, on every board or on one. */
  async function actingFor(employee: string, person: string, scopeBoard: string | null = null) {
    const headers = toolCaller(employee);
    const { recordRequester } = await import("../privacy/requesters.js");
    recordRequester(db, headers[identity.CALLER_SESSION_HEADER], { person, source: "started", scopeBoard });
    return headers;
  }

  const viewers: Array<[string, () => Record<string, string> | Promise<Record<string, string>>, "whole" | "busy"]> = [
    ["the operator, on a board the operator made private", () => ({}), "whole"],
    ["a session of an agent of the board's department", () => toolCaller("resident"), "whole"],
    ["a session of a granted agent", () => insider, "whole"],
    ["a session of any other agent", () => outsider, "busy"],
    ["a session acting for a person who is on the board", () => actingFor("route-worker", "@operator"), "whole"],
    ["a session acting for them on that board only", () => actingFor("route-worker", "@operator", "home"), "whole"],
    ["a session acting for them on another board only", () => actingFor("route-worker", "@operator", "platform"), "busy"],
    ["a session acting for someone who is not on the board", () => actingFor("route-worker", "user:nobody"), "busy"],
  ];

  it.each(viewers)("%s reads private work %s", async (_who, headers, reads) => {
    const { late, unplaced, overdue, secrets } = await mixedCalendar();
    const reply = await asOperatorCalendar(await headers());
    const ids = (list: "blocks" | "deadlines" | "overdue" | "unscheduled") => reply[list].map((row: { todoId?: string }) => row.todoId);
    if (reads === "busy") return expect([leaks(reply, ...secrets), reply.overdue]).toEqual([false, []]);
    expect(ids("blocks")).toContain(late);
    expect(ids("deadlines")).toContain(late);
    expect(ids("overdue")).toContain(overdue);
    expect(ids("unscheduled")).toContain(unplaced);
  });

  it("hides from the operator a board a member made private", async () => {
    const { secrets } = await mixedCalendar();
    const { createUser } = await import("../../accounts/users.js");
    const member = createUser(db, { email: "member@example.test", displayName: "member", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    const { upsertGrant } = await import("../../accounts/board-members.js");
    upsertGrant(db, { userId: member.id, department: "home", role: "owner", grantedBy: "@operator" });
    makePrivate(db, "home", { changedBy: `user:${member.id}` });
    const reply = await asOperatorCalendar({});
    expect(leaks(reply, ...secrets)).toBe(false);
    // Nor who holds a hidden Todo, in any list. (Its block's time stays, as busy time with no name.)
    expect(JSON.stringify(reply)).not.toContain("resident");
  });
});

describe("external events, one viewer kind at a time (T039a)", () => {
  const [start, end] = [at("2027-01-05", "09:00"), at("2027-01-05", "10:00")];
  /** The contract's times-only row: an opaque id, when it is, and nothing of what it is. */
  const TIMES = { id: expect.stringMatching(/^gev_/), start, end, allDay: false, busy: true, ignored: false, editable: true };
  const TITLED = { ...TIMES, calendarId: "primary", eventId: "evt", calendarIgnored: false, title: "zebrafish dentist" };

  async function actingFor(person: string, scopeBoard: string | null = null) {
    const headers = toolCaller("route-worker");
    const { recordRequester } = await import("../privacy/requesters.js");
    recordRequester(db, headers[identity.CALLER_SESSION_HEADER], { person, source: "started", scopeBoard });
    return headers;
  }

  const eventOn = (owner: string) => db.prepare(`INSERT OR REPLACE INTO calendar_external_events
    (owner, calendar_id, event_id, title, "start", "end", all_day, busy, organizer_self, attendee_count, editable, etag, updated)
    VALUES (?, 'primary', 'evt', 'zebrafish dentist', ?, ?, 0, 1, 1, 0, 1, 'etag', ?)`).run(owner, start, end, start);
  const calendarOf = (owner: string, who: Record<string, string>) =>
    call("GET", `/api/calendar?owner=${owner}&from=${MONDAY}&to=2027-01-17`, undefined, who);

  beforeEach(() => {
    db.prepare("DELETE FROM calendar_external_events").run();
    makePrivate(db, "mine", { personalOwner: "@operator" });
    grantEmployee(db, "mine", "clerk");
  });

  const viewers: Array<[string, () => Record<string, string> | Promise<Record<string, string>>, typeof TIMES]> = [
    ["the owner", () => ({}), TITLED],
    ["a session acting for the owner", () => actingFor("@operator"), TITLED],
    ["a session of an agent granted on the owner's personal board", () => toolCaller("clerk"), TITLED],
    ["a session acting for the owner on one board only", () => actingFor("@operator", "home"), TIMES],
    ["a session of an agent granted on another private board", () => insider, TIMES],
    ["a session of any other agent", () => outsider, TIMES],
    ["a session acting for someone else", () => actingFor("user:nobody"), TIMES],
  ];

  it.each(viewers)("%s", async (_who, headers, reads) => {
    eventOn("@operator");
    expect((await expectStatus(calendarOf("@operator", await headers()), 200)).external).toStrictEqual([reads]);
  });

  it("gives the operator nothing of a member's calendar", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const member = createUser(db, { email: "events@example.test", displayName: "events", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    eventOn(`user:${member.id}`);
    expect((await calendarOf(`user:${member.id}`, {})).status).toBe(403);
  });
});

describe("a Todo's schedule and deadline fixes", () => {
  it("answer a non-member as for a Todo that does not exist", async () => {
    const id = await hidden("late", { estimateMin: 1000 }, { dueAt: at(MONDAY, "17:00") });
    for (const route of ["schedule", "deadline-fixes"]) {
      expect((await call("GET", `/api/work-items/${id}/${route}`, undefined, insider)).status).toBe(200);
      const reply = await call("GET", `/api/work-items/${id}/${route}`, undefined, outsider);
      expect([reply.status, leaks(reply.body)]).toEqual([404, false]);
    }
  });

  it("offer no fix that names the block of a Todo the reader may not see", async () => {
    // Auto-scheduled, so unpinning its block would move it out of the way.
    const pinned = await hidden("pinned", { estimateMin: 480 });
    const placed = await expectStatus(
      call("POST", "/api/calendar/blocks", { todoId: pinned, start: at(MONDAY, "09:00"), end: at(MONDAY, "17:00") }), 201);
    const open = await planned("release", { estimateMin: 120 }, { department: "platform", dueAt: at(MONDAY, "17:30") });
    await settle();
    const fixes = async (who?: Record<string, string>) =>
      (await expectStatus(call("GET", `/api/work-items/${open}/deadline-fixes`, undefined, who ?? {}), 200)).fixes as Array<{ blockId?: string }>;
    expect((await fixes()).map((fix) => fix.blockId)).toContain(placed.block.id);

    // Now the board is another person's own: the operator is not on it.
    makePrivate(db, "home", { personalOwner: "user:someone" });
    expect((await fixes()).map((fix) => fix.blockId)).not.toContain(placed.block.id);
    const applied = await call("POST", `/api/work-items/${open}/deadline-fixes`, { kind: "free_block", blockId: placed.block.id });
    expect([applied.status, applied.body.code]).toEqual([404, "calendar_not_found"]);
    expect(db.prepare("SELECT pinned FROM calendar_work_blocks WHERE id = ?").pluck().get(placed.block.id)).toBe(1);
  });
});

describe("unpin fixes beside hidden blocks", () => {
  /** Two hidden blocks that would each help more than the one open block, all on the day the deadline falls. */
  async function crowdedDay() {
    const pin = async (todoId: string, from: string, to: string) => (await expectStatus(
      call("POST", "/api/calendar/blocks", { todoId, start: at(MONDAY, from), end: at(MONDAY, to) }), 201)).block.id as string;
    const first = await pin(await hidden("first", { estimateMin: 180 }), "09:00", "12:00");
    const second = await pin(await hidden("second", { estimateMin: 180 }), "12:00", "15:00");
    const open = await pin(await planned("open", { estimateMin: 120 }, { department: "platform" }), "15:00", "17:00");
    const urgent = await planned("release", { estimateMin: 240 }, { department: "platform", dueAt: at(MONDAY, "17:30") });
    await settle();
    return { first, second, open, urgent };
  }

  const named = async (todoId: string) =>
    ((await expectStatus(call("GET", `/api/work-items/${todoId}/deadline-fixes`), 200)).fixes as Array<{ blockId?: string }>)
      .flatMap((fix) => (fix.blockId ? [fix.blockId] : []));

  it("offers the block the reader may unpin when better ones are hidden", async () => {
    const { first, second, open, urgent } = await crowdedDay();
    expect((await named(urgent)).sort()).toEqual([first, second].sort());
    makePrivate(db, "home", { personalOwner: "user:someone" });
    expect(await named(urgent)).toEqual([open]);
  });

  it("does not tell the operator to unpin a block they could not", async () => {
    const pinned = await hidden("pinned", { estimateMin: 480 });
    await expectStatus(
      call("POST", "/api/calendar/blocks", { todoId: pinned, start: at(MONDAY, "09:00"), end: at(MONDAY, "17:00") }), 201);
    await planned("release", { estimateMin: 120 }, { department: "platform", dueAt: at(MONDAY, "17:30") });
    await settle();
    const warned = async () => {
      db.prepare("UPDATE calendar_deadline_states SET told_state = NULL").run();
      sent.length = 0;
      repair.run("@operator");
      await settle();
      return sent.join("\n");
    };
    expect(await warned()).toContain("unpin a work block");
    makePrivate(db, "home", { personalOwner: "user:someone" });
    const message = await warned();
    expect(message).toContain("release");
    expect(message).not.toContain("unpin a work block");
  });
});

describe("the block routes", () => {
  it("answer a non-member naming a private Todo or its block as for one that does not exist", async () => {
    const id = await hidden("pinned", { autoSchedule: false });
    const span = { start: at("2027-01-06", "10:00"), end: at("2027-01-06", "11:00") };
    const placed = await expectStatus(call("POST", "/api/calendar/blocks", { todoId: id, owner: "@operator", ...span }, insider), 201);
    expect(placed.block).toMatchObject({ todoId: id, title: "zebrafish pinned", private: true });

    const sized = { ...outsider, "content-length": "1" };
    const attempts = [
      await call("POST", "/api/calendar/blocks", { todoId: id, owner: "@operator", ...span }, outsider),
      await call("PATCH", `/api/calendar/blocks/${placed.block.id}`, { doneMin: 30 }, outsider),
      await call("PATCH", `/api/calendar/blocks/${placed.block.id}`, {}, outsider),
      await call("DELETE", `/api/calendar/blocks/${placed.block.id}`, {}, sized),
    ];
    for (const reply of attempts) expect([reply.status, reply.body.code, leaks(reply.body)]).toEqual([404, "calendar_not_found", false]);
    expect(db.prepare("SELECT done_min FROM calendar_work_blocks WHERE id = ?").pluck().get(placed.block.id)).toBe(0);
  });
});

describe("lightening a day", () => {
  it("moves private work for a non-member without naming it", async () => {
    await planned("high", { estimateMin: 240 }, { department: "platform", priority: 3 });
    await planned("medium", { estimateMin: 120 }, { department: "platform", priority: 2 });
    const low = await hidden("low", { estimateMin: 120 }, { priority: 1 });
    await settle();

    const reply = await expectStatus(
      call("POST", `/api/calendar/day-load/${MONDAY}/defer`, { owner: "@operator" }, { ...outsider, "content-length": "1" }), 200);
    expect([reply.moved, reply.added, leaks(reply, low)]).toEqual([[], [], false]);
    // The calendar is still lightened: only the reply is narrowed.
    expect((await readCalendar()).days[0]).toMatchObject({ plannedMin: 360 });
  });
});

describe("repair's own output", () => {
  it("tells the operator nothing of a deadline on a board they are not on", async () => {
    await hidden("late", { estimateMin: 1000 }, { dueAt: at(MONDAY, "17:00") });
    await planned("overdue", { estimateMin: 1000 }, { department: "platform", dueAt: at(MONDAY, "17:00") });
    await settle();
    makePrivate(db, "home", { personalOwner: "user:someone" });
    db.prepare("UPDATE calendar_deadline_states SET told_state = NULL").run();
    sent.length = 0;
    repair.run("@operator");
    await settle();
    expect(sent.join("\n")).toContain("overdue");
    expect(leaks(sent)).toBe(false);
  });

  it("keeps a private deadline out of the attention list of someone not on the board", async () => {
    const id = await hidden("late", { estimateMin: 1000 }, { dueAt: at(MONDAY, "17:00") });
    await settle();
    const queue = async () => (await expectStatus(call("GET", "/api/work-items?needsAttentionFor=me"), 200)).workItems;
    expect((await queue()).map((row: { id: string }) => row.id)).toContain(id);
    makePrivate(db, "home", { personalOwner: "user:someone" });
    expect(leaks(await queue(), id)).toBe(false);
  });
});

describe("the frames calendar writes send", () => {
  it("reach no socket that may not read the Todo", async () => {
    const id = await hidden("pinned", { autoSchedule: false });
    const placed = await expectStatus(
      call("POST", "/api/calendar/blocks", { todoId: id, start: at("2027-01-06", "10:00"), end: at("2027-01-06", "11:00") }), 201);
    const emit = vi.spyOn(context, "emit");
    await expectStatus(call("PATCH", `/api/calendar/blocks/${placed.block.id}`, { doneMin: 30 }), 200);
    const frames = emit.mock.calls.map(([event, payload]) => [event, payload] as const);
    emit.mockRestore();
    expect(frames.length).toBeGreaterThan(0);
    const { operatorMessages } = await import("../privacy/feed.js");
    for (const [event, payload] of frames) {
      const forSocket = operatorMessages(() => db, event, payload);
      expect(forSocket(() => ({ kind: "nobody" }))).toBeNull();
      expect(forSocket(() => ({ kind: "person", slots: ["@operator"] }))).not.toBeNull();
    }
  });
});
