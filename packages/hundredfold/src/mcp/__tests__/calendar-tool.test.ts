import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, blocksOf, call, createTodo, expectStatus, freshGoogle, MONDAY, planned, spans, startSync, stopSync, WORK, type SyncHarness,
} from "../../calendar/google/__tests__/sync-harness.js";
import { mcpClient, type McpClient } from "../../calendar/__tests__/mcp-client.js";
import { clearPrivacy, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";

/** The `calendar` tool, op by op, against the calendar's real routes (contracts/mcp-calendar.md). */

const TUESDAY = "2027-01-05";
let h: SyncHarness;
let agent: McpClient;

async function session(opts: { employee?: string | null; actsFor?: string } = {}): Promise<{ id: string; client: McpClient }> {
  const { employee = "route-worker", actsFor } = opts;
  const { id } = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, ...(employee ? { employee } : {}) } as never);
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  if (actsFor) recordRequester(h.db, id, { person: actsFor, source: "started", scopeBoard: null });
  return { id, client: await mcpClient(id) };
}

beforeAll(async () => {
  h = await startSync();
}, 60_000);
afterAll(stopSync);
beforeEach(async () => {
  await freshGoogle();
  clearPrivacy(h.db);
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  agent = (await session({ actsFor: "@operator" })).client;
});

const read = (client = agent, args: Record<string, unknown> = {}) => client.calendar({ op: "read", from: MONDAY, to: "2027-01-10", ...args });
const idIn = (text: string, prefix: string): string => new RegExp(`${prefix}_[0-9a-f]+`).exec(text)![0];

