import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, expectStatus, startCalendar, stopCalendar } from "../../__tests__/placement-harness.js";
import { startCalendarRealtime } from "../../../gateway/calendar-realtime.js";
import {
  afters, clean, close, link, order, patchRepeat, repeat, repeatBody, repeatOrder, scheduleOf, set, tick, todo, unlink, write,
} from "./harness.js";

/** The operations on orders, their refusals and their record (contracts/http.md, research R10). */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];

beforeAll(async () => ({ db } = await startCalendar()));
afterAll(stopCalendar);
beforeEach(() => clean(db));

const rows = () => db.prepare("SELECT later_id, earlier_id, kind, set_aside_at IS NOT NULL AS aside FROM calendar_orders ORDER BY later_id, earlier_id").all();
const linkRows = () => db.prepare("SELECT src_id, dst_id FROM work_item_relations ORDER BY src_id, dst_id").all();
const code = (reply: { status: number; body: { code?: string } }) => [reply.status, reply.body.code];
const orderChanges = () =>
  (db.prepare("SELECT entity, entity_id, after, reason FROM calendar_changes WHERE json_extract(after, '$.order') IS NOT NULL ORDER BY rowid").all() as
    Array<{ entity: string; entity_id: string; after: string; reason: string }>).map((row) => ({ ...row, after: JSON.parse(row.after) }));

async function pair(): Promise<[string, string]> {
  return [await todo("Write"), await todo("Send")];
}

const idOf = async (later: string): Promise<string> => (await scheduleOf(later)).orders.after[0].id as string;

describe("each operation, done twice", () => {
  it("set adds one order, or changes its kind, and the second time changes nothing", async () => {
    const [a, b] = await pair();
    await order(b, a);
    const once = await scheduleOf(b);
    await order(b, a);
    expect(await scheduleOf(b)).toEqual(once);
    expect(orderChanges()).toHaveLength(1);
    await order(b, a, "must_after");
    expect(rows()).toEqual([{ later_id: b, earlier_id: a, kind: "must_after", aside: 0 }]);
    expect(await idOf(b)).toBe(once.orders.after[0].id);
  });

  it("remove takes it away, by its id or by the earlier one", async () => {
    const [a, b] = await pair();
    for (const ref of [async () => idOf(b), async () => a]) {
      await order(b, a);
      const named = await ref();
      for (let time = 0; time < 2; time++) expect((await write(b, [{ do: "remove", order: named }])).status).toBe(200);
      expect(rows()).toEqual([]);
    }
  });

  it("set_aside and count turn an order off and on", async () => {
    const [a, b] = await pair();
    await order(b, a);
    const id = await idOf(b);
    for (let time = 0; time < 2; time++) expect((await write(b, [{ do: "set_aside", order: id }])).status).toBe(200);
    expect(afters(await scheduleOf(b))).toEqual([`after:set_aside:${a}`]);
    for (let time = 0; time < 2; time++) expect((await write(b, [{ do: "count", order: id }])).status).toBe(200);
    expect(afters(await scheduleOf(b))).toEqual([`after:counts:${a}`]);
    expect(orderChanges().map((row) => row.after.op)).toEqual(["set", "set_aside", "count"]);
  });

  it("set counts one that was set aside again", async () => {
    const [a, b] = await pair();
    await order(b, a);
    await write(b, [{ do: "set_aside", order: a }]);
    await order(b, a);
    expect(afters(await scheduleOf(b))).toEqual([`after:counts:${a}`]);
  });

  it("replace sets the one aside and adds one of the same kind", async () => {
    const [a, b] = await pair();
    const c = await todo("Draft");
    await order(b, a, "must_after");
    const id = await idOf(b);
    for (let time = 0; time < 2; time++) expect((await write(b, [{ do: "replace", order: id, earlier: c }])).status).toBe(200);
    expect(afters(await scheduleOf(b))).toEqual([`must_after:set_aside:${a}`, `must_after:counts:${c}`]);
  });

  it("replace for a link adds Must come after and no link, and sets the link aside without removing it", async () => {
    const [a, b] = await pair();
    const c = await todo("Draft");
    await link(a, b);
    for (let time = 0; time < 2; time++) expect((await write(b, [{ do: "replace", order: `link:${a}`, earlier: c }])).status).toBe(200);
    expect(afters(await scheduleOf(b))).toEqual([`blocked_by:set_aside:${a}`, `must_after:counts:${c}`]);
    expect(linkRows()).toEqual([{ src_id: a, dst_id: b }]);
  });

  it("sets aside a link and counts it again, and a link removed and added again is not set aside", async () => {
    const [a, b] = await pair();
    await write(b, undefined, { autoSchedule: true });
    await link(a, b);
    const state = async () => afters(await scheduleOf(b));
    for (let time = 0; time < 2; time++) await expectStatus(write(b, [{ do: "set_aside", order: `link:${a}` }]), 200);
    expect(await state()).toEqual([`blocked_by:set_aside:${a}`]);
    await unlink(a, b);
    await link(a, b);
    expect(await state()).toEqual([`blocked_by:counts:${a}`]);
    await expectStatus(write(b, [{ do: "set_aside", order: a }]), 200);
    for (let time = 0; time < 2; time++) await expectStatus(write(b, [{ do: "count", order: a }]), 200);
    expect(await state()).toEqual([`blocked_by:counts:${a}`]);
  });
});

