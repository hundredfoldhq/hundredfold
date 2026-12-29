import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { call, context, home, startRouteHarness, stopRouteHarness, unavailableEngines, type Registry, type WorkItems } from "./todo-route-harness.js";

fs.writeFileSync(
  path.join(home, "org", "planner.yaml"),
  ["name: planner", "displayName: Planner", "department: platform", "rank: employee", "engine: codex", "model: gpt-5.6-sol", "persona: Plans work", ""].join("\n"),
);

/**
 * Firing a scheduled dispatch: the ticker's claim-by-delete, what is re-checked when the time comes (status, and the arming
 * session's standing), the events it leaves, and a gateway that was down at the time.
 */

let registry: Registry;
let workItems: WorkItems;
let schedule: typeof import("../../work-items/dispatch-schedule.js");
let fire: typeof import("../dispatch-schedule-fire.js");
let ticker: typeof import("../dispatch-schedule-ticker.js");
let routes: typeof import("../dispatch-schedule-routes.js");
let db: import("better-sqlite3").Database;

const HOUR = 3_600_000;
const NOW = new Date();
const past = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

/** A start date with a time, `ms` from now. */
const timed = (ms: number) => {
  const at = new Date(Date.now() + ms).toISOString();
  return { startAt: at, dateOnly: false, at, named: at };
};

/** A backlog Todo armed for `at` (a time that may already be gone, which the routes would not take but a restart leaves). */
function armed(opts: { at?: string; by?: string; userId?: string | null; createdBy?: string; assignee?: string } = {}) {
  const item = workItems.createWorkItem({
    title: "armed",
    source: opts.createdBy ? "session" : "human",
    startAt: opts.at ?? past(60_000),
    ...(opts.createdBy ? { sourceRef: `session:${opts.createdBy}:idempotency:${Math.random()}`, createdBy: `session:${opts.createdBy}`, department: "platform" } : {}),
    ...(opts.assignee ? { assignee: opts.assignee } : {}),
  });
  schedule.armDispatchSchedule(db, item.id, opts.by ?? "operator", opts.userId ?? null);
  return item;
}

const events = (id: string) => workItems.listWorkItemEvents(id);
const eventOf = (id: string, kind: string) => events(id).find((event) => event.kind === kind);
const noStart = () => vi.fn((_item: { id: string }, ..._rest: unknown[]) => ({ ok: true, status: 201, body: { workItemId: "x", sessionId: "stub", status: "running", reused: false } }) as never);

function employeeSession(employee: string) {
  return registry.createSession({ engine: "codex", source: "web", sourceRef: `${employee}:${Math.random()}`, connector: "web", employee, prompt: "armed it" });
}

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
  schedule = await import("../../work-items/dispatch-schedule.js");
  fire = await import("../dispatch-schedule-fire.js");
  ticker = await import("../dispatch-schedule-ticker.js");
  routes = await import("../dispatch-schedule-routes.js");
  db = (await import("../../shared/db.js")).initDb();
});

afterAll(async () => {
  await stopRouteHarness();
});