describe("read", () => {
  it("is one line an item in the calendar's own zone, then deadlines and what is at risk", async () => {
    const report = await planned("Write report", { estimateMin: 60 });
    const late = await planned("Tax\n- return", { estimateMin: 2000 }, { dueAt: TUESDAY });
    await expectStatus(call("POST", "/api/calendar/busy", { title: "School run", start: at(MONDAY, "15:00"), end: at(MONDAY, "15:30"), repeat: { freq: "weekly", days: ["mon"] } }), 201);
    await expectStatus(call("POST", "/api/calendar/time-off", { from: "2027-01-07", to: "2027-01-08" }), 201);
    await expectStatus(call("PUT", "/api/calendar/overrides/2027-01-06", { kind: "block", ranges: [["00:00", "13:00"], ["15:00", "24:00"]] }), 200);
    const text = await read();
    const lines = text.split("\n");
    expect(lines[0]).toBe("Calendar of @operator, Mon 2027-01-04 to Sun 2027-01-10, times in Europe/London");
    const [block] = await blocksOf(report);
    expect(text).toContain(`Write report [block ${block!.id}, ${report}]`);
    expect(text).toMatch(/Mon 2027-01-04 15:00–15:30 School run \[busy busy_\w+, repeats\]/);
    expect(text).toMatch(/Thu 2027-01-07 to Fri 2027-01-08 all day Days off \[busy busy_\w+\]/);
    expect(text).toContain("Changed hours:\n- 2027-01-06 no work 13:00–15:00");
    // A title holds no line of its own.
    expect(text).toContain(`Deadlines:\n- 2027-01-05 Tax - return [${late}, soft, will miss]`);
    expect(text).toMatch(new RegExp(`At risk:\n- Tax - return \\[${late}\\] will miss, .+ short`));
    expect(text).toMatch(/Schedules:\n- Work hours \[sch_\w+\]\n- Any time \[sch_\w+\]$/);
  });

  it("says of an order what is wrong with it, and names a held repeat as a repeat", async () => {
    const [write, send, draft] = [await createTodo({ title: "Write" }), await createTodo({ title: "Send" }), await createTodo({ title: "Draft" })];
    const set = async (id: string, body: Record<string, unknown>) => {
      const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
      await expectStatus(call("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, ...body }), 200);
    };
    for (const [id, time] of [[write, "14:00"], [send, "10:00"]] as const) await set(id, { fixedStart: at(MONDAY, time), fixedDurationMin: 30 });
    await set(send, { orders: [{ do: "set", earlier: write, kind: "after" }] });
    const body = { board: "platform", template: { title: "Practice" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY };
    const practice = (await expectStatus(call("POST", "/api/calendar/series", body), 201)).series.id as string;
    await expectStatus(call("PATCH", `/api/calendar/series/${practice}`, { orders: [{ do: "set", earlier: draft, kind: "must_after" }] }), 200);
    await expectStatus(call("POST", `/api/work-items/${draft}/status`, { status: "cancelled" }), 200);
    const text = await read();
    expect(text).toContain(`- Send [${send}] out of order: it comes after ${write} Write but is planned to start before that ends`);
    expect(text).toContain(`- Practice [repeating ${practice}] held: it waits for ${draft} Draft, which was cancelled, so a person has to choose`);
    expect(text).not.toContain("undefined");
  });

  it("says so when there is nothing, and names what is missing", async () => {
    expect(await read()).toContain("Nothing on it in this range.");
    expect(await agent.calendar({ op: "read" })).toBe("Error: reading the calendar rejected (400): from and to must be ISO 8601 dates or date-times");
  });

  it("takes whole days in the calendar's zone across midnight and summer time", async () => {
    await expectStatus(call("POST", "/api/calendar/busy", { title: "Night", start: at("2027-07-05", "21:00"), end: at("2027-07-05", "23:00") }), 201);
    await expectStatus(call("POST", "/api/calendar/busy", { title: "Later", start: at("2027-07-06", "21:00"), end: at("2027-07-07", "01:00") }), 201);
    const text = await read(agent, { from: "2027-07-05", to: "2027-07-07" });
    expect(text).toMatch(/Mon 2027-07-05 22:00–24:00 Night/);
    expect(text).toMatch(/Tue 2027-07-06 22:00–02:00 Wed 2027-07-07 Later/);
  });
});

describe("set_todo", () => {
  it("sets and clears a Todo's scheduling fields, and confirms an estimate", async () => {
    const id = await createTodo({ title: "Plan" });
    const any = /Any time \[(sch_\w+)\]/.exec(await read())![1];
    expect(await agent.calendar({
      op: "set_todo", todoId: id, reason: "as asked",
      args: { estimateMin: 90, progressMin: 30, autoSchedule: true, minChunkMin: 45, dailyCapMin: 60, schedule: any, deadlineKind: "hard" },
    })).toBe(`${id} on the calendar of @operator: estimate 1h 30m (suggested), 30m done, 1h left, auto-scheduled, blocks of at least 45m, at most 1h a day, schedule ${any}, hard deadline. Not scheduled: it is being planned now`);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { confirm: true } })).toContain("estimate 1h 30m (confirmed)");
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { fixedStart: "2027-01-05T09:00", fixedDurationMin: 60, noChunks: true } }))
      .toContain(`fixed at ${at(TUESDAY, "09:00")} for 1h, in one block`);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { fixedStart: null, estimateMin: null, autoSchedule: false, schedule: null } }))
      .toContain("no estimate, 30m done, not auto-scheduled, in one block");
    expect(h.db.prepare("SELECT actor, reason FROM calendar_changes WHERE entity = 'todo_schedule' AND source = 'tool' ORDER BY rowid LIMIT 1").get())
      .toEqual({ actor: "employee:route-worker", reason: "as asked" });
  });

  it("sets, reads and clears a preferred time, which a fixed time replaces", async () => {
    const id = await createTodo({ title: "Walk the dog" });
    const set = await agent.calendar({ op: "set_todo", todoId: id, args: { estimateMin: 30, autoSchedule: true, preferredTime: "12:30" } });
    expect(set).toContain("preferred time around 12:30, give or take 1 hour");
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { preferredFlexMin: 1440 } })).toContain("preferred time any time that day");
    const any = await agent.calendar({ op: "set_todo", todoId: await createTodo({ title: "Stretch" }), args: { estimateMin: 30, autoSchedule: true, preferredFlexMin: 1440 } });
    expect(any).toContain("preferred time any time that day");
    expect(any).not.toContain("around");
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { fixedStart: "2027-01-05T09:00", fixedDurationMin: 30 } }))
      .toMatch(/fixed at \S+ for 30m(?!.*preferred time)/);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { preferredTime: "12:30", preferredFlexMin: 30 } }))
      .toMatch(/preferred time around 12:30, give or take 30 minutes(?!.*fixed at)/);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { preferredTime: null } })).not.toContain("preferred time");
  });

  it("refuses a preferred time that is not a time of day, and a fixed time sent with one", async () => {
    const id = await createTodo({ title: "Plan" });
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { preferredTime: "12:32" } })).toMatch(/rejected \(400\): preferredTime must be a time of day/);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { preferredTime: "12:30", preferredFlexMin: 45 } })).toMatch(/preferredFlexMin must be 30, 60, 120 or 1440/);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { preferredTime: "12:30", fixedStart: "2027-01-05T09:00", fixedDurationMin: 30 } }))
      .toMatch(/fixed time or a preferred time, not both/);
  });

  it("passes on what the gateway refuses, by field", async () => {
    const id = await createTodo({ title: "Plan" });
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { deadlineKind: "firm" } })).toMatch(/^Error: scheduling \S+ rejected \(400\): deadlineKind must be/);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { colour: "red" } })).toContain("Unsupported field: colour");
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { confirm: "yes" } })).toContain("confirm must be true");
    expect(await agent.calendar({ op: "set_todo", args: { estimateMin: 5 } })).toBe("Error: set_todo needs todoId");
  });

  it("never moves the Todo to the calendar named", async () => {
    const id = await createTodo({ title: "Plan" });
    expect(await agent.calendar({ op: "set_todo", todoId: id, owner: "user:usr_000000000000", args: { estimateMin: 5 } }))
      .toBe(`Error: ${id} is on the calendar of @operator: leave owner out`);
    expect(await agent.calendar({ op: "set_todo", todoId: id, owner: "@operator", args: { estimateMin: 5 } })).toContain("estimate 5m");
  });

  it("reads the version again when somebody wrote between", async () => {
    const id = await createTodo({ title: "Raced" });
    const { handleMcpRequest, buildTools } = await import("../server.js");
    let patched = 0;
    const replies = [{ version: 1 }, { code: "todo_version_conflict", error: "changed" }, { version: 2 }, { todoId: id, owner: "@operator", estimateMin: null, deadlineKind: "soft", remainingMin: null }];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      const body = replies.shift();
      if (init.method === "PATCH") patched += 1;
      return { status: body?.code ? 409 : 200, text: async () => JSON.stringify(body) };
    }) as unknown as typeof fetch;
    const reply = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "calendar", arguments: { op: "set_todo", todoId: id, args: { noChunks: true } } } },
      buildTools({ calendarEnabled: true }), { gatewayUrl: "http://x", fetchFn, callerSessionId: "s", sessionCapability: "c" });
    expect((reply!.result as { isError?: boolean }).isError).toBeUndefined();
    expect(patched).toBe(2);
  });
});

