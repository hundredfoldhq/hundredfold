/**
 * Who is told what a day was skipped for (specs/024-calendar-order, T040; research R6, FR-045): a reader who may not open
 * the earlier Todo is given null for `skippedFor` in the later one's history. And what an earlier repeat that no longer makes
 * Todos does to a later one (T042; FR-030).
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, call, createTodo, expectStatus, settle, startCalendar, stopCalendar } from "./placement-harness.js";
import { sessionHeaders, writeScopedOrg } from "../../gateway/__tests__/department-scope-harness.js";
import { clean, repeat, repeatOrder, quiet } from "../orders/__tests__/harness.js";
import { CALLER_SESSION_HEADER } from "../../mcp/identity.js";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let harness: Harness;
let db: DatabaseType;
let series: typeof import("../series.js");

beforeAll(async () => {
  harness = await startCalendar();
  db = harness.db;
  writeScopedOrg();
  (await import("../../gateway/org-registry.js")).refreshOrg(harness.context.getConfig());
  series = await import("../series.js");
  // Every sweep here is one the test runs, so that what skips is never a matter of timing.
  quiet(harness.repair);
});
afterAll(stopCalendar);
beforeEach(async () => {
  await settle();
  clean(db);
  clearPrivacy(db);
});

const days = (seriesId: string) => db.prepare("SELECT todo_id AS todoId, outcome FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start")
  .all(seriesId) as Array<{ todoId: string; outcome: string | null }>;
const sweep = () => series.sweepSeries(db, harness.context.getConfig(), Date.now());

/** A daily repeat that can be skipped, and its Todo of today. */
const daily = async (title: string, extra: Record<string, unknown> = {}) => {
  const id = (await repeat(title, { kind: "skippable", leadMin: 0, ...extra })).id as string;
  await settle();
  return { id, todo: days(id)[0]!.todoId };
};

/** "Practice" on `laterBoard` must come after "Warm-up" on `earlierBoard`, and today's pair is skipped. */
async function skippedPair(earlierBoard: string, laterBoard = "platform") {
  const earlier = await daily("Warm-up", { board: earlierBoard });
  const later = await daily("Practice", { board: laterBoard });
  await repeatOrder(later.id, earlier.id, "must_after");
  // Only a skip made later than the order takes a day with it.
  vi.setSystemTime(Date.now() + 1_000);
  await expectStatus(call("POST", `/api/calendar/occurrences/${earlier.todo}/skip`, {}), 200);
  sweep();
  expect(days(later.id)[0]!.outcome).toBe("skipped");
  return { E: earlier.todo, L: later.todo };
}

type Event = { toStatus: string | null; detail: Record<string, unknown> | null };
const skipEvent = (events: Event[]) => events.find((event) => event.toStatus === "cancelled")!.detail!;

/** What the Todo's own page and the board's read of several say of the skip to this reader. */
async function told(todoId: string, headers?: Record<string, string>): Promise<Array<unknown>> {
  const one = await expectStatus(call("GET", `/api/work-items/${todoId}`, undefined, headers), 200);
  const several = await expectStatus(call("GET", `/api/work-items?ids=${todoId}`, undefined, headers), 200);
  return [skipEvent(one.events), skipEvent(several.workItems[0].events)];
}

/** An agent session: `employee`'s, or one that is nobody's. */
const sessionOf = async (employee?: string): Promise<Record<string, string>> => {
  const { createSession } = await import("../../sessions/registry.js");
  return sessionHeaders(createSession({ engine: "claude", source: "web", sourceRef: `web:skips:${Math.random()}`, ...(employee ? { employee } : {}) } as never).id);
};