describe("a dispatch that has come due", () => {
  it("starts the Dispatcher once, with the scheduled time in its prompt and the arm gone", () => {
    const item = armed({ at: past(30_000), userId: "usr_armer" });

    const tally = fire.fireDueDispatchSchedules(context, { now: NOW });

    expect(tally.fired).toBeGreaterThanOrEqual(1);
    const linked = registry.listSessionsByWorkItem(item.id);
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ employee: "todo-dispatcher", userId: "usr_armer" });
    expect(registry.getMessages(linked[0].id).find((message) => message.role === "user")?.content).toContain(`This start was scheduled for ${item.startAt}.`);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
    const fired = eventOf(item.id, "dispatch_schedule_fired");
    expect(fired?.detail).toMatchObject({ at: item.startAt, by: "operator", sessionId: linked[0].id });
    expect(fired?.detail?.lateMs).toBeGreaterThanOrEqual(29_000);
    expect(events(item.id).find((event) => event.kind === "session_linked")?.actor).toBe("operator");
    // A second pass has nothing left to fire.
    expect(fire.fireDueDispatchSchedules(context, { now: NOW }).fired).toBe(0);
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(1);
  });

  it("does nothing before its time", () => {
    const item = armed({ at: new Date(NOW.getTime() + HOUR).toISOString() });
    const start = noStart();
    fire.fireDueDispatchSchedules(context, { now: NOW, start });
    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(0);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeDefined();
  });

  it("fires one that came due while the gateway was down on the first pass, however late, saying how late", () => {
    const item = armed({ at: past(2 * 24 * HOUR) });
    const tally = fire.fireDueDispatchSchedules(context, { now: NOW });
    expect(tally.fired).toBeGreaterThanOrEqual(1);
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(1);
    const lateMs = eventOf(item.id, "dispatch_schedule_fired")?.detail?.lateMs as number;
    expect(lateMs).toBeGreaterThanOrEqual(2 * 24 * HOUR - 1000);
    expect(lateMs).toBeLessThan(2 * 24 * HOUR + 60_000);
  });

  it("is claimed by exactly one of two passes that listed it together", () => {
    const item = armed();
    const listing = schedule.listDueDispatchSchedules(db, NOW).filter((row) => row.workItemId === item.id);
    expect(listing).toHaveLength(1);
    const start = noStart();

    const one = fire.fireDispatchSchedules(listing, context, { now: NOW, start });
    const other = fire.fireDispatchSchedules(listing, context, { now: NOW, start });

    expect(start).toHaveBeenCalledTimes(1);
    expect(one.fired + other.fired).toBe(1);
    expect(one.lost + other.lost).toBe(1);
    expect(events(item.id).filter((event) => event.kind === "dispatch_schedule_fired")).toHaveLength(1);
  });

  it("is not fired when the date was moved ahead after the pass listed it", () => {
    const item = armed();
    const listing = schedule.listDueDispatchSchedules(db, NOW).filter((row) => row.workItemId === item.id);
    workItems.updateWorkItemConditional(item.id, { startAt: new Date(NOW.getTime() + 5 * HOUR).toISOString() }, { expectedVersion: workItems.getWorkItem(item.id)!.version, actor: "operator" });
    const start = noStart();

    const tally = fire.fireDispatchSchedules(listing, context, { now: NOW, start });

    expect(start).not.toHaveBeenCalled();
    expect(tally.lost).toBe(1);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeDefined();
  });

  it("drops an arm whose start date is gone rather than firing it", () => {
    const item = armed();
    db.prepare("DELETE FROM work_item_start_dates WHERE work_item_id = ?").run(item.id);
    const start = noStart();
    fire.fireDueDispatchSchedules(context, { now: NOW, start });
    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(0);
    expect(db.prepare("SELECT COUNT(*) FROM work_item_dispatch_schedules WHERE work_item_id = ?").pluck().get(item.id)).toBe(0);
  });
});

describe("what is checked when the time comes", () => {
  it("skips a Todo that is no longer backlog, saying what it is, and does not retry", async () => {
    const item = armed();
    expect((await call("POST", `/api/work-items/${item.id}/status`, { status: "executing" })).status).toBe(200);
    const start = noStart();

    fire.fireDueDispatchSchedules(context, { now: NOW, start });

    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(0);
    const skipped = eventOf(item.id, "dispatch_schedule_skipped");
    expect(skipped?.detail).toMatchObject({ status: "executing" });
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
  });

  it("records a refused start as failed, with the error, and never retries it", () => {
    const item = armed();
    unavailableEngines.add("codex");
    try {
      fire.fireDueDispatchSchedules(context, { now: NOW });
    } finally {
      unavailableEngines.delete("codex");
    }
    const failed = eventOf(item.id, "dispatch_schedule_failed");
    expect(failed?.detail?.error).toEqual(expect.any(String));
    expect(failed?.detail).toMatchObject({ by: "operator" });
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(0);
    expect(fire.fireDueDispatchSchedules(context, { now: NOW }).fired).toBe(0);
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(0);
  });

  it("records a start that throws as failed and goes on to the next dispatch", () => {
    const first = armed({ at: past(2 * HOUR) });
    const second = armed({ at: past(HOUR) });
    const start = vi.fn((item: { id: string }) => {
      if (item.id === first.id) throw new Error("engine exploded");
      return { ok: true, status: 201, body: { workItemId: item.id, sessionId: "stub", status: "running", reused: false } } as never;
    });
    fire.fireDueDispatchSchedules(context, { now: NOW, start: start as never });
    expect(eventOf(first.id, "dispatch_schedule_failed")?.detail?.error).toBe("engine exploded");
    expect(eventOf(second.id, "dispatch_schedule_fired")).toBeDefined();
  });
});

