import fs from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { context } from "../../gateway/__tests__/todo-route-harness.js";
import {
  at, busyBy, call, changesAs, expectStatus, heldBusy, hold, leaks, MONDAY, readAs, REASON, resetCast, startCast, TITLE, type Cast,
} from "./private-words-harness.js";
import { mcpClient } from "./mcp-client.js";
import { stopCalendar } from "./placement-harness.js";

/**
 * The note on blocked time and a Fixed event's title (plan calls C68 and C69), when they are kept as private words, are
 * told to each reader of the calendar only if it may read every board they came from, and everyone else is told "Busy" and
 * nothing that says there is more. One test per reader. No write makes private words now, so they are written by the route
 * and then kept apart (`heldBusy`, `hold`).
 */

const spawnMock = vi.fn();
vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: (...args: unknown[]) => spawnMock(...args) }));

let cast: Cast;
let stop: (() => void) | undefined;
let hookConfig: unknown[] = [];

beforeAll(async () => {
  cast = await startCast();
  const own = context.getConfig;
  (context as { getConfig: () => unknown }).getConfig = () => ({ ...own(), hooks: hookConfig });
}, 60_000);
afterAll(async () => {
  stop?.();
  await stopCalendar();
});
afterEach(() => stop?.());

const flush = () => new Promise<void>((resolve) => setTimeout(() => setImmediate(resolve), 30));

beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  resetCast(cast);
  spawnMock.mockReset();
  spawnMock.mockImplementation(async (_ctx: unknown, input: { provenance: { source: string; sourceRef: string }; employee?: string }) => {
    const session = cast.registry.createSession({
      engine: "claude", source: input.provenance.source, sourceRef: input.provenance.sourceRef, sessionKey: input.provenance.sourceRef, employee: input.employee,
    } as never);
    return { ok: true, dispatched: true, session };
  });
  const hooks = await import("../hooks/dispatcher.js");
  hookConfig = [{ name: "to-agent", event: ["calendar.busy_changed", "calendar.time_off_changed"], action: { spawn: { employee: "route-worker", prompt: "{{event}} {{changes}}" } } }];
  stop?.();
  stop = hooks.installCalendarHooks(context, { onExternalChanges: () => () => undefined } as never);
});

const TUESDAY = "2027-01-05";
const times = { start: at(TUESDAY, "10:00"), end: at(TUESDAY, "11:00") };
const event = (fields: Record<string, unknown> = {}) => heldBusy(cast, { kind: "event", ...times, ...fields });
const block = (fields: Record<string, unknown> = {}) => heldBusy(cast, { kind: "block", title: null, ...times, ...fields });
/** What the hooks are told once the words are kept apart: the changes made from now, so none of an earlier write's own. */
const quiet = async (): Promise<void> => {
  await flush();
  spawnMock.mockClear();
  cast.db.prepare("DELETE FROM calendar_hook_runs").run();
};
const moveBy = (id: string, who: Record<string, string>) =>
  expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { start: at(TUESDAY, "16:00"), end: at(TUESDAY, "17:00") }, who), 200);
const rowOf = (id: string) => cast.db.prepare("SELECT title, reason FROM calendar_busy_blocks WHERE id = ?").get(id);
const live = () => cast.db.prepare("SELECT entity, field FROM calendar_private_words WHERE side = 'live' ORDER BY field").all();
const row = async (id: string, who?: Record<string, string>) => (await readAs(who)).busy.find((busy: { id: string }) => busy.id === id);

