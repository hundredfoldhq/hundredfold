import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, expectStatus, startCalendar, stopCalendar } from "../../__tests__/placement-harness.js";
import { afters, clean, link, order, patchRepeat, repeat, repeatOrder, scheduleOf, set, todo, unlink, write } from "./harness.js";

/** Who has to wait for whom, and loops (FR-004, data-model.md). */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];

beforeAll(async () => ({ db } = await startCalendar()));
afterAll(stopCalendar);
beforeEach(() => clean(db));

const code = (reply: { status: number; body: { code?: string } }) => [reply.status, reply.body.code];
const LOOP = [409, "calendar_order_loop"];

describe("a loop", () => {
  it.each([
    ["after", "after"], ["after", "must_after"], ["must_after", "after"], ["must_after", "must_after"],
  ] as const)("through %s and %s is refused, and names what is in it", async (first, second) => {
    const [a, b] = [await todo("Write"), await todo("Send")];
    await order(b, a, first);
    const refused = await set(a, b, second);
    expect(code(refused)).toEqual(LOOP);
    expect(refused.body.error).toContain(`${a} Write → ${b} Send → ${a} Write`);
    expect(afters(await scheduleOf(a))).toEqual([]);
  });

  it.each(["after", "must_after"] as const)("through a link and %s is refused", async (kind) => {
    const [a, b] = [await todo("Write"), await todo("Send")];
    await link(a, b);
    expect(code(await set(a, b, kind))).toEqual(LOOP);
  });

  it.each(["after", "must_after"] as const)("through %s and a link added later keeps the link, set aside, and says so", async (kind) => {
    const [a, b] = [await todo("Write"), await todo("Send")];
    await order(b, a, kind);
    await expectStatus(write(a, undefined, { autoSchedule: true }), 200);
    await link(b, a);
    expect(afters(await scheduleOf(a))).toEqual([`blocked_by:loop:${b}`]);
    expect(afters(await scheduleOf(b))).toEqual([`${kind}:counts:${a}`]);
  });

  it("through all three at once is refused, and counts repeats as their days", async () => {
    const [walk, run] = [await repeat("Walk"), await repeat("Run")];
    const [day] = run.occurrences.map((one: { todoId: string }) => one.todoId);
    const [a, b] = [await todo("Pack"), await todo("Drive")];
    await link(a, b);
    await order(a, walk.occurrences[0].todoId, "must_after");
    await repeatOrder(run.id, b, "after");
    // Walk would wait for Run's day, which is Run, which waits for Drive, Pack and Walk's day.
    const refused = await patchRepeat(walk.id, { orders: [{ do: "set", earlier: day, kind: "after" }] });
    expect(code(refused)).toEqual(LOOP);
    expect(refused.body.error).toContain(`Walk → Run → ${b} Drive → ${a} Pack → Walk`);
  });

  it("is found through a sub-Todo: X after P, with P's sub-Todo after X", async () => {
    const [p, x] = [await todo("Trip"), await todo("Report")];
    const sub = await todo("Book", { parentId: p });
    await order(x, p);
    const refused = await set(sub, x);
    expect(code(refused)).toEqual(LOOP);
    expect(refused.body.error).toContain(`${sub} Book → ${x} Report → ${p} Trip → ${sub} Book`);
  });

  it("is not two sub-Todos of one Todo, nor two repeats under one", async () => {
    const parent = await todo("Trip");
    const [first, second] = [await todo("Book", { parentId: parent }), await todo("Pack", { parentId: parent })];
    await order(second, first);
    expect(afters(await scheduleOf(second))).toEqual([`after:counts:${first}`]);
    const [walk, run] = [await repeat("Walk", { parentId: parent }), await repeat("Run", { parentId: parent })];
    expect(afters((await repeatOrder(run.id, walk.id)).series)).toEqual([`after:counts:${walk.id}`]);
  });

  it("is not two links that cross between two parents", async () => {
    const [one, two] = [await todo("One"), await todo("Two")];
    const [a, b] = [await todo("A", { parentId: one }), await todo("B", { parentId: one })];
    const [c, d] = [await todo("C", { parentId: two }), await todo("D", { parentId: two })];
    await link(c, a);
    await link(b, d);
    expect(afters(await scheduleOf(a))).toEqual([`blocked_by:not_planned:${c}`]);
    for (const id of [a, d]) await expectStatus(write(id, undefined, { autoSchedule: true }), 200);
    expect(afters(await scheduleOf(a))).toEqual([`blocked_by:counts:${c}`]);
    expect(afters(await scheduleOf(d))).toEqual([`blocked_by:counts:${b}`]);
  });

  it("among links that exist sets the newest aside, and it counts again when another goes", async () => {
    const [parent, x] = [await todo("Trip"), await todo("Report", {})];
    const sub = await todo("Book", { parentId: parent });
    for (const id of [x, sub]) await expectStatus(write(id, undefined, { autoSchedule: true }), 200);
    await link(parent, x);
    await link(x, sub);
    expect(afters(await scheduleOf(x))).toEqual([`blocked_by:counts:${parent}`]);
    expect(afters(await scheduleOf(sub))).toEqual([`blocked_by:loop:${x}`]);
    await unlink(parent, x);
    expect(afters(await scheduleOf(sub))).toEqual([`blocked_by:counts:${x}`]);
  });

  it("sets aside a link between two days of one repeat", async () => {
    const walk = await repeat("Walk", { leadMin: 1440 });
    const [monday, tuesday] = walk.occurrences.map((one: { todoId: string }) => one.todoId);
    await link(monday, tuesday);
    expect(afters(await scheduleOf(tuesday))).toEqual([`blocked_by:loop:${monday}`]);
    expect(code(await set(tuesday, monday))).toEqual(LOOP);
  });

  it("is refused when a set-aside order is made to count again", async () => {
    const [a, b] = [await todo("Write"), await todo("Send")];
    const [made] = (await order(b, a)).orders.after;
    await expectStatus(write(b, [{ do: "set_aside", order: made.id }]), 200);
    await order(a, b);
    expect(code(await write(b, [{ do: "count", order: made.id }]))).toEqual(LOOP);
    expect(afters(await scheduleOf(b))).toEqual([`after:set_aside:${a}`]);
    expect((await call("GET", `/api/work-items/${a}/schedule`)).status).toBe(200);
  });
});
