import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sessionHeaders, writeScopedOrg } from "../../../gateway/__tests__/department-scope-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "../../__tests__/private-boards-fixture.js";
import { call, expectStatus, startCalendar, stopCalendar } from "../../__tests__/placement-harness.js";
import { NAMED_SESSION_HEADER } from "../../../mcp/identity.js";
import { boardsOfSession } from "../../privacy/marks.js";
import {
  afters, clean, close, link, order, patchRepeat, repeat, repeatBody, repeatOrder, scheduleOf, set, todo, write,
} from "./harness.js";

/** What each reader is told of an order, and what they may name (FR-006, FR-045, contracts/http.md). */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let ana: string;

beforeAll(async () => {
  const harness = await startCalendar();
  ({ db, registry } = harness);
  writeScopedOrg();
  (await import("../../../gateway/org-registry.js")).refreshOrg(harness.context.getConfig());
  const { createUser } = await import("../../../accounts/users.js");
  ana = `user:${createUser(db, { email: "ana@example.test", displayName: "Ana", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id}`;
});
afterAll(stopCalendar);
beforeEach(() => {
  clean(db);
  clearPrivacy(db);
});

const NONE = { after: [], before: [], held: false };
/** A private board that is Ana's own, which the operator is not on. */
const hide = () => makePrivate(db, "home", { personalOwner: ana });
const secret = (title = "zebrafish ledger") => todo(title, { department: "home" });
const session = (employee: string) =>
  registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee } as never).id;
const code = (reply: { status: number; body: unknown }) => [reply.status, reply.body];

describe("what a reply says", () => {
  it("names both ends, with each one's kind and state, and says nothing where there is no order", async () => {
    const [a, b] = [await todo("Write"), await todo("Send")];
    expect((await scheduleOf(b)).orders).toEqual(NONE);
    const [walk] = [await repeat("Walk")];
    expect(walk.orders).toEqual(NONE);
    const reply = await order(b, a);
    expect(reply.orders).toEqual({
      after: [{ id: expect.stringMatching(/^ord_/), kind: "after", state: "counts", earlier: { type: "todo", id: a, title: "Write", status: "backlog" } }],
      before: [], held: false,
    });
    expect((await scheduleOf(a)).orders.before).toEqual(
      [{ id: reply.orders.after[0].id, kind: "after", state: "counts", later: { type: "todo", id: b, title: "Send", status: "backlog" } }]);
  });

  it("lists a link as one, under the earlier Todo's id", async () => {
    const [a, b] = [await todo("Write"), await todo("Send")];
    await link(a, b);
    await write(b, undefined, { autoSchedule: true });
    expect((await scheduleOf(b)).orders.after).toEqual([{ id: `link:${a}`, kind: "blocked_by", state: "counts", earlier: expect.objectContaining({ id: a }) }]);
    expect((await scheduleOf(a)).orders.before).toEqual([expect.objectContaining({ id: `link:${a}`, later: expect.objectContaining({ id: b }) })]);
  });

  it("still lists a link once either of its Todos is closed", async () => {
    const [a, b] = [await todo("Write"), await todo("Send")];
    await link(a, b);
    for (const id of [a, b]) db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(id);
    expect(afters(await scheduleOf(b))).toEqual([`blocked_by:done:${a}`]);
    expect((await scheduleOf(a)).orders.before).toEqual([expect.objectContaining({ id: `link:${a}` })]);
  });

  it("says a Todo is held, and names the repeat on both sides of an order between repeats", async () => {
    const [a, b] = [await todo("Write"), await todo("Send")];
    await order(b, a, "must_after");
    db.prepare("UPDATE work_items SET status = 'cancelled', closed_at = ? WHERE id = ?").run(new Date().toISOString(), a);
    expect((await scheduleOf(b)).orders).toMatchObject({ held: true, after: [{ state: "held", earlier: { status: "cancelled" } }] });
    const [walk, run] = [await repeat("Walk"), await repeat("Run")];
    const made = (await repeatOrder(run.id, walk.id)).series;
    expect(made.orders.after).toEqual([expect.objectContaining({ earlier: { type: "series", id: walk.id, title: "Walk" } })]);
    const listed = (await expectStatus(call("GET", "/api/calendar/series"), 200)).series;
    expect(listed.find((one: { id: string }) => one.id === walk.id).orders.before).toEqual(
      [expect.objectContaining({ later: { type: "series", id: run.id, title: "Run" } })]);
  });

  it.each(["done", "cancelled"] as const)("no longer says a Todo is held once it is %s", async (status) => {
    const [a, b] = [await todo("Write"), await todo("Send")];
    await order(b, a, "must_after");
    await close(a, "cancelled");
    expect((await scheduleOf(b)).orders.held).toBe(true);
    await close(b, status);
    expect((await scheduleOf(b)).orders).toMatchObject({ held: false, after: [{ state: "held" }] });
  });

  it.each(["done", "cancelled"] as const)("says the same on both sides of a pair whose earlier day is %s", async (status) => {
    const [walk, run] = [await repeat("Walk"), await repeat("Run")];
    await repeatOrder(run.id, walk.id, "must_after");
    const [first, second] = [walk.occurrences[0].todoId, run.occurrences[0].todoId];
    await close(first, status);
    expect((await scheduleOf(second)).orders.after).toEqual([expect.objectContaining({ state: status })]);
    expect((await scheduleOf(first)).orders.before).toEqual([expect.objectContaining({ state: status })]);
  });

  it("shows a day's Todo its repeat's orders, with the day each one matches", async () => {
    const [walk, run] = [await repeat("Walk"), await repeat("Run")];
    await repeatOrder(run.id, walk.id);
    const [first, second] = [walk.occurrences[0].todoId, run.occurrences[0].todoId];
    expect((await scheduleOf(second)).orders.after).toEqual([{
      id: expect.stringMatching(/^ord_/), kind: "after", state: "counts", from: "series", earlier: expect.objectContaining({ type: "todo", id: first }),
    }]);
    expect((await scheduleOf(first)).orders.before).toEqual(
      [expect.objectContaining({ from: "series", later: expect.objectContaining({ id: second }) })]);
    db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(first);
    expect(afters(await scheduleOf(second))).toEqual([`after:done:${first}`]);
    // One of its repeat's orders is not this Todo's to change.
    const [entry] = (await scheduleOf(second)).orders.after;
    expect((await write(second, [{ do: "set_aside", order: entry.id }])).status).toBe(400);
  });
});