describe("a dispatch armed by a session is judged again when it fires", () => {
  it("starts it when the session still has standing, as that session's start", () => {
    const creator = employeeSession("planner");
    const item = armed({ by: `session:${creator.id}`, createdBy: creator.id });
    const tally = fire.fireDueDispatchSchedules(context, { now: NOW });
    expect(tally.fired).toBeGreaterThanOrEqual(1);
    const [dispatcher] = registry.listSessionsByWorkItem(item.id);
    expect(dispatcher.transportMeta).toMatchObject({ dispatchPressedBy: creator.id });
    expect(events(item.id).find((event) => event.kind === "session_linked")?.actor).toBe(`session:${creator.id}`);
  });

  it("skips it when the session has lost its standing since (the Todo was handed to somebody else)", () => {
    const creator = employeeSession("planner");
    const item = armed({ by: `session:${creator.id}`, createdBy: creator.id });
    workItems.updateWorkItem(item.id, { assignee: "route-worker" });
    const start = noStart();

    fire.fireDueDispatchSchedules(context, { now: NOW, start });

    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(0);
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(0);
    expect(eventOf(item.id, "dispatch_schedule_skipped")?.detail?.reason).toMatch(/no longer has standing/);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
  });

  it("skips it when the session no longer exists", () => {
    const creator = employeeSession("planner");
    const item = armed({ by: `session:${creator.id}`, createdBy: creator.id });
    registry.deleteSession(creator.id);
    const start = noStart();
    fire.fireDueDispatchSchedules(context, { now: NOW, start });
    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(0);
    expect(eventOf(item.id, "dispatch_schedule_skipped")?.detail?.reason).toMatch(/no longer exists/);
  });

  it("skips it when the session has been detached from the Todo", async () => {
    const creator = employeeSession("planner");
    const item = armed({ by: `session:${creator.id}`, createdBy: creator.id });
    workItems.linkSession(item.id, creator.id, "operator", "execute");
    expect((await call("POST", `/api/work-items/${item.id}/sessions/${creator.id}/detach`, {})).status).toBe(200);
    const start = noStart();
    fire.fireDueDispatchSchedules(context, { now: NOW, start });
    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(0);
    expect(eventOf(item.id, "dispatch_schedule_skipped")?.detail?.reason).toMatch(/detached/);
  });

  it("skips an arm whose owner is not an identity that can start a Todo", () => {
    const item = armed({ by: "somebody-else" });
    const start = noStart();
    fire.fireDueDispatchSchedules(context, { now: NOW, start });
    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(0);
    expect(eventOf(item.id, "dispatch_schedule_skipped")?.detail?.reason).toMatch(/not an identity/);
  });
});