describe("a list of operations", () => {
  it("leaves none done when one fails, and nothing else of the body", async () => {
    const [a, b] = await pair();
    const before = await scheduleOf(b);
    const reply = await write(b, [{ do: "set", earlier: a, kind: "after" }, { do: "set", earlier: "PLA-99999", kind: "after" }], { estimateMin: 60 });
    expect(code(reply)).toEqual([404, "calendar_not_found"]);
    expect(rows()).toEqual([]);
    expect(orderChanges()).toEqual([]);
    expect(await scheduleOf(b)).toEqual(before);
  });

  it("is done in turn, one seeing what the one before did", async () => {
    const [a, b] = await pair();
    await order(b, a);
    const reply = await expectStatus(write(b, [{ do: "remove", order: a }, { do: "set", earlier: a, kind: "must_after" }]), 200);
    expect(afters(reply)).toEqual([`must_after:counts:${a}`]);
  });

  it("changes nothing under a stale version", async () => {
    const [a, b] = await pair();
    const { version } = await scheduleOf(b);
    await order(b, a);
    const reply = await call("PATCH", `/api/work-items/${b}/schedule`, { expectedVersion: version, orders: [{ do: "remove", order: a }] });
    expect(code(reply)).toEqual([409, "todo_version_conflict"]);
    expect(rows()).toHaveLength(1);
  });

  it("never leaves one pair with both settings", async () => {
    const [a, b] = await pair();
    await expectStatus(write(b, [{ do: "set", earlier: a, kind: "after" }, { do: "set", earlier: a, kind: "must_after" }]), 200);
    expect(rows()).toEqual([{ later_id: b, earlier_id: a, kind: "must_after", aside: 0 }]);
  });
});

describe("a refused write", () => {
  it.each([
    ["no operation", []],
    ["more than 20", Array.from({ length: 21 }, () => ({ do: "set_aside", order: "ord_x" }))],
    ["not a list", { do: "set" }],
    ["an operation that is not one", [{ do: "swap", order: "ord_x" }]],
    ["kind missing", [{ do: "set", earlier: "PLA-1" }]],
    ["a kind that is neither", [{ do: "set", earlier: "PLA-1", kind: "before" }]],
    ["a field the operation does not take", [{ do: "remove", order: "ord_x", kind: "after" }]],
    ["an order that is not this one's", [{ do: "set_aside", order: "ord_nowhere" }]],
  ])("is a 400 for %s", async (_, orders) => {
    const [, b] = await pair();
    expect(code(await write(b, orders))).toEqual([400, "todo_invalid_patch"]);
  });

  it("is a 400 for the same one at both ends, another one's order, and removing a link", async () => {
    const [a, b] = await pair();
    const c = await todo("Draft");
    await order(b, a);
    expect(code(await set(a, a))).toEqual([400, "todo_invalid_patch"]);
    for (const what of ["remove", "set_aside", "count"]) {
      expect(code(await write(c, [{ do: what, order: await idOf(b) }])), what).toEqual([400, "todo_invalid_patch"]);
    }
    await link(a, c);
    expect(code(await write(c, [{ do: "remove", order: `link:${a}` }]))).toEqual([400, "todo_invalid_patch"]);
    expect(code(await write(b, [{ do: "replace", order: a, earlier: a }]))).toEqual([400, "todo_invalid_patch"]);
    expect(rows()).toHaveLength(1);
  });

  it("is a 404 for an earlier one that does not exist", async () => {
    const [, b] = await pair();
    for (const earlier of ["PLA-99999", "ser_nowhere", "nonsense"]) expect(code(await set(b, earlier)), earlier).toEqual([404, "calendar_not_found"]);
  });

  it("is a 409 above or below, either way up", async () => {
    const parent = await todo("Trip");
    const sub = await todo("Book", { parentId: parent });
    const deeper = await todo("Pay", { parentId: sub });
    for (const [later, earlier] of [[parent, sub], [sub, parent], [deeper, parent], [parent, deeper]]) {
      expect(code(await set(later!, earlier!))).toEqual([409, "calendar_order_above_or_below"]);
    }
    const walk = await repeat("Walk", { parentId: parent });
    const refused = await patchRepeat(walk.id, { orders: [{ do: "set", earlier: parent, kind: "after" }] });
    expect(code(refused)).toEqual([409, "calendar_order_above_or_below"]);
  });

  it("is a 409 for a Todo after a whole repeat", async () => {
    const walk = await repeat("Walk");
    const b = await todo("Send");
    expect(code(await set(b, walk.id))).toEqual([409, "calendar_order_needs_day"]);
    // One day's Todo of it can be followed.
    expect((await set(b, walk.occurrences[0].todoId)).status).toBe(200);
  });

  it("is a 409 for a repeat that starts an agent, at either end", async () => {
    const agent = await repeat("Digest", { template: { title: "Digest", assignee: "route-worker", autoStart: true } });
    const walk = await repeat("Walk");
    const b = await todo("Send");
    for (const reply of [
      await patchRepeat(walk.id, { orders: [{ do: "set", earlier: agent.id, kind: "after" }] }),
      await patchRepeat(agent.id, { orders: [{ do: "set", earlier: walk.id, kind: "after" }] }),
      await patchRepeat(agent.id, { orders: [{ do: "set", earlier: b, kind: "after" }] }),
    ]) expect([reply.status, reply.body.code]).toEqual([409, "calendar_order_takes_no_time"]);
  });

  it("is a 409 for an earlier one that is cancelled or deleted", async () => {
    const [a, b] = await pair();
    await close(a, "cancelled");
    expect(code(await set(b, a))).toEqual([409, "calendar_order_ended"]);
    const [walk, run] = [await repeat("Walk"), await repeat("Run")];
    await expectStatus(call("DELETE", `/api/calendar/series/${walk.id}`, {}), 200);
    const reply = await patchRepeat(run.id, { orders: [{ do: "set", earlier: walk.id, kind: "after" }] });
    expect([reply.status, reply.body.code]).toEqual([409, "calendar_order_ended"]);
  });
});