describe("a Todo's Planned line, taken off the calendar and put back (plan calls C62 and C63)", () => {
  const blocksIn = (id: string) => h.db.prepare("SELECT COUNT(*) FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(id) as number;

  it("says where the Todo is on the calendar, in its zone, and why it is not", async () => {
    const plain = await createTodo({ title: "Plain" });
    expect(await agent.calendar({ op: "set_todo", todoId: plain, args: { estimateMin: 30 } })).toContain("Not scheduled: Auto-schedule is off");
    await expectStatus(call("POST", "/api/calendar/busy", { start: at(MONDAY, "10:00"), end: at(MONDAY, "10:30") }), 201);
    await expectStatus(call("POST", "/api/calendar/busy", { start: at(MONDAY, "11:30"), end: at(MONDAY, "12:00") }), 201);
    const id = await planned("Report", { estimateMin: 180, minChunkMin: 30 });
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { estimateMin: 180 } }))
      .toContain("Planned: Mon 2027-01-04 09:00–10:00 and 2 more (Mon 2027-01-04 10:40–11:30, Mon 2027-01-04 12:10–13:20)");
  });

  it("says why a Todo in the not scheduled list has no time", async () => {
    const id = await planned("Long", { estimateMin: 900, noChunks: true });
    expect(await read()).toContain(`Long [${id}] 15h left: no single slot is long enough`);
  });

  it("turns Auto-schedule off and takes the blocks that have not started, as one change", async () => {
    const id = await planned("Report", { estimateMin: 60 });
    await blocksOf(id);
    expect(blocksIn(id)).toBe(1);
    const text = await agent.calendar({ op: "set_todo", todoId: id, args: { autoSchedule: false } });
    expect(text).toContain("not auto-scheduled");
    expect(text).toContain("Not scheduled: Auto-schedule is off");
    expect(blocksIn(id)).toBe(0);
  });

  it("takes a Todo off the calendar, pinned blocks too, and Schedule it brings it back", async () => {
    const id = await planned("Report", { estimateMin: 60 });
    const [block] = await blocksOf(id);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: true }, { "content-length": "1" }), 200);
    const removed = await agent.calendar({ op: "set_todo", todoId: id, reason: "not this week", args: { removeFromCalendar: true } });
    expect(removed).toContain("not auto-scheduled");
    expect(removed).toContain("Not scheduled: Auto-schedule is off");
    expect(blocksIn(id)).toBe(0);
    expect(h.db.prepare("SELECT reason FROM calendar_changes WHERE entity = 'block' AND entity_id = ?").pluck().all(block!.id).at(-1)).toBe("not this week");
    const back = await agent.calendar({ op: "set_todo", todoId: id, args: { autoSchedule: true } });
    expect(back).toContain("auto-scheduled");
    expect(spans(await blocksOf(id))).toEqual(["04 09:00-10:00"]);
  });

  it("is refused, naming where to change it, for a Todo at its fixed time", async () => {
    const id = await createTodo({ title: "Meeting" });
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { fixedStart: "2027-01-05T09:00", fixedDurationMin: 30 } }))
      .toContain("At its fixed time: Tue 2027-01-05 09:00–09:30");
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { removeFromCalendar: true } }))
      .toMatch(/conflicted \(409\): That Todo is at a fixed time: change or clear the fixed time instead/);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { removeFromCalendar: true, estimateMin: 5 } })).toContain("with nothing else");
  });
});