describe("an end the reader may not open", () => {
  async function hidden() {
    const [a, b] = [await secret(), await todo("Send")];
    await order(b, a);
    hide();
    return { a, b };
  }

  it("is null, and nothing of it is told", async () => {
    const { a, b } = await hidden();
    const reply = await scheduleOf(b);
    expect(reply.orders.after).toEqual([{ id: expect.stringMatching(/^ord_/), kind: "after", state: "counts", earlier: null }]);
    for (const word of ["zebrafish", a]) expect(JSON.stringify(reply)).not.toContain(word);
  });

  it("can still be set aside, counted and removed by the order's id", async () => {
    const { b } = await hidden();
    const [{ id }] = (await scheduleOf(b)).orders.after;
    for (const [what, left] of [["set_aside", ["after:set_aside:hidden"]], ["count", ["after:counts:hidden"]], ["remove", []]] as const) {
      expect(afters(await expectStatus(write(b, [{ do: what, order: id }]), 200)), what).toEqual(left);
    }
  });

  it("is named by no id that gives it away, a link's included, which can be set aside and replaced", async () => {
    const [a, b, c] = [await secret(), await todo("Send"), await todo("Draft")];
    await link(a, b);
    await write(b, undefined, { autoSchedule: true });
    hide();
    const reply = await scheduleOf(b);
    const [{ id }] = reply.orders.after;
    expect(id).toMatch(/^link:at:\d{4}-/);
    expect(JSON.stringify(reply)).not.toContain(a);
    // Its own Todo id names nothing to this reader, as one that was never there does not.
    for (const ref of [a, `link:${a}`]) expect((await write(b, [{ do: "set_aside", order: ref }])).status).toBe(400);
    expect((await write(b, [{ do: "remove", order: a }])).status).toBe(200);
    expect(afters(await expectStatus(write(b, [{ do: "set_aside", order: id }]), 200))).toEqual(["blocked_by:set_aside:hidden"]);
    expect(afters(await expectStatus(write(b, [{ do: "replace", order: id, earlier: c }]), 200)))
      .toEqual(["blocked_by:set_aside:hidden", `must_after:counts:${c}`]);
  });

  it("cannot be told apart from another link made in the same moment, so naming either is refused", async () => {
    const [a, d, b] = [await secret(), await secret("another"), await todo("Send")];
    await link(a, b);
    await link(d, b);
    db.prepare("UPDATE work_item_relations SET created_at = '2027-01-04T07:00:00.000Z'").run();
    hide();
    const listed = (await scheduleOf(b)).orders.after.map((entry: { id: string }) => entry.id);
    expect(listed).toEqual(["link:at:2027-01-04T07:00:00.000Z", "link:at:2027-01-04T07:00:00.000Z"]);
    const reply = await write(b, [{ do: "set_aside", order: listed[0] }]);
    expect(reply.status).toBe(400);
    expect(reply.body.error).toMatch(/not clear/);
    expect(db.prepare("SELECT COUNT(*) FROM calendar_links_set_aside").pluck().get()).toBe(0);
  });

  it("is left out of what comes before", async () => {
    const [a, b] = [await todo("Write"), await secret()];
    await order(b, a);
    await link(a, b);
    hide();
    expect((await scheduleOf(a)).orders.before).toEqual([]);
  });

  it("is answered on a write as an unknown id is", async () => {
    const [a, b] = [await secret(), await todo("Send")];
    hide();
    expect(code(await set(b, a))).toEqual(code(await set(b, "PLA-99999")));
  });

  it("is not named in a loop's refusal", async () => {
    const [a, b, c] = [await todo("Write"), await secret(), await todo("Send")];
    await order(b, a);
    await order(c, b);
    hide();
    const refused = await set(a, c);
    expect(refused.body.code).toBe("calendar_order_loop");
    expect(refused.body.error).toContain(`${a} Write → ${c} Send → a Todo you can't open → ${a} Write`);
  });

  it("leaves a withheld repeat saying nothing of orders", async () => {
    const run = await repeat("Run");
    const walk = await repeat("Walk", { board: "home", template: { title: "zebrafish walk" } });
    await repeatOrder(walk.id, run.id);
    hide();
    const listed = (await expectStatus(call("GET", "/api/calendar/series"), 200)).series;
    expect(listed.find((one: { id: string }) => one.id === walk.id).orders).toEqual(NONE);
    // And the other end names no repeat the reader cannot open.
    expect(listed.find((one: { id: string }) => one.id === run.id).orders.before).toEqual([]);
  });
});