describe("a repeat's orders", () => {
  it("are set as it is made, and a new one with a refused order is not made", async () => {
    const walk = await repeat("Walk");
    const made = await expectStatus(call("POST", "/api/calendar/series", await repeatBody({ orders: [{ do: "set", earlier: walk.id, kind: "after" }] })), 201);
    expect(afters(made.series)).toEqual([`after:counts:${walk.id}`]);
    const count = () => db.prepare("SELECT (SELECT COUNT(*) FROM calendar_series) AS series, (SELECT COUNT(*) FROM calendar_occurrences) AS days").get();
    const before = count();
    for (const [orders, status] of [
      [[{ do: "set", earlier: "PLA-99999", kind: "after" }], 404],
      [[{ do: "remove", order: walk.id }], 400],
      [[{ do: "set", earlier: walk.id }], 400],
    ] as const) {
      const reply = await call("POST", "/api/calendar/series", await repeatBody({ orders }));
      expect(reply.status, JSON.stringify(reply.body)).toBe(status);
    }
    expect(count()).toEqual(before);
  });

  it("are refused whole with the rest of a save", async () => {
    const walk = await repeat("Walk");
    const reply = await patchRepeat(walk.id, { template: { title: "Stroll" }, orders: [{ do: "set", earlier: walk.id, kind: "after" }] });
    expect([reply.status, reply.body.code]).toEqual([400, "calendar_invalid"]);
    expect((await expectStatus(call("GET", "/api/calendar/series"), 200)).series[0].template.title).toBe("Walk");
  });

  it("changed alone record the order's row and nothing of the repeat, and raise its version", async () => {
    const [walk, run] = [await repeat("Walk"), await repeat("Run")];
    const seriesRows = () => db.prepare("SELECT COUNT(*) FROM calendar_changes WHERE entity = 'series' AND entity_id = ?").pluck().get(run.id) as number;
    const before = seriesRows();
    const reply = await repeatOrder(run.id, walk.id);
    expect(seriesRows()).toBe(before + 1);
    expect(reply.version).toBe(before + 1);
    expect(reply.series.version).toBe(reply.version);
  });
});