describe("the ticker", () => {
  it("fires a dispatch at its time rather than at the next pass, and at boot for one already due", async () => {
    const overdue = armed({ at: past(HOUR) });
    const soon = armed({ at: new Date(Date.now() + 1500).toISOString() });
    const stop = ticker.startDispatchScheduleTicker(context, { tickMs: 60_000, bootDelayMs: 20 });
    try {
      await vi.waitFor(() => expect(registry.listSessionsByWorkItem(overdue.id)).toHaveLength(1), { timeout: 4000 });
      // The boot pass saw `soon` still ahead; the ticker slept until its date, not for the 60 s tick.
      await vi.waitFor(() => expect(registry.listSessionsByWorkItem(soon.id)).toHaveLength(1), { timeout: 6000 });
    } finally {
      stop();
    }
    expect(eventOf(soon.id, "dispatch_schedule_fired")?.detail?.lateMs).toBeLessThan(2500);
  });

  it("looks at once when a dispatch is armed, and stops looking when stopped", async () => {
    const stop = ticker.startDispatchScheduleTicker(context, { tickMs: 60_000, bootDelayMs: 60_000 });
    const item = workItems.createWorkItem({ title: "armed while running", source: "human" });
    routes.scheduleDispatch(item, timed(1200), "operator", undefined);
    try {
      await vi.waitFor(() => expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(1), { timeout: 5000 });
    } finally {
      stop();
    }
    const after = workItems.createWorkItem({ title: "armed after stop", source: "human" });
    routes.scheduleDispatch(after, timed(300), "operator", undefined);
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(registry.listSessionsByWorkItem(after.id)).toHaveLength(0);
  });
});

/**
 * A config reload re-runs the company toolset's check, and until it answers no session may start. A dispatch that comes due
 * in that window is held (left armed), not claimed and refused: it fires once, when the check passes, and a check that fails
 * is the lasting refusal that is recorded.
 */