describe("a Fixed event whose title is private", () => {
  it("is held apart, and is Busy, with its kind and no note, to a reader who may not read it", async () => {
    const { id } = await event();
    expect(rowOf(id)).toEqual({ title: null, reason: null });
    expect(live()).toEqual([{ entity: "busy", field: "note" }, { entity: "busy", field: "title" }]);
    expect(await row(id, cast.outsider)).toMatchObject({ kind: "event", title: null, note: null });
    expect(await row(id)).toMatchObject({ kind: "event", title: TITLE, note: REASON });
    expect(await row(id, cast.unmarked)).toMatchObject({ title: TITLE, note: REASON });
    expect(leaks(await readAs(cast.outsider))).toBe(false);
  });

  it("takes a change of time from someone who sees Busy, and tells them nothing of a title", async () => {
    const { id } = await event();
    const moved = await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { start: at(TUESDAY, "12:00"), end: at(TUESDAY, "13:00") }, cast.outsider), 200);
    expect(leaks(moved)).toBe(false);
    expect(moved.busy).toMatchObject({ kind: "event", title: null, start: at(TUESDAY, "12:00") });
    // The editor sends back what it was shown, and an empty title is not a request to take the title away.
    for (const title of [null, "", "   "]) {
      const again = await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { title, start: at(TUESDAY, "12:30"), end: at(TUESDAY, "13:30") }, cast.outsider), 200);
      expect(leaks(again)).toBe(false);
    }
    expect(live()).toEqual([{ entity: "busy", field: "note" }, { entity: "busy", field: "title" }]);
    expect(await row(id)).toMatchObject({ title: TITLE, note: REASON, start: at(TUESDAY, "12:30") });
  });

  it("is still refused a title it does not have, from someone who may not read one", async () => {
    const { id } = await busyBy(cast.outsider, { kind: "event", ...times, title: "Standup", note: undefined });
    const gone = await call("PATCH", `/api/calendar/busy/${id}`, { title: null }, cast.outsider);
    expect([gone.status, JSON.stringify(gone.body)]).toEqual([400, expect.stringContaining("needs a title")]);
  });

  it("is told to a hook as a Fixed event with no title and no note", async () => {
    const { id } = await event();
    await quiet();
    await moveBy(id, cast.outsider);
    await flush();
    expect(spawnMock.mock.calls.length).toBeGreaterThan(0);
    const told = spawnMock.mock.calls.map((callArgs) => (callArgs[1] as { prompt: string }).prompt);
    expect(leaks(told)).toBe(false);
    expect(told.join()).toContain("event");
    expect(leaks(cast.db.prepare("SELECT * FROM calendar_hook_runs").all())).toBe(false);
  });

  it("is given to the scheduler's run as busy time, a Fixed event, with no title and no note", async () => {
    await event();
    const { runContext } = await import("../runs/context.js");
    const run = cast.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
    const input = runContext({ db: cast.db, owner: "@operator", runId: "run_event", sessionId: run.id, config: context.getConfig(), now: Date.parse(at(MONDAY, "08:00")) });
    expect(input.busy[0]).toEqual({ title: "Busy", kind: "event", start: times.start, end: times.end, allDay: false });
    expect(leaks(input)).toBe(false);
    expect(leaks(cast.registry.getMessages(run.id))).toBe(false);
  });

  it("is Busy in the tool's read to an employee off the board, and its words to one on it", async () => {
    const { id } = await event();
    const outside = await (await mcpClient(cast.outsiderId)).calendar({ op: "read", owner: "@operator", from: MONDAY, to: "2027-01-10" });
    expect(leaks(outside)).toBe(false);
    expect(outside).toContain(`Busy [busy ${id}, fixed event]`);
    const inside = await (await mcpClient(cast.unmarkedId)).calendar({ op: "read", owner: "@operator", from: MONDAY, to: "2027-01-10" });
    expect(inside).toContain(`${TITLE} [busy ${id}, fixed event] (${REASON})`);
  });

  it("is in Recent changes as the words to a reader of the board, and as nothing to the others", async () => {
    const { id } = await event();
    const listed = (await changesAs(cast.unmarked)).find((change) => change.entityId === id)!;
    expect(listed.after).toMatchObject({ kind: "event", title: TITLE, note: REASON });
    const hidden = (await changesAs(cast.outsider)).find((change) => change.entityId === id)!;
    expect(hidden.after).toMatchObject({ kind: "event", title: null, note: null });
    expect(leaks(await changesAs(cast.outsider))).toBe(false);
  });

  it("goes with a delete and comes back with its undo, for someone who never saw it", async () => {
    const { id } = await event();
    await expectStatus(call("DELETE", `/api/calendar/busy/${id}`, {}, cast.outsider), 200);
    expect(live()).toEqual([]);
    expect(leaks(await readAs())).toBe(false);
    const deleted = (await changesAs()).find((change) => change.entityId === id && change.after === null)!;
    const undone = await expectStatus(call("POST", `/api/calendar/changes/${deleted.id}/undo`, {}, cast.outsider), 200);
    expect(leaks(undone)).toBe(false);
    expect(live()).toEqual([{ entity: "busy", field: "note" }, { entity: "busy", field: "title" }]);
    expect(await row(id)).toMatchObject({ kind: "event", title: TITLE, note: REASON });
    expect(leaks(await readAs(cast.outsider))).toBe(false);
  });
});