describe("a session that reads a private title", () => {
  it("takes its board's mark, from a read, from a refusal and not from an end it is not given", async () => {
    const [a, b] = [await secret(), await todo("Send")];
    await order(b, a);
    makePrivate(db, "home");
    const outsider = session("route-worker");
    await scheduleOf(b, sessionHeaders(outsider));
    expect(boardsOfSession(db, outsider)).toEqual([]);
    grantEmployee(db, "home", "eng-dev");
    const reader = session("eng-dev");
    expect((await scheduleOf(b, sessionHeaders(reader))).orders.after[0].earlier).toMatchObject({ title: "zebrafish ledger" });
    expect(boardsOfSession(db, reader)).toEqual(["home"]);
  });

  it("takes it from a loop's refusal that names one", async () => {
    const [a, b] = [await secret(), await todo("Send")];
    await order(b, a);
    makePrivate(db, "home");
    grantEmployee(db, "home", "eng-dev");
    const reader = session("eng-dev");
    const current = await scheduleOf(a);
    const refused = await call("PATCH", `/api/work-items/${a}/schedule`,
      { expectedVersion: current.version, orders: [{ do: "set", earlier: b, kind: "after" }] }, sessionHeaders(reader));
    expect(refused.body.error).toContain("zebrafish ledger");
    expect(boardsOfSession(db, reader)).toEqual(["home"]);
  });

  it("takes it from a refusal where the gateway's token only names it, for a Todo and for a repeat", async () => {
    makePrivate(db, "home");
    const named = (id: string) => ({ [NAMED_SESSION_HEADER]: id });
    const [a, b, c] = [await todo("Write"), await secret(), await todo("Send")];
    await order(b, a);
    await order(c, b);
    const ofTodo = session("route-worker");
    // Read as nobody in particular first: a read that named the session would mark it, and hide a refusal that does not.
    const { version } = await scheduleOf(a);
    const refused = await call("PATCH", `/api/work-items/${a}/schedule`,
      { expectedVersion: version, orders: [{ do: "set", earlier: c, kind: "after" }] }, named(ofTodo));
    expect(refused.body.error).toContain("zebrafish ledger");
    expect(boardsOfSession(db, ofTodo)).toEqual(["home"]);

    const [run, walk, swim] = [await repeat("Run"), await repeat("Walk", { board: "home", template: { title: "zebrafish walk" } }), await repeat("Swim")];
    await repeatOrder(walk.id, run.id);
    await repeatOrder(swim.id, walk.id);
    const ofRepeat = session("route-worker");
    const loop = await patchRepeat(run.id, { orders: [{ do: "set", earlier: swim.id, kind: "after" }] }, named(ofRepeat));
    expect(loop.body.error).toContain("zebrafish walk");
    expect(boardsOfSession(db, ofRepeat)).toEqual(["home"]);
  });
});