describe("the record of an order's change", () => {
  it("is a row of its own on the later one, and says nothing of the earlier one", async () => {
    const [a, b] = await pair();
    await order(b, a);
    const id = await idOf(b);
    await link(a, await todo("Other"));
    await write(b, [{ do: "remove", order: id }]);
    expect(orderChanges()).toEqual([
      { entity: "todo_schedule", entity_id: b, after: { order: id, kind: "after", op: "set" }, reason: "Order set" },
      { entity: "todo_schedule", entity_id: b, after: { order: id, kind: "after", op: "remove" }, reason: "Order removed" },
    ]);
    const listed = (await expectStatus(call("GET", "/api/calendar/changes?owner=@operator"), 200)).changes;
    expect(JSON.stringify(listed)).not.toContain(a);
  });

  it("names a link set aside without its earlier Todo", async () => {
    const [a, b] = await pair();
    await link(a, b);
    await write(b, [{ do: "set_aside", order: a }]);
    const [row] = orderChanges();
    expect(row!.after).toMatchObject({ kind: "blocked_by", op: "set_aside" });
    expect(JSON.stringify(row)).not.toContain(a);
  });

  it("is listed as not undoable, and an undo of it says why", async () => {
    const [a, b] = await pair();
    const walk = await repeat("Walk");
    const run = await repeat("Run");
    const session = { "x-test": "none" };
    await order(b, a);
    await repeatOrder(run.id, walk.id);
    // The list is of what others changed, so the rows are written here as an agent's.
    db.prepare("UPDATE calendar_changes SET actor = 'employee:route-worker', source = 'tool' WHERE json_extract(after, '$.order') IS NOT NULL").run();
    const listed = (await expectStatus(call("GET", "/api/calendar/changes?owner=@operator", undefined, session), 200)).changes as
      Array<{ id: string; after: { order?: string } | null; undoable: boolean }>;
    const ordered = listed.filter((change) => change.after?.order !== undefined);
    expect(ordered).toHaveLength(2);
    for (const change of ordered) {
      expect(change.undoable).toBe(false);
      const refused = await call("POST", `/api/calendar/changes/${change.id}/undo`, {});
      expect(code(refused)).toEqual([409, "calendar_change_not_undoable"]);
      expect(refused.body.error).toMatch(/change it where it was set/);
    }
  });

  it("leaves the Undo of the fields saved beside it working", async () => {
    const [a, b] = await pair();
    await write(b, undefined, { preferredTime: "10:00" });
    const reply = await expectStatus(write(b, [{ do: "set", earlier: a, kind: "after" }], { preferredTime: "15:00" }), 200);
    expect(reply.changeId).toBeUndefined();
    const fields = db.prepare(`SELECT id FROM calendar_changes WHERE entity_id = ? AND json_extract(after, '$.preferredTime') = '15:00'`).pluck().get(b) as string;
    tick();
    await expectStatus(call("POST", `/api/calendar/changes/${fields}/undo`, {}), 200);
    expect((await scheduleOf(b)).preferredTime).toBe("10:00");
    expect(afters(await scheduleOf(b))).toEqual([`after:counts:${a}`]);
  });

  it("is not the change offered to undo when Auto-schedule goes off with an order", async () => {
    const [a, b] = await pair();
    await write(b, undefined, { autoSchedule: true });
    const reply = await expectStatus(write(b, [{ do: "set", earlier: a, kind: "after" }], { autoSchedule: false }), 200);
    const offered = db.prepare("SELECT json_extract(after, '$.autoSchedule') FROM calendar_changes WHERE id = ?").pluck().get(reply.changeId);
    expect(offered).toBe(0);
  });
});

describe("telling of a change", () => {
  /** The frames the calendar's live updates send while `act` runs. */
  async function frames(act: () => Promise<unknown>): Promise<unknown[]> {
    const sent: unknown[] = [];
    const never = () => () => {};
    const stop = startCalendarRealtime((_, data) => void sent.push(data), () => true, { onExternalChanges: never, onSynced: never }, { onRuns: never });
    try {
      await act();
      return sent;
    } finally {
      stop();
    }
  }

  it("advances the later Todo's version, and tells the earlier end by id alone", async () => {
    const [a, b] = await pair();
    const { version } = await scheduleOf(b);
    const earlier = { entity: "todo", action: "metadata-updated", id: a, version: (await scheduleOf(a)).version };
    expect(await frames(() => order(b, a))).toContainEqual(earlier);
    expect((await scheduleOf(b)).version).toBeGreaterThan(version);
    // Refused, or nothing to change: neither end is told.
    expect(await frames(() => set(b, "PLA-99999"))).toEqual([]);
    expect(await frames(() => order(b, a))).toEqual([]);
  });

  it("tells the calendar of an earlier repeat", async () => {
    const [walk, run] = [await repeat("Walk"), await repeat("Run")];
    expect(await frames(() => repeatOrder(run.id, walk.id))).toContainEqual({ entity: "calendar", owner: "@operator", kind: "series" });
  });
});
