/**
 * Who is told what a day was skipped for (specs/024-calendar-order, T040; research R6, FR-045): a reader who may not open
 * the earlier Todo is not given `skippedFor` in the later one's history. And what an earlier repeat that no longer makes
 * Todos does to a later one (T042; FR-030).
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, call, createTodo, expectStatus, settle, startCalendar, stopCalendar } from "./placement-harness.js";
import { sessionHeaders, writeScopedOrg } from "../../gateway/__tests__/department-scope-harness.js";
import { clean, repeat, repeatOrder, quiet } from "../orders/__tests__/harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";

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
  });

  it("is not told to an agent that is not on the earlier Todo's private board", async () => {
    const { L } = await skippedPair("engineering");
    makePrivate(db, "engineering");
    for (const detail of await told(L, await sessionOf())) {
      expect(detail).not.toHaveProperty("skippedFor");
      expect(detail).toMatchObject({ skipped: true });
    }
  });

  it("is told to an agent held to one department of a Todo of its own, and not of another's", async () => {
    const own = await skippedPair("side-project", "side-project");
    const agent = await sessionOf("side-dev");
    for (const detail of await told(own.L, agent)) expect(detail).toMatchObject({ skippedFor: own.E });
    await settle();
    clean(db);
    const other = await skippedPair("platform", "side-project");
    for (const detail of await told(other.L, agent)) expect(detail).not.toHaveProperty("skippedFor");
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