describe("what a day was skipped for", () => {
  it("is told to the operator, in the history that says why the day was skipped", async () => {
    const { E, L } = await skippedPair("platform");
    for (const detail of await told(L)) expect(detail).toMatchObject({ skippedFor: E, reason: "The Todo it comes after was skipped" });
    // A skip that was not for a pair says nothing of it, to anyone.
    for (const detail of await told(E)) expect(detail).not.toHaveProperty("skippedFor");
  });

  it("is null to an agent that is not on the earlier Todo's private board", async () => {
    const { L } = await skippedPair("engineering");
    makePrivate(db, "engineering");
    for (const detail of await told(L, await sessionOf())) {
      expect(detail).toMatchObject({ skipped: true, skippedFor: null });
    }
  });

  it("is told to an agent held to one department of a Todo of its own, and is null of another's", async () => {
    const own = await skippedPair("side-project", "side-project");
    const agent = await sessionOf("side-dev");
    for (const detail of await told(own.L, agent)) expect(detail).toMatchObject({ skippedFor: own.E });
    await settle();
    clean(db);
    const other = await skippedPair("platform", "side-project");
    for (const detail of await told(other.L, agent)) expect(detail).toHaveProperty("skippedFor", null);
  });
});

describe("a history whose reader may be told of the earlier Todo but not see it", () => {
  it("still says null, and not nothing, on the move", async () => {
    const { visibleEvents } = await import("../../gateway/work-item-payload.js");
    const event = { toStatus: "cancelled", detail: { skippedFor: "PLA-1", skipped: true } } as never;
    expect(visibleEvents([event], () => false)[0]!.detail).toEqual({ skippedFor: null, skipped: true });
  });
});

describe("what a listed day was dropped for", () => {
  type Listed = { todoId: string; skippedFor?: unknown };
  type Row = { template: { title: string }; occurrences: Listed[] };

  /** "Practice"'s Todo of today as the list of repeats gives it to this reader. */
  async function listed(todoId: string, headers?: Record<string, string>): Promise<Listed> {
    const reply = await expectStatus(call("GET", "/api/calendar/series?owner=%40operator", undefined, headers), 200);
    return reply.series.flatMap((row: Row) => row.occurrences).find((day: Listed) => day.todoId === todoId)!;
  }
  const setStatus = (todoId: string, status: string) => expectStatus(call("PUT", `/api/work-items/${todoId}/status`, { status }), 200);
  const dropped = (E: string) => ({ type: "todo", id: E, title: "Warm-up", status: "cancelled" });

  it("names the earlier Todo to the calendar's owner, on a read of the list and on a write to the repeat", async () => {
    const { E, L } = await skippedPair("platform");
    expect((await listed(L)).skippedFor).toEqual(dropped(E));
    // The one that was skipped by hand was not skipped for another.
    expect(await listed(E)).not.toHaveProperty("skippedFor");
    const later = db.prepare("SELECT series_id FROM calendar_occurrences WHERE todo_id = ?").pluck().get(L) as string;
    const patched = await expectStatus(call("PATCH", `/api/calendar/series/${later}`, { template: { estimateMin: 45 } }), 200);
    expect(patched.series.occurrences.find((day: Listed) => day.todoId === L).skippedFor).toEqual(dropped(E));
  });

  it("is null for a reader who may not open the earlier one", async () => {
    const { E, L } = await skippedPair("platform", "engineering");
    const agent = await sessionOf("eng-dev");
    expect((await listed(L, agent)).skippedFor).toEqual(dropped(E));
    makePrivate(db, "platform");
    expect(await listed(L, agent)).toHaveProperty("skippedFor", null);
  });

  it("marks the agent it names a private board's Todo to, where nothing else in the list says anything of that board", async () => {
    const { E, L } = await skippedPair("platform", "engineering");
    makePrivate(db, "platform");
    grantEmployee(db, "platform", "eng-dev");
    db.prepare("DELETE FROM calendar_orders").run();
    const agent = await sessionOf("eng-dev");
    const sessionId = agent[CALLER_SESSION_HEADER]!;
    const marks = () => db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(sessionId);
    expect(marks()).toEqual([]);
    // Asked of the viewer itself: over HTTP the gateway also marks a session from the ids in any reply.
    const { ordersViewer } = await import("../orders/view.js");
    const viewer = ordersViewer({ db, config: harness.context.getConfig(), now: Date.now(), reads: () => true, sessionId });
    expect(viewer.ofDays([{ todoId: L, status: "cancelled" }])[0]!.skippedFor).toEqual(dropped(E));
    expect(marks()).toEqual(["platform"]);
    expect((await listed(L, agent)).skippedFor).toEqual(dropped(E));
  });

  it("is null for an earlier Todo moved to a private board, though its repeat is still on an open one", async () => {
    const { E, L } = await skippedPair("engineering", "engineering");
    const agent = await sessionOf("eng-dev");
    db.prepare("UPDATE work_items SET department = 'platform' WHERE id = ?").run(E);
    expect((await listed(L, agent)).skippedFor).toEqual(dropped(E));
    makePrivate(db, "platform");
    expect(await listed(L, agent)).toHaveProperty("skippedFor", null);
  });

  it("is still told when the order has been removed since", async () => {
    const { E, L } = await skippedPair("platform");
    db.prepare("DELETE FROM calendar_orders").run();
    expect((await listed(L)).skippedFor).toEqual(dropped(E));
  });

  it("is gone once the day is brought back, and stays gone when a person cancels it", async () => {
    const { E, L } = await skippedPair("platform");
    vi.setSystemTime(Date.now() + 1_000);
    await setStatus(E, "backlog");
    sweep();
    expect(await listed(L)).not.toHaveProperty("skippedFor");
    vi.setSystemTime(Date.now() + 1_000);
    await setStatus(L, "cancelled");
    sweep();
    expect(await listed(L)).not.toHaveProperty("skippedFor");
  });
});