describe("busy and time_off", () => {
  it("adds, changes and removes busy time", async () => {
    const added = await agent.calendar({ op: "busy", reason: "booked", args: { title: "Dentist", start: "2027-01-05T09:00", end: "2027-01-05T10:00", bufferAfterMin: 15 } });
    const id = idIn(added, "busy");
    expect(added).toBe(`Added Unavailable ${id}: Dentist, ${at(TUESDAY, "09:00")} to ${at(TUESDAY, "10:00")}.`);
    expect(await agent.calendar({ op: "busy", args: { id, title: "Doctor", repeat: { freq: "weekly", days: ["tue"] } } }))
      .toBe(`Changed Unavailable ${id}: Doctor, ${at(TUESDAY, "09:00")} to ${at(TUESDAY, "10:00")}, repeating.`);
    expect(await agent.calendar({ op: "busy", args: { id, remove: true } })).toBe(`Removed busy time ${id}.`);
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_busy_blocks").pluck().get()).toBe(0);
    expect(await agent.calendar({ op: "busy", args: { title: "No time" } })).toBe("Error: adding busy time rejected (400): start is required");
    expect(await agent.calendar({ op: "busy", args: { remove: true } })).toBe("Error: busy needs id to remove one");
  });

  it("marks days off and unmarks them", async () => {
    const text = await agent.calendar({ op: "time_off", from: "2027-01-07", to: "2027-01-08", reason: "away" });
    const id = idIn(text, "busy");
    expect(text).toContain(`Marked days off ${id}, 2027-01-07 to 2027-01-08.`);
    expect(await agent.calendar({ op: "busy", args: { id, remove: true } })).toBe(`Removed busy time ${id}.`);
    expect(await agent.calendar({ op: "time_off", from: "Thursday", to: "2027-01-08" })).toContain("from must be a date, YYYY-MM-DD");
  });
});

describe("each kind of blocked time", () => {
  it("is made with `kind` on the busy op, with a note, and is told apart when the calendar is read", async () => {
    const block = await agent.calendar({ op: "busy", args: { kind: "block", note: "deep work", start: "2027-01-05T13:00", end: "2027-01-05T15:00" } });
    const blockId = idIn(block, "busy");
    expect(block).toBe(`Added Block time ${blockId}: Block time, ${at(TUESDAY, "13:00")} to ${at(TUESDAY, "15:00")}. Note: deep work.`);
    const event = await agent.calendar({ op: "busy", args: { kind: "event", title: "Standup", repeat: { freq: "daily" }, start: "2027-01-05T09:00", end: "2027-01-05T09:15" } });
    expect(event).toMatch(/^Added Fixed event busy_\w+: Standup, .+, repeating\.$/);
    const text = await read();
    expect(text).toMatch(new RegExp(`Block time \\[busy ${blockId}, block time\\] \\(deep work\\)`));
    expect(text).toMatch(/Standup \[busy busy_\w+, fixed event, repeats\]/);
    expect(await agent.calendar({ op: "busy", args: { id: blockId, note: null } })).toMatch(/^Changed Block time /);
    expect(await read()).not.toContain("deep work");
  });

  it("is refused with the gateway's own words when it asks for what the kind does not allow", async () => {
    expect(await agent.calendar({ op: "busy", args: { kind: "event", start: "2027-01-05T09:00", end: "2027-01-05T10:00" } })).toMatch(/^Error: adding busy time rejected \(400\): A fixed event needs a title/);
    expect(await agent.calendar({ op: "busy", args: { kind: "block", repeat: { freq: "daily" }, start: "2027-01-05T09:00", end: "2027-01-05T10:00" } })).toMatch(/does not repeat/);
  });

  it("keeps the reason for the change log, and Days off take a note too", async () => {
    const added = await agent.calendar({ op: "busy", reason: "asked by Sam", args: { note: "crown", title: "Dentist", start: "2027-01-05T09:00", end: "2027-01-05T10:00" } });
    expect(added).toContain("Note: crown.");
    const off = await agent.calendar({ op: "time_off", from: "2027-01-07", to: "2027-01-08", args: { note: "away" } });
    expect(await read()).toMatch(/Days off \[busy busy_\w+\] \(away\)/);
    expect(off).toContain("Marked days off");
  });
});