describe("a session held to one department", () => {
  const own = (title: string) => todo(title, { department: "side-project" });
  const held = () => sessionHeaders(session("side-dev"));

  it("orders its department's Todos, and is told of no other's", async () => {
    const [a, b] = [await own("Mine"), await own("Also mine")];
    const headers = held();
    expect(afters(await expectStatus(write(b, [{ do: "set", earlier: a, kind: "after" }], {}, headers), 200))).toEqual([`after:counts:${a}`]);
    const other = await todo("walrus budget");
    await order(b, other);
    const reply = await scheduleOf(b, headers);
    expect(afters(reply)).toEqual([`after:counts:${a}`, "after:counts:hidden"]);
    for (const word of ["walrus", other]) expect(JSON.stringify(reply)).not.toContain(word);
    await order(await todo("walrus follow"), a);
    expect((await scheduleOf(a, headers)).orders.before.map((entry: { later: { id: string } }) => entry.later.id)).toEqual([b]);
  });

  it("is told an unknown id for another department's Todo or any repeat it names, and no name in a loop", async () => {
    const [a, b] = [await own("Mine"), await own("Also mine")];
    const other = await todo("walrus budget");
    const walk = await repeat("walrus walk", { board: "side-project" });
    const headers = held();
    const unknown = code(await write(b, [{ do: "set", earlier: "PLA-99999", kind: "after" }], {}, headers));
    expect((unknown as [number, { code: string }])[1].code).toBe("calendar_not_found");
    for (const earlier of [other, walk.id, walk.occurrences[0].todoId + "0"]) {
      expect(code(await write(b, [{ do: "set", earlier, kind: "after" }], {}, headers)), earlier).toEqual(unknown);
    }
    await order(b, other);
    await order(other, a);
    const refused = await write(a, [{ do: "set", earlier: b, kind: "after" }], {}, headers);
    expect(refused.body.code).toBe("calendar_order_loop");
    expect(refused.body.error).toContain("a Todo you can't open");
    for (const word of ["walrus", other]) expect(refused.body.error).not.toContain(word);
  });
});

describe("a repeat on a calendar the caller may not use", () => {
  it("is answered as an unknown one, and told as null where an order names it", async () => {
    const run = await repeat("Run");
    const walk = await repeat("walrus walk");
    await repeatOrder(run.id, walk.id);
    db.prepare("UPDATE calendar_series SET owner = ? WHERE id = ?").run(ana, walk.id);
    const listed = (await expectStatus(call("GET", "/api/calendar/series"), 200)).series;
    expect(listed[0].orders.after).toEqual([expect.objectContaining({ earlier: null })]);
    expect(JSON.stringify(listed)).not.toContain("walrus");
    const other = await repeat("Swim");
    const reply = await patchRepeat(other.id, { orders: [{ do: "set", earlier: walk.id, kind: "after" }] });
    expect(reply.status).toBe(404);
    const unknown = await call("POST", "/api/calendar/series", await repeatBody({ orders: [{ do: "set", earlier: "ser_nowhere", kind: "after" }] }));
    expect(reply.body).toEqual(unknown.body);
  });
});
