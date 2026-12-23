import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { context } from "../../gateway/__tests__/todo-route-harness.js";
import {
  at, busyBy, call, expectStatus, hold, leaks, MONDAY, REASON, resetCast, send, startCast, TITLE, WORD, type Cast,
} from "./private-words-harness.js";
import { planned, settle, stopCalendar } from "./placement-harness.js";

/**
 * Plan call C56.4: board hooks, their stored runs, Google, scheduler runs, quick fixes and notices read the row, which holds
 * none of the private words kept apart, so each tells busy time whoever asks. No write makes private words now, so the words are
 * written by the real routes and then held (`hold`), and what is read or fired afterwards is what the tests look at.
 */

const spawnMock = vi.fn();
vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: (...args: unknown[]) => spawnMock(...args) }));

let cast: Cast;
let stop: (() => void) | undefined;
let hookConfig: unknown[] = [];
const sent: string[] = [];

beforeAll(async () => {
  cast = await startCast();
  const own = context.getConfig;
  (context as { getConfig: () => unknown }).getConfig = () => ({ ...own(), hooks: hookConfig });
  (context as unknown as { connectors: Map<string, unknown> }).connectors.set("chat", { capabilities: {}, sendMessage: async (_target: unknown, text: string) => { sent.push(text); } });
}, 60_000);
afterAll(async () => {
  stop?.();
  await stopCalendar();
});

const flush = () => new Promise<void>((resolve) => setTimeout(() => setImmediate(resolve), 30));

beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  resetCast(cast);
  sent.length = 0;
  spawnMock.mockReset();
  spawnMock.mockImplementation(async (_ctx: unknown, input: { provenance: { source: string; sourceRef: string }; employee?: string }) => {
    const session = cast.registry.createSession({
      engine: "claude", source: input.provenance.source, sourceRef: input.provenance.sourceRef, sessionKey: input.provenance.sourceRef, employee: input.employee,
    } as never);
    return { ok: true, dispatched: true, session };
  });
  const hooks = await import("../hooks/dispatcher.js");
  const google = { onExternalChanges: () => () => undefined };
  hookConfig = [
    { name: "to-agent", event: ["calendar.busy_changed", "calendar.time_off_changed"], action: { spawn: { employee: "route-worker", prompt: "{{event}} on {{owner}}" } } },
    { name: "out", event: ["calendar.busy_changed", "calendar.time_off_changed"], action: { notify: { connector: "chat", channel: "c", text: "{{event}}: {{changes}}" } } },
  ];
  stop?.();
  stop = hooks.installCalendarHooks(context, google as never);
});
afterEach(() => stop?.());

describe("board hooks", () => {
  it("are told busy time and time off with no title and no reason, and so are their stored runs", async () => {
    const busy = (await busyBy(cast.marked)).id;
    const off = (await expectStatus(call("POST", "/api/calendar/time-off", { owner: "@operator", from: "2027-01-06", to: "2027-01-07", reason: REASON, note: REASON }, cast.marked), 201)).busy.id as string;
    await flush();
    hold(cast);
    spawnMock.mockClear();
    sent.length = 0;
    cast.db.prepare("DELETE FROM calendar_hook_runs").run();
    // The changes made once the words are kept apart are the ones the hooks are told of.
    await expectStatus(call("PATCH", `/api/calendar/busy/${busy}`, { start: at(MONDAY, "12:00"), end: at(MONDAY, "13:00") }, cast.outsider), 200);
    await expectStatus(call("PATCH", `/api/calendar/busy/${off}`, { to: undefined, note: undefined, start: "2027-01-06", end: "2027-01-08" }, cast.outsider), 200);
    await flush();
    // Both hooks fired, so a clean payload is not for want of one.
    expect(spawnMock.mock.calls.length).toBeGreaterThan(0);
    expect(sent.length).toBeGreaterThan(0);
    expect(leaks(spawnMock.mock.calls.map((callArgs) => (callArgs[1] as { prompt: string }).prompt))).toBe(false);
    expect(leaks(sent)).toBe(false);
    expect(leaks(cast.db.prepare("SELECT * FROM calendar_hook_runs").all())).toBe(false);
    expect(cast.db.prepare("SELECT COUNT(*) FROM calendar_hook_runs").pluck().get()).toBeGreaterThan(0);
  });

  it("do read an ordinary title on the operator's calendar, which is what the test above would show if they read the words", async () => {
    await expectStatus(call("POST", "/api/calendar/busy", { owner: "@operator", start: at(MONDAY, "10:00"), end: at(MONDAY, "11:00"), title: `${WORD} plain` }, cast.outsider), 201);
    await flush();
    expect(leaks(spawnMock.mock.calls.map((callArgs) => (callArgs[1] as { prompt: string }).prompt))).toBe(true);
  });
});