describe("an earlier repeat that no longer makes Todos", () => {
  const nextDay = () => vi.setSystemTime(new Date(at("2027-01-05", "00:30")));
  const stateOf = async (laterId: string) => {
    const listed = await expectStatus(call("GET", "/api/calendar/series"), 200);
    return listed.series.find((row: { id: string }) => row.id === laterId).orders.after[0].state as string;
  };

  async function ordered(earlierExtra: Record<string, unknown> = {}) {
    const earlier = await daily("Warm-up", { board: "platform", ...earlierExtra });
    const later = await daily("Practice", { board: "platform", kind: "must_do" });
    await repeatOrder(later.id, earlier.id, "must_after");
    return { earlier, later };
  }

  /** The later repeat's own Todos are open, today's and the next day's. */
  function goesAhead(laterId: string): void {
    sweep();
    nextDay();
    sweep();
    expect(days(laterId).map((day) => day.outcome)).toEqual([null, null]);
  }

  it("lets the later one go ahead when it is deleted, its open Todos closed with it", async () => {
    const { earlier, later } = await ordered();
    series.endSeries(db, { actor: "@operator", source: "web" }, series.readSeries(db, earlier.id)!, () => true);
    expect(await stateOf(later.id)).toBe("gone");
    goesAhead(later.id);
  });

  it("lets the later one go ahead when it starts an agent, though its Todo of today is skipped", async () => {
    const { earlier, later } = await ordered();
    await expectStatus(call("PATCH", `/api/calendar/series/${earlier.id}`, { template: { assignee: "eng-dev", autoStart: true } }), 200);
    expect(await stateOf(later.id)).toBe("takes_no_time");
    await expectStatus(call("POST", `/api/calendar/occurrences/${earlier.todo}/skip`, {}), 200);
    goesAhead(later.id);
  });

  it("lets the later one go ahead on the days it is paused for", async () => {
    const { earlier, later } = await ordered();
    await expectStatus(call("PATCH", `/api/calendar/series/${earlier.id}`, { paused: true }), 200);
    expect(await stateOf(later.id)).toBe("counts");
    goesAhead(later.id);
    expect(days(earlier.id)).toHaveLength(1);
  });

  it("lets the later one go ahead on the days it has a problem and makes none", async () => {
    const parent = await createTodo({ title: "Container", department: "platform" });
    const { earlier, later } = await ordered({ board: undefined, parentId: parent });
    await expectStatus(call("POST", `/api/work-items/${earlier.todo}/status`, { status: "done" }), 200);
    await expectStatus(call("POST", `/api/work-items/${parent}/status`, { status: "done" }), 200);
    expect(await stateOf(later.id)).toBe("counts");
    goesAhead(later.id);
    expect(days(earlier.id)).toHaveLength(1);
    expect(days(later.id)[0]!.todoId).toBe(later.todo);
  });
});