describe("override", () => {
  it("lightens a day with the page's own route, which is an op's kind and not a new op", async () => {
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "lighten" } })).toBe(`No block needed to move off ${TUESDAY}.`);
  });

  const stored = () => h.db.prepare("SELECT kind, ranges FROM calendar_day_overrides").get() as { kind: string; ranges: string } | undefined;

  it.each([
    ["block", ["13:00-15:00"], [["00:00", "13:00"], ["15:00", "24:00"]]],
    ["block", ["16:00-17:00", "09:00–10:00"], [["00:00", "09:00"], ["10:00", "16:00"], ["17:00", "24:00"]]],
    ["start_later", ["00:00-11:00"], [["11:00", "24:00"]]],
    ["stop_early", ["15:00-24:00"], [["00:00", "15:00"]]],
  ])("takes the hours named out of the day: %s %j", async (kind, ranges, open) => {
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind, ranges } })).toBe(`${TUESDAY} has no work in ${ranges.join(", ")}.`);
    expect([stored()!.kind, JSON.parse(stored()!.ranges)]).toEqual([kind, open]);
  });

  it("turns a day off and resets it", async () => {
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "off" } })).toBe(`${TUESDAY} is a day off.`);
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "reset" } })).toBe(`${TUESDAY} is back to its usual hours.`);
    expect(stored()).toBeUndefined();
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "reset" } })).toContain("failed (404)");
  });

  it("refuses hours it cannot read, and no hours at all", async () => {
    for (const ranges of [["13-15"], ["15:00-13:00"], ["09:00-11:00", "10:00-12:00"], []]) {
      expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "block", ranges } })).toContain("ranges must name the hours to take out of the day");
    }
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "block", ranges: "13:00-15:00" } })).toContain("args.ranges must be an array");
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "block" } })).toContain('such as ["13:00-15:00"]');
    // Each says what it wants as hours taken out, never as the hours the gateway keeps open.
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "start_later", ranges: ["11:00-24:00"] } })).toContain('such as ["00:00-11:00"]');
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "stop_early", ranges: ["00:00-15:00"] } })).toContain('such as ["15:00-24:00"]');
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "block", ranges: ["00:00-12:00", "12:00-24:00"] } })).toContain("use kind off");
    expect(await agent.calendar({ op: "override", args: { day: TUESDAY, kind: "lunch", ranges: ["13:00-15:00"] } })).toContain("kind must be start_later, stop_early, block or off");
    expect(stored()).toBeUndefined();
  });
});

describe("work_block", () => {
  it("places, unpins, moves, records done time on and removes a Todo's block", async () => {
    const id = await createTodo({ title: "Draft" });
    const placed = await agent.calendar({ op: "work_block", todoId: id, args: { start: "2027-01-05T14:00", end: "2027-01-05T15:00" } });
    const block = idIn(placed, "blk");
    expect(placed).toBe(`Placed work block ${block} for ${id}: ${at(TUESDAY, "14:00")} to ${at(TUESDAY, "15:00")}, pinned.`);
    expect(await agent.calendar({ op: "work_block", args: { id: block, pinned: false } })).toContain("not pinned");
    expect(await agent.calendar({ op: "work_block", args: { id: block, start: "2027-01-05T16:00", doneMin: 30 } }))
      .toBe(`Changed work block ${block} for ${id}: ${at(TUESDAY, "16:00")} to ${at(TUESDAY, "17:00")}, pinned, 30m done.`);
    expect(spans(await blocksOf(id))).toEqual(["05 16:00-17:00"]);
    expect(await agent.calendar({ op: "work_block", args: { id: block, remove: true } })).toBe(`Removed work block ${block}.`);
    expect(await agent.calendar({ op: "work_block", args: { start: "2027-01-05T14:00", end: "2027-01-05T15:00" } })).toContain("todoId must be");
  });
});