describe("while the company toolset's check is still running", () => {
  const GATEWAY_MCP = { gateway: { enabled: true } } as never;
  let attachment: typeof import("../../mcp/attachment.js");

  /** A check the test answers: `answer(status)` settles the probe it started. */
  function heldChecks() {
    const pending: Array<(status: number) => void> = [];
    const fetchFn = (() => new Promise<Response>((resolve) => { pending.push((status) => resolve({ status } as Response)); })) as unknown as typeof fetch;
    return { fetchFn, answer: (status: number, index = pending.length - 1) => pending[index](status), started: () => pending.length };
  }

  const reload = (fetchFn: typeof fetch, extra: Record<string, unknown> = {}) =>
    attachment.armHundredfoldAttachGate(GATEWAY_MCP, { gatewayUrl: "http://127.0.0.1:7811", fetchFn, ...extra });

  beforeAll(async () => {
    attachment = await import("../../mcp/attachment.js");
  });

  afterEach(() => {
    attachment.setHundredfoldAttachGate({ ok: true });
  });

  it("holds a due dispatch without claiming it, and fires it once when the check passes", async () => {
    const item = armed();
    const checks = heldChecks();
    const answered = reload(checks.fetchFn);
    expect(attachment.hundredfoldAttachVerdictPending()).toBe(true);
    const start = noStart();

    const during = fire.fireDueDispatchSchedules(context, { now: NOW, start });

    expect(during.deferred).toBeGreaterThanOrEqual(1);
    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(0);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeDefined();
    expect(events(item.id).filter((event) => event.kind.startsWith("dispatch_schedule_"))).toHaveLength(0);

    checks.answer(200);
    await answered;
    const after = fire.fireDueDispatchSchedules(context, { now: NOW, start });
    expect(after.deferred).toBe(0);
    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(1);
    expect(eventOf(item.id, "dispatch_schedule_fired")).toBeDefined();
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
    // Nothing is left to fire a second time.
    fire.fireDueDispatchSchedules(context, { now: NOW, start });
    expect(start.mock.calls.filter(([started]) => started.id === item.id)).toHaveLength(1);
  });

  it("is fired by the ticker on its own once the check passes, exactly once", async () => {
    const item = armed();
    const checks = heldChecks();
    const answered = reload(checks.fetchFn);
    const stop = ticker.startDispatchScheduleTicker(context, { tickMs: 60_000, bootDelayMs: 20 });
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(0);
      expect(schedule.scheduledDispatchOf(db, item.id)).toBeDefined();

      checks.answer(200);
      await answered;
      await vi.waitFor(() => expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(1), { timeout: 4000 });
      await new Promise((resolve) => setTimeout(resolve, 400));
    } finally {
      stop();
    }
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(1);
    expect(events(item.id).filter((event) => event.kind === "dispatch_schedule_fired")).toHaveLength(1);
    expect(events(item.id).filter((event) => event.kind === "dispatch_schedule_failed")).toHaveLength(0);
  });

  it("is not fired twice by two reloads in a row, and waits for the later one's answer", async () => {
    const item = armed();
    const first = heldChecks();
    const second = heldChecks();
    const firstDone = reload(first.fetchFn);
    const secondDone = reload(second.fetchFn);
    const stop = ticker.startDispatchScheduleTicker(context, { tickMs: 60_000, bootDelayMs: 20 });
    try {
      // The superseded check answering is not the verdict.
      first.answer(200);
      await firstDone;
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(0);
      expect(attachment.hundredfoldAttachVerdictPending()).toBe(true);

      second.answer(200);
      await secondDone;
      await vi.waitFor(() => expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(1), { timeout: 4000 });
      await new Promise((resolve) => setTimeout(resolve, 400));
    } finally {
      stop();
    }
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(1);
    expect(events(item.id).filter((event) => event.kind === "dispatch_schedule_fired")).toHaveLength(1);
  });

  it("records why it was not started when the check fails, once, and does not retry it", async () => {
    const item = armed();
    const down = (() => Promise.resolve({ status: 503 } as Response)) as unknown as typeof fetch;
    const stop = ticker.startDispatchScheduleTicker(context, { tickMs: 60_000, bootDelayMs: 20 });
    try {
      await reload(down, { retryDelayMs: () => 10 });
      // A failing check is still being retried, so the dispatch is held until it has failed for good.
      expect(attachment.hundredfoldAttachVerdictPending()).toBe(true);
      await vi.waitFor(() => expect(eventOf(item.id, "dispatch_schedule_failed")).toBeDefined(), { timeout: 4000 });
      await new Promise((resolve) => setTimeout(resolve, 300));
    } finally {
      stop();
    }
    const failed = events(item.id).filter((event) => event.kind === "dispatch_schedule_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0].detail?.error).toMatch(/smoke test failed/);
    expect(failed[0].detail?.error).toMatch(/503/);
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(0);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
    expect(workItems.getWorkItem(item.id)?.status).toBe("backlog");
  });

  it("holds a dispatch that comes due before the gateway's boot arm has run, then fires it once when the arm passes", async () => {
    const item = armed();
    // The state at boot: the ticker is up, the gate has never been armed.
    attachment.setHundredfoldAttachGate(null);
    attachment.holdForBootAttachArm();
    const stop = ticker.startDispatchScheduleTicker(context, { tickMs: 60_000, bootDelayMs: 20 });
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(0);
      expect(schedule.scheduledDispatchOf(db, item.id)).toBeDefined();
      expect(events(item.id).filter((event) => event.kind.startsWith("dispatch_schedule_"))).toHaveLength(0);

      await reload((() => Promise.resolve({ status: 200 } as Response)) as unknown as typeof fetch);
      await vi.waitFor(() => expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(1), { timeout: 4000 });
      await new Promise((resolve) => setTimeout(resolve, 400));
    } finally {
      stop();
    }
    expect(registry.listSessionsByWorkItem(item.id)).toHaveLength(1);
    expect(events(item.id).filter((event) => event.kind === "dispatch_schedule_fired")).toHaveLength(1);
    expect(events(item.id).filter((event) => event.kind === "dispatch_schedule_failed")).toHaveLength(0);
  });

  it("still records a refusal for a lasting reason straight away when the check is not running", () => {
    const item = armed();
    expect(attachment.hundredfoldAttachVerdictPending()).toBe(false);
    unavailableEngines.add("codex");
    let tally;
    try {
      tally = fire.fireDueDispatchSchedules(context, { now: NOW });
    } finally {
      unavailableEngines.delete("codex");
    }
    expect(tally.deferred).toBe(0);
    expect(events(item.id).filter((event) => event.kind === "dispatch_schedule_failed")).toHaveLength(1);
    expect(schedule.scheduledDispatchOf(db, item.id)).toBeUndefined();
  });
});