describe("the note on a Block time", () => {
  it("is held apart, read as nothing by a reader who may not read it, and cleared by one who may", async () => {
    const { id } = await block();
    expect(rowOf(id)).toEqual({ title: null, reason: null });
    expect(live()).toEqual([{ entity: "busy", field: "note" }]);
    expect(await row(id, cast.outsider)).toMatchObject({ kind: "block", note: null });
    expect(await row(id, cast.unmarked)).toMatchObject({ kind: "block", note: REASON });
    // One who may not read it cannot clear it, and a time they move keeps it.
    await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { note: null, start: at(TUESDAY, "14:00"), end: at(TUESDAY, "15:00") }, cast.outsider), 200);
    expect(live()).toEqual([{ entity: "busy", field: "note" }]);
    await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { note: null }, cast.unmarked), 200);
    expect(live()).toEqual([]);
  });

  it("is told to a hook as a change to the day, with no note", async () => {
    const { id } = await block();
    await quiet();
    await moveBy(id, cast.outsider);
    await flush();
    const told = spawnMock.mock.calls.map((callArgs) => (callArgs[1] as { prompt: string }).prompt);
    expect(told.join()).toContain("calendar.time_off_changed");
    expect(leaks(told)).toBe(false);
  });
});

describe("the note on Days off", () => {
  it("is held apart, and a notice of the day names none of it", async () => {
    await expectStatus(call("POST", "/api/calendar/time-off", { owner: "@operator", from: "2027-01-06", to: "2027-01-07", note: REASON, reason: REASON }, cast.marked), 201);
    hold(cast);
    expect(live()).toEqual([{ entity: "busy", field: "note" }]);
    const { configFile } = await import("../runs/config.js");
    fs.mkdirSync(configFile("@operator").replace(/[^/]+$/, ""), { recursive: true });
    fs.writeFileSync(configFile("@operator"), "---\nnotify:\n  blockStart: true\n  dailyPlan: true\n---\n");
    const { CalendarNotices } = await import("../notices.js");
    const now = Date.parse(at(MONDAY, "08:00"));
    const emitted: unknown[] = [];
    const notices = new CalendarNotices({ config: () => context.getConfig() as never, emit: (e: unknown) => void emitted.push(e), now: () => now, setTimer: () => 0, clearTimer: () => undefined });
    expect(leaks(notices.upcoming("@operator"))).toBe(false);
    for (const who of [undefined, cast.outsider]) expect(leaks((await readAs(who)).busy.filter((busy: { allDay: boolean }) => busy.allDay).map((busy: { title: string | null }) => busy.title))).toBe(false);
    expect((await row((cast.db.prepare("SELECT id FROM calendar_busy_blocks").pluck().get() as string), cast.outsider))).toMatchObject({ note: null });
  });
});
