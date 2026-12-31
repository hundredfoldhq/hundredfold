/**
 * A Todo whose earlier one was cancelled is held until a person chooses (specs/024-calendar-order, T028; research R8, FR-033,
 * FR-034 and FR-038): under At risk and on the operator's desk.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { at, call, expectStatus, MONDAY, planned, readCalendar, settle, startCalendar, stopCalendar } from "./placement-harness.js";
import { sessionHeaders, writeScopedOrg } from "../../gateway/__tests__/department-scope-harness.js";
import { clean, close, link, order, repeat, repeatOrder, scheduleOf, todo, unlink, write } from "../orders/__tests__/harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";
import { writeStopCause } from "../../work-items/stop-cause.js";

type Harness = Awaited<ReturnType<typeof startCalendar>>;
type Row = Record<string, any>;
/** The held rows of a calendar reply. */
const held = (view: Row): Row[] => (view.atRisk as Row[]).filter((item) => item.kind === "held");
/** The repeat's Todos, earliest period first. */
const daysOf = (seriesId: string) =>
  db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start").pluck().all(seriesId) as string[];
const queued = async () => (await import("../orders/held.js")).heldTodoIds(db, "@operator", Date.now());
let harness: Harness;
let db: DatabaseType;

beforeAll(async () => {
  harness = await startCalendar();
  db = harness.db;
  writeScopedOrg();
  (await import("../../gateway/org-registry.js")).refreshOrg(harness.context.getConfig());
});

afterAll(stopCalendar);
beforeEach(async () => {
  await settle();
  clean(db);
  clearPrivacy(db);
});

/** Held rows under At risk, as `todo waits-for`. */
const atRisk = async (): Promise<string[]> =>
  held(await readCalendar()).map((item) => `${item.todoId ?? item.seriesId} ${(item.earlier as { id: string }).id}`);

const onDesk = async (): Promise<Array<[string, string]>> => {
  const reply = await expectStatus(call("GET", "/api/work-items?needsAttentionFor=me"), 200);
  return (reply.workItems as Array<{ id: string; attentionLane: string }>).map((item) => [item.id, item.attentionLane]);
};

const scheduled = (title: string, extra: Record<string, unknown> = {}) => planned(title, { estimateMin: 30, ...extra }, { department: "platform" });

/** `send` comes after `write` by one of the three ways, and `write` is cancelled. */
async function holding(kind: "must_after" | "link" = "must_after") {
  const [before, later] = [await todo("Write"), await scheduled("Send")];
  if (kind === "link") await link(before, later);
  else await order(later, before, "must_after");
  await close(before, "cancelled");
  return { before, later };
}

describe("a held Todo", () => {
  it.each(["must_after", "link"] as const)("is under At risk and on the desk, held by %s", async (kind) => {
    const { before, later } = await holding(kind);
    expect(await atRisk()).toEqual([`${later} ${before}`]);
    expect(await onDesk()).toContainEqual([later, "held"]);
  });

  it("is neither where the order only comes after, or before the earlier one is cancelled", async () => {
    const [before, later] = [await todo("Write"), await scheduled("Send")];
    await order(later, before, "after");
    await close(before, "cancelled");
    const [waited, waiting] = [await todo("Draft"), await scheduled("Post")];
    await order(waiting, waited, "must_after");
    expect(await atRisk()).toEqual([]);
    expect((await onDesk()).map(([id]) => id)).not.toContain(waiting);
  });

  it.each<[string, (ids: { before: string; later: string }) => Promise<unknown>]>([
    ["the earlier one is opened again", ({ before }) => expectStatus(call("POST", `/api/work-items/${before}/status`, { status: "backlog" }), 200)],
    ["the order is set aside", async ({ before, later }) => {
      const [set] = (await scheduleOf(later)).orders.after;
      expect(set.earlier.id).toBe(before);
      await expectStatus(write(later, [{ do: "set_aside", order: set.id }]), 200);
    }],
    ["another is waited for", async ({ later }) => {
      const [set] = (await scheduleOf(later)).orders.after;
      await expectStatus(write(later, [{ do: "replace", order: set.id, earlier: await todo("Other") }]), 200);
    }],
    ["it is cancelled too", ({ later }) => close(later, "cancelled")],
    ["it is marked done", ({ later }) => close(later, "done")],
  ])("is no longer held once %s", async (_, end) => {
    const ids = await holding();
    await end(ids);
    expect(await atRisk()).toEqual([]);
    expect((await onDesk()).filter(([, lane]) => lane === "held")).toEqual([]);
  });

  it("is neither for a link between two Todos no calendar plans, and both for one to a Todo with a fixed time", async () => {
    const [a, b, c, d] = [await todo("A"), await todo("B"), await todo("C"), await todo("D")];
    await link(a, b);
    await expectStatus(write(d, undefined, { fixedStart: at(MONDAY, "15:00"), fixedDurationMin: 30 }), 200);
    await link(c, d);
    await close(a, "cancelled");
    await close(c, "cancelled");
    expect(await atRisk()).toEqual([`${d} ${c}`]);
    expect((await onDesk()).filter(([, lane]) => lane === "held")).toEqual([[d, "held"]]);
    await unlink(c, d);
    expect(await atRisk()).toEqual([]);
  });

  it("is held alone, not also out of order, where its block was placed by hand", async () => {
    const [before, later] = [await todo("Write"), await todo("Send")];
    await expectStatus(write(later, undefined, { fixedStart: at(MONDAY, "15:00"), fixedDurationMin: 30 }), 200);
    await order(later, before, "must_after");
    await close(before, "cancelled");
    const rows = (await readCalendar()).atRisk as Row[];
    expect(rows.filter((row) => row.todoId === later).map((row) => row.kind)).toEqual(["held"]);
  });

  it("is on nobody's desk while the calendar is off", async () => {
    const { later } = await holding();
    expect(await onDesk()).toContainEqual([later, "held"]);
    const turn = (enabled: boolean) => expectStatus(call("PATCH", "/api/calendar/settings", { enabled }), 200);
    await turn(false);
    try {
      expect((await onDesk()).map(([id]) => id)).not.toContain(later);
    } finally {
      await turn(true);
    }
  });

  it("says it is held where its deadline is at risk too", async () => {
    const before = await todo("Write");
    const later = await planned("Send", { estimateMin: 30 }, { department: "platform", dueAt: at(MONDAY, "17:00") });
    await order(later, before, "must_after");
    await close(before, "cancelled");
    harness.repair.run("@operator");
    await settle();
    const state = db.prepare("SELECT state FROM calendar_deadline_states WHERE todo_id = ?").pluck().get(later);
    expect(["at_risk", "will_miss"]).toContain(state);
    expect(await onDesk()).toContainEqual([later, "held"]);
  });

  it.each<[string, string | null, string]>([
    ["blocked", null, "operator"],
    ["parked", "2027-01-05T09:00:00.000Z", "recovering"],
  ])("keeps the lane it has where it is %s", async (_, parkedUntil, lane) => {
    const { later } = await holding();
    await expectStatus(call("POST", `/api/work-items/${later}/status`, { status: "blocked" }), 200);
    if (parkedUntil) writeStopCause(db, later, { parkedUntil }, new Date().toISOString());
    expect(await onDesk()).toContainEqual([later, lane]);
    expect((await atRisk()).map((row) => row.split(" ")[0])).toEqual([later]);
  });

  it("can still be worked on, marked done and closed", async () => {
    const { later } = await holding();
    for (const status of ["executing", "done"]) await expectStatus(call("POST", `/api/work-items/${later}/status`, { status }), 200);
    const other = await holding("link");
    await expectStatus(call("POST", `/api/work-items/${other.later}/status`, { status: "cancelled" }), 200);
  });
});