describe("skip", () => {
  // A board is there once a Todo is on it.
  beforeAll(() => createTodo({ title: "seed", department: "platform" }));

  /** A repeating Todo from today, and the Todo it has made. */
  async function repeating(extra: Record<string, unknown> = {}): Promise<string> {
    for (const table of ["calendar_series", "calendar_occurrences"]) h.db.prepare(`DELETE FROM ${table}`).run();
    const body = { board: "platform", template: { title: "Water the plants" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY, leadMin: 0, ...extra };
    return (await expectStatus(call("POST", "/api/calendar/series", body), 201)).series.occurrences[0].todoId;
  }
  const row = (id: string) => h.db.prepare(`SELECT w.status, o.outcome FROM work_items w JOIN calendar_occurrences o ON o.todo_id = w.id WHERE w.id = ?`).get(id);

  it("cancels one Todo of a repeating one, with the reason on the calendar's record", async () => {
    const id = await repeating();
    expect(await agent.calendar({ op: "skip", todoId: id, reason: "it rained" }))
      .toBe(`Skipped ${id}, the one for ${MONDAY}: that Todo is cancelled, and the next one comes as usual.`);
    expect(row(id)).toEqual({ status: "cancelled", outcome: "skipped_by_person" });
    expect(h.db.prepare("SELECT actor, reason FROM calendar_changes WHERE entity = 'series' AND json_extract(after, '$.skipped') = ?").get(id))
      .toEqual({ actor: "employee:route-worker", reason: "it rained" });
    expect(await agent.calendar({ op: "skip", todoId: id })).toBe(`Error: skipping ${id} conflicted (409): That occurrence is already closed`);
  });

  it("answers the gateway's own reason for one that may not be skipped (plan call C39)", async () => {
    const id = await repeating();
    const says = async (reason: string) => {
      expect(await agent.calendar({ op: "skip", todoId: id })).toBe(`Error: skipping ${id} conflicted (409): ${reason}`);
      expect(row(id)).toMatchObject({ outcome: null });
    };
    const status = (value: string) => h.db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run(value, id);
    status("in_review");
    await says("That occurrence is in review, and closing it is the operator's decision");
    status("executing");
    await says("That occurrence is being worked on by somebody else, and skipping it would cancel their work");
    status("backlog");
    await createTodo({ title: "fill the can", parentId: id });
    await says("That occurrence has open sub-Todos: close them first");
  });

  it("is for a Todo of a repeating one that the session may read, on a calendar open to it", async () => {
    expect(await agent.calendar({ op: "skip" })).toBe("Error: skip needs todoId");
    const plain = await createTodo({ title: "once" });
    expect(await agent.calendar({ op: "skip", todoId: plain })).toContain("(404)");
    const id = await repeating();
    const stranger = (await session({ employee: null })).client;
    expect(await stranger.calendar({ op: "skip", todoId: id })).toContain("refused (403)");
    expect(row(id)).toMatchObject({ outcome: null });
    makePrivate(h.db, "platform", { changedBy: "@operator" });
    const outsider = (await session({ employee: "nobody-there" })).client;
    expect(await outsider.calendar({ op: "skip", todoId: id })).toContain("(404)");
  });
});

describe("link_event", () => {
  const event = { calendarId: WORK, eventId: "m1" };
  beforeEach(async () => {
    h.google.userAdds(WORK, "m1", {
      summary: "Client call", start: { dateTime: at(MONDAY, "11:00") }, end: { dateTime: at(MONDAY, "12:00") }, organizer: { self: true },
    });
    await expectStatus(call("PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }] }), 200);
    await h.sync();
  });

  it("names the event in a read, makes it a Todo, unlinks it and ignores it", async () => {
    expect(await read()).toContain(`Mon 2027-01-04 11:00–12:00 Client call [event, calendarId ${WORK}, eventId m1]`);
    expect(await agent.calendar({ op: "link_event", args: { ...event, board: "no-such-board" } })).toContain("board is not a board you can use");
    // With no board named it is on its owner's personal one, which is private.
    const linked = await agent.calendar({ op: "link_event", args: event });
    const todo = /The event is (\S+)\.$/.exec(linked)![1];
    expect(linked).toMatch(/^PRIVATE BOARD /);
    expect(await agent.calendar({ op: "link_event", reason: "it was cancelled", args: { ...event, unlink: true } })).toContain(`The event and ${todo} no longer follow each other.`);
    expect(h.db.prepare("SELECT reason FROM calendar_changes WHERE entity = 'event'").pluck().all()).toEqual(["it was cancelled"]);
    expect(await agent.calendar({ op: "link_event", args: { ...event, ignore: true } })).toContain("no longer takes up time");
    expect(await read()).toContain("ignored]");
    expect(await agent.calendar({ op: "link_event", args: { ...event, ignore: false } })).toContain("takes up time again");
    expect(await agent.calendar({ op: "link_event", args: { calendarId: WORK } })).toBe("Error: link_event needs eventId");
  });

  it("is refused an agent who may not read the calendar's events, who sees them as busy", async () => {
    const { client } = await session();
    expect(await read(client, { owner: "@operator" })).toMatch(/Mon 2027-01-04 11:00–12:00 Busy \[event\]/);
    expect(await client.calendar({ op: "link_event", owner: "@operator", args: event })).toMatch(/refused \(403\)/);
  });

  it("marks the titles it hands over as private content of the owner's personal board", async () => {
    makePrivate(h.db, "mine", { personalOwner: "@operator" });
    expect(await read()).toMatch(/^PRIVATE BOARD "mine":/);
    expect(await read((await session()).client, { owner: "@operator" })).toMatch(/^Calendar of @operator/);
  });
});

describe("replan_from_now and run", () => {
  it("plans again from now", async () => {
    await planned("Morning", { estimateMin: 60 });
    await read();
    vi.setSystemTime(new Date(at(MONDAY, "13:00")));
    expect(await agent.calendar({ op: "replan_from_now", reason: "lost the morning" }))
      .toMatch(/^Planned again from now: 1 unfinished blocks let go, 1 added, \d+ moved, \d+ removed\.$/);
  });

  it("says why no run started", async () => {
    expect(await agent.calendar({ op: "run" })).toMatch(/^No run started: /);
  });
});

describe("whose calendar", () => {
  const bob = async () => {
    const { createUser, getUserByEmail } = await import("../../accounts/users.js");
    const user = getUserByEmail(h.db, "bob@example.test")
      ?? createUser(h.db, { email: "bob@example.test", displayName: "Bob", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    return `user:${user.id}`;
  };

  it("is the requester's unless another is named, and the arguments open none", async () => {
    const person = await bob();
    const { updateOwnerSettings } = await import("../../calendar/store.js");
    updateOwnerSettings(h.db, person, { enabled: true }, h.services().config);
    const acting = (await session({ actsFor: person })).client;
    expect(await acting.calendar({ op: "busy", args: { title: "Gym", start: "2027-01-05T07:00", end: "2027-01-05T08:00" } })).toMatch(/^Added/);
    expect(await read(acting)).toMatch(/^Calendar of user:/);
    const stranger = (await session()).client;
    for (const args of [
      { op: "read", from: MONDAY, to: MONDAY }, { op: "busy", args: { title: "x", start: "2027-01-05T07:00", end: "2027-01-05T08:00" } },
      { op: "time_off", from: MONDAY, to: MONDAY }, { op: "override", args: { day: MONDAY, kind: "off" } }, { op: "run" }, { op: "replan_from_now" },
    ]) {
      expect(await stranger.calendar({ ...args, owner: person }), args.op).toContain("refused (403): You may not use that calendar");
      expect(await stranger.calendar({ ...args, args: { ...args.args, owner: person } }), args.op).toContain("refused (403)");
      expect(await stranger.calendar(args), args.op).toContain("must name the calendar: owner");
    }
  });

  it("needs a session that proves which one it is", async () => {
    const { handleMcpRequest, buildTools } = await import("../server.js");
    const reply = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "calendar", arguments: { op: "read" } } },
      buildTools({ calendarEnabled: true }), { gatewayUrl: "http://x", fetchFn: (async () => { throw new Error("called"); }) as never });
    expect(reply!.result).toMatchObject({ isError: true, content: [{ text: expect.not.stringContaining("called") }] });
  });

  it("is not reached past the routes by an id that is a path", async () => {
    for (const id of ["..", ".", "", "  "]) expect(await agent.calendar({ op: "busy", args: { id, title: "x" } })).toBe("Error: busy needs id");
    expect(await agent.calendar({ op: "busy", args: { id: "../blocks/x", title: "x" } })).toContain("failed (404)");
  });
});

describe("a private board's Todo", () => {
  it("opens the result with the notice for a member, and is busy time to anyone else", async () => {
    makePrivate(h.db, "home");
    const id = await planned("zebrafish deed", { estimateMin: 60 }, { department: "home" });
    const text = await read();
    expect(text).toMatch(/^PRIVATE BOARD "home":.*\n\nCalendar of @operator/);
    expect(text).toMatch(/zebrafish deed \[block \w+, \S+, private\]/);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { estimateMin: 45 } })).toMatch(/^PRIVATE BOARD "home":/);

    const outsider = (await session()).client;
    const outside = await read(outsider, { owner: "@operator" });
    expect(outside).toMatch(/09:00–09:45 Busy \[block\]/);
    expect(outside).not.toMatch(/zebrafish|PRIVATE BOARD/);
    expect(outside).not.toContain(id);
    expect(await outsider.calendar({ op: "set_todo", todoId: id, args: { estimateMin: 5 } })).toContain("failed (404)");
    expect(await outsider.calendar({ op: "work_block", owner: "@operator", todoId: id, args: { start: "2027-01-05T14:00", end: "2027-01-05T15:00" } })).toContain("failed (404)");
  });

  it("writes afterwards as it could before, and what it says of busy time is shown as written", async () => {
    makePrivate(h.db, "home");
    await planned("zebrafish deed", { estimateMin: 60 }, { department: "home" });
    const open = await planned("open deed", { estimateMin: 60 });
    const write = (hour: string) => ({
      op: "work_block", owner: "@operator", todoId: open, reason: "zebrafish", args: { start: `2027-01-05T${hour}:00`, end: `2027-01-05T${hour}:30` },
    });
    expect(await agent.calendar(write("07"))).toMatch(/^Placed/);
    await read();
    expect(await agent.calendar(write("08"))).toMatch(/^Placed/);
    // Its words on the calendar are the row's own, and everyone who reads the calendar reads them.
    const busy = await agent.calendar({ op: "busy", args: { title: "zebrafish", start: "2027-01-05T10:00", end: "2027-01-05T11:00" } });
    expect(busy).toMatch(/Added Unavailable \w+: zebrafish,/);
    expect(h.db.prepare("SELECT title FROM calendar_busy_blocks WHERE owner = '@operator' ORDER BY rowid DESC").pluck().get()).toBe("zebrafish");
    expect(await read((await session()).client, { owner: "@operator" })).toContain("zebrafish");
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_private_words").pluck().get()).toBe(0);
  });
});