describe("Google", () => {
  it("is pushed none of them: its wanted events are work, fixed times and deadlines", async () => {
    await busyBy(cast.marked);
    await expectStatus(call("POST", "/api/calendar/time-off", { owner: "@operator", from: "2027-01-06", to: "2027-01-07", reason: REASON }, cast.marked), 201);
    hold(cast);
    await planned("Write the report", { estimateMin: 60 }, { dueAt: at("2027-01-08", "17:00") });
    await settle();
    const { wantedEvents } = await import("../google/wanted.js");
    const wanted = wantedEvents({ db: cast.db, owner: "@operator", hideTitles: false, now: Date.parse(at(MONDAY, "08:00")) });
    expect(wanted.size).toBeGreaterThan(0);
    expect(leaks([...wanted.values()])).toBe(false);
    expect(leaks(cast.db.prepare("SELECT * FROM calendar_google_events").all())).toBe(false);
  });
});

describe("the scheduler's run", () => {
  it("is given them as busy time, in its input and so in its transcript", async () => {
    await busyBy(cast.marked);
    await expectStatus(call("POST", "/api/calendar/time-off", { owner: "@operator", from: "2027-01-06", to: "2027-01-07", reason: REASON }, cast.marked), 201);
    await expectStatus(call("PUT", "/api/calendar/overrides/2027-01-08", { owner: "@operator", kind: "off", reason: REASON }, cast.marked), 200);
    hold(cast);
    const { runContext } = await import("../runs/context.js");
    const run = cast.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
    const input = runContext({ db: cast.db, owner: "@operator", runId: "run_words", sessionId: run.id, config: context.getConfig(), now: Date.parse(at(MONDAY, "08:00")) });
    expect(input.busy.length).toBeGreaterThan(0);
    expect(input.busy[0]).toMatchObject({ title: "Busy" });
    expect(input.overrides).toHaveLength(1);
    expect(leaks(input)).toBe(false);
    expect(leaks(cast.registry.getMessages(run.id))).toBe(false);
  });
});

describe("quick fixes", () => {
  it("offer to free busy time as Busy", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    // Eight hours due by the end of the working day, with the working day taken by busy time.
    const todo = await planned("Write the report", { estimateMin: 480, noChunks: true, deadlineKind: "hard" }, { dueAt: at(MONDAY, "17:00") });
    await busyBy(cast.marked, { start: at(MONDAY, "09:00"), end: at(MONDAY, "17:00") });
    hold(cast);
    await settle();
    for (const who of [undefined, cast.outsider, cast.unmarked]) {
      const reply = (await call("GET", `/api/work-items/${todo}/deadline-fixes`, undefined, who)).body;
      expect(leaks(reply)).toBe(false);
    }
    const { quickFixes, fixText } = await import("../fixes.js");
    const { listBusy } = await import("../placement-store.js");
    const { buildSnapshot } = await import("../snapshot.js");
    const { snapshot } = buildSnapshot(cast.db, "@operator", context.getConfig());
    const fixes = quickFixes({ snapshot, now: at(MONDAY, "08:00"), todoId: todo, busyTitles: listBusy(cast.db, "@operator") });
    expect(fixes.map((fix) => fixText(fix, "UTC")).join()).toContain("free “Busy”");
    expect(leaks(fixes.map((fix) => fixText(fix, "UTC")))).toBe(false);
  });
});

describe("the whole database", () => {
  it("holds the words nowhere but the table kept for them", async () => {
    await busyBy(cast.marked);
    await send("POST", "/api/calendar/replan-from-now", { owner: "@operator", reason: REASON }, cast.marked);
    await expectStatus(call("PUT", "/api/calendar/overrides/2027-01-08", { owner: "@operator", kind: "off", reason: REASON }, cast.marked), 200);
    hold(cast);
    const tables = cast.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'calendar_private_words'").pluck().all() as string[];
    const holding = tables.filter((name) => {
      try {
        return JSON.stringify(cast.db.prepare(`SELECT * FROM "${name}"`).all()).includes(WORD);
      } catch {
        return false;
      }
    });
    // The sessions' own messages are the only other place: the marked session's own notice of what it was told, if any.
    expect(holding).toEqual([]);
    expect(TITLE).toContain(WORD);
  });
});