/** `Practice` must come after `Write`, which is cancelled, with several days open. */
async function heldRepeat(extra: Record<string, unknown> = {}) {
  const before = await todo("Write");
  const practice = await repeat("Practice", { stackLimit: 3, leadMin: 3 * 24 * 60, ...extra });
  await repeatOrder(practice.id, before, "must_after");
  await close(before, "cancelled");
  return { before, seriesId: practice.id as string };
}

describe("a held repeat", () => {
  it("is one row that names the repeat and no Todo, with the repeat's board", async () => {
    const { before, seriesId } = await heldRepeat();
    expect(daysOf(seriesId).length).toBeGreaterThan(1);
    const rows = held(await readCalendar());
    expect(rows).toEqual([{
      kind: "held", seriesId, title: "Practice", board: "platform",
      earlier: { type: "todo", id: before, title: "Write", status: "cancelled" },
    }]);
    const listed = (await expectStatus(call("GET", "/api/calendar/series"), 200)).series as Row[];
    expect(listed.find((one) => one.id === seriesId)!.orders.after.map((entry: Row) => entry.state)).toEqual(["held"]);
  });

  it("leaves a day's row to what holds that day itself", async () => {
    const { before, seriesId } = await heldRepeat();
    const [, second] = daysOf(seriesId) as [string, string];
    const other = await todo("Tune");
    await link(other, second);
    await close(other, "cancelled");
    expect((await atRisk()).sort()).toEqual([`${seriesId} ${before}`, `${second} ${other}`].sort());
    expect(await queued()).toContain(second);
  });

  it("is on the desk as its earliest open day, and as the next one once that is closed", async () => {
    const { before, seriesId } = await heldRepeat();
    const [first, second] = daysOf(seriesId) as [string, string];
    expect(await queued()).toEqual([first]);
    expect((await onDesk()).map(([id]) => id)).toContain(first);
    await close(first, "done");
    expect(await queued()).toEqual([second]);
    expect((await onDesk()).map(([id]) => id)).not.toContain(first);
    expect(await atRisk()).toEqual([`${seriesId} ${before}`]);
  });

  it("is under At risk alone while no day of it is open", async () => {
    const { before, seriesId } = await heldRepeat({ startsOn: "2027-01-25", leadMin: 0 });
    expect(daysOf(seriesId)).toEqual([]);
    expect(await atRisk()).toEqual([`${seriesId} ${before}`]);
    expect(await queued()).toEqual([]);
    expect((await onDesk()).filter(([, lane]) => lane === "held")).toEqual([]);
  });
});

describe("who is told of a held repeat", () => {
  /** The operator's calendar as a session of `employee` reads it. */
  const readAs = (employee: string) => {
    const { id } = harness.registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
    return call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-10`, undefined, sessionHeaders(id));
  };

  it("is an employee granted on its private board, and no other", async () => {
    const { seriesId } = await heldRepeat();
    makePrivate(db, "platform", { personalOwner: "@operator" });
    grantEmployee(db, "platform", "eng-dev");
    const granted = await readAs("eng-dev");
    expect(granted.status).toBe(200);
    expect(held(granted.body)).toEqual([expect.objectContaining({ seriesId, title: "Practice" })]);
    const other = await readAs("eng-qa");
    expect(other.status).toBe(200);
    expect(held(other.body)).toEqual([]);
    expect(JSON.stringify(other.body.atRisk)).not.toContain("Practice");
    expect(JSON.stringify(other.body.atRisk)).not.toContain(seriesId);
  });

  it("is no session held to a department, which is refused the calendar", async () => {
    await heldRepeat();
    const reply = await readAs("side-dev");
    expect(reply.status).toBe(403);
    expect(JSON.stringify(reply.body)).not.toContain("Practice");
  });
});