describe("the remote connector", () => {
  async function connector(email: string) {
    const { ensureRemoteMcpAnchor } = await import("../../gateway/remote-mcp/principal.js");
    const { buildRemoteMcpTools } = await import("../../gateway/remote-mcp/profile.js");
    const { id } = ensureRemoteMcpAnchor(email, "codex");
    return mcpClient(id, buildRemoteMcpTools(false, undefined, true));
  }

  it("acts for the account behind its email", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const guest = createUser(h.db, { email: "guest@example.test", displayName: "Guest", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    expect(await read(await connector("nobody@example.test"))).toMatch(/^Calendar of @operator/);
    const theirs = await connector("guest@example.test");
    expect(await read(theirs)).toMatch(new RegExp(`^Calendar of user:${guest.id}`));
    expect(await read(theirs, { owner: "@operator" })).toContain("refused (403)");
  });

  it("writes words at any hour after it read private content, inside the connector's window or after it", async () => {
    makePrivate(h.db, "home");
    await planned("zebrafish deed", { estimateMin: 60 }, { department: "home" });
    const remote = await connector("nobody@example.test");
    const open = await planned("open deed", { estimateMin: 60 });
    const write = (hour: string) => ({ op: "work_block", owner: "@operator", todoId: open, reason: "Roofer", args: { start: `2027-01-05T${hour}:00`, end: `2027-01-05T${hour}:30` } });
    expect(await read(remote)).toMatch(/^PRIVATE BOARD "home":/);
    vi.setSystemTime(new Date(at(MONDAY, "08:59")));
    expect(await remote.calendar(write("07"))).toMatch(/^Placed/);
    expect(await remote.calendar({ op: "override", args: { day: TUESDAY, kind: "off" } })).toBe(`${TUESDAY} is a day off.`);
    vi.setSystemTime(new Date(at(MONDAY, "09:01")));
    expect(await remote.calendar(write("08"))).toMatch(/^Placed/);
  });
});

describe("a calendar its owner has not turned on", () => {
  const turn = (enabled: boolean) => expectStatus(call("PATCH", "/api/calendar/settings", { enabled }), 200);
  const OFF = "not turned on";

  it("is said to be off by every op, and nothing is booked on it", async () => {
    const id = await createTodo({ title: "Plan" });
    const changes = () => h.db.prepare("SELECT COUNT(*) FROM calendar_changes WHERE entity != 'todo_schedule'").pluck().get();
    await turn(false);
    try {
      const before = changes();
      const refused: Array<Record<string, unknown>> = [
        { op: "work_block", todoId: id, args: { start: "2027-01-05T09:00", end: "2027-01-05T10:00" } },
        { op: "busy", args: { start: "2027-01-05T09:00", end: "2027-01-05T10:00" } },
        { op: "time_off", from: TUESDAY, to: TUESDAY },
        { op: "override", args: { day: TUESDAY, kind: "off" } },
        { op: "link_event", args: { calendarId: "primary", eventId: "none" } },
        { op: "run" },
        { op: "replan_from_now" },
      ];
      for (const args of refused) expect(await agent.calendar(args)).toMatch(/^Error: .+ \(409\): The calendar of @operator is not turned on/);
      expect(changes()).toBe(before);
      expect(await read()).toContain(OFF);
      // A Todo's own fields are kept for when it is turned on.
      expect(await agent.calendar({ op: "set_todo", todoId: id, args: { estimateMin: 30, autoSchedule: true } })).toMatch(/auto-scheduled, .*not turned on/);
    } finally {
      await turn(true);
    }
    expect(await read()).not.toContain(OFF);
    expect(await agent.calendar({ op: "set_todo", todoId: id, args: { estimateMin: 45 } })).not.toContain(OFF);
  });

  it("is turned on by a person, never by a session", async () => {
    const identity = await import("../identity.js");
    const { id } = await session({ actsFor: "@operator" });
    const asSession = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    };
    const set = (body: Record<string, unknown>) => call("PATCH", "/api/calendar/settings", { owner: "@operator", ...body }, asSession);
    const enabled = async () => (await call("GET", "/api/calendar/settings")).body.enabled;
    expect(await set({ enabled: false })).toMatchObject({ status: 403, body: { code: "calendar_owner_forbidden" } });
    expect(await enabled()).toBe(true);
    expect((await set({ timeZone: "Europe/London" })).status).toBe(200);
    await turn(false);
    try {
      expect((await set({ enabled: true })).status).toBe(409);
      expect(await enabled()).toBe(false);
    } finally {
      await turn(true);
    }
  });
});
