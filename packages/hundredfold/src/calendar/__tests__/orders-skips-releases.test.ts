/**
 * Whose move a return is where no reopening released the day, but a change to an order or a repeat that still held it
 * (specs/024-calendar-order, T041; research R6). It is that of whoever made the change, and starts nothing their own would not.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, NOTHING, startSkips, TUESDAY, type Skips } from "./orders-skips-rig.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-order-releases-"));

vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: async () => ({ ok: true, dispatched: true, session: { id: "counted-only" } }) }));

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type Person = "operator" | "member";

let s: Skips;
beforeAll(async () => {
  s = await startSkips();
}, 60_000);
afterAll(async () => { await s.close(); });
beforeEach(async () => { await s.clean(); });

async function send(who: Person, method: Method, url: string, body?: Record<string, unknown>) {
  vi.setSystemTime(Date.now() + 1_000);
  return s.ok(who === "operator" ? s.h.operator(method, url, body) : s.h.as(s.mia, method, url, body));
}

const MUST_DO = { kind: "must_do" };

/**
 * `owner`'s "Practice" must come after their "Warm-up" and "Set up". A member skipped both of today's, and `opener` opened
 * "Warm-up" again: "Set up" alone still holds "Practice". `chained`, "Cool-down" must come after that one, and went with it.
 */
async function heldByOne(owner: Person = "member", { chained = false, opener = "operator" as Person } = {}) {
  const [a, b] = [await s.repeat("Warm-up", owner, MUST_DO), await s.repeat("Set up", owner, MUST_DO)];
  const later = await s.repeat("Practice", owner, MUST_DO);
  const last = chained ? await s.repeat("Cool-down", owner, MUST_DO) : undefined;
  for (const [after, earlier] of [[later, a], [later, b], ...(last ? [[last, later]] : [])]) {
    await send(owner, "PATCH", `/api/calendar/series/${after}`, { orders: [{ do: "set", earlier, kind: "must_after" }] });
  }
  await s.quiet();
  const [A, B, L] = [s.today(a), s.today(b), s.today(later)];
  for (const todoId of [A, B]) await s.skip("member", todoId);
  await s.quiet();
  await s.reopen(opener, A);
  await s.quiet();
  expect([A, B, L].map(s.statusOf)).toEqual(["backlog", "cancelled", "cancelled"]);
  s.forget();
  return { a, b, later, A, B, L, ...(last ? { C: s.today(last) } : {}) };
}

const orderOf = async (later: string, earlier: string): Promise<string> => {
  const { series } = await s.ok(s.h.as(s.mia, "GET", "/api/calendar/series"));
  const orders = series.find((one: { id: string }) => one.id === later).orders.after as Array<{ id: string; earlier: { id: string } }>;
  return orders.find((order) => order.earlier.id === earlier)!.id;
};

const lastMove = (todoId: string) => s.eventsOf(todoId).filter((event) => event.toStatus !== null).at(-1)!;
const member = () => `user:${s.mia.userId}`;

/** Every sweep that follows has run too, and changed nothing of it. */
async function returned(todoId: string): Promise<string | null> {
  await s.quiet();
  s.sweep();
  await s.quiet();
  expect(s.statusOf(todoId)).toBe("backlog");
  return lastMove(todoId).actor;
}

describe("a day released by a change, after somebody else opened an earlier one of it again", () => {
  const changes = {
    "removes the order": async ({ b, later }: { b: string; later: string }) =>
      send("member", "PATCH", `/api/calendar/series/${later}`, { orders: [{ do: "remove", order: await orderOf(later, b) }] }),
    "sets the order aside": async ({ b, later }: { b: string; later: string }) =>
      send("member", "PATCH", `/api/calendar/series/${later}`, { orders: [{ do: "set_aside", order: await orderOf(later, b) }] }),
    "deletes the earlier repeat": async ({ b }: { b: string }) => send("member", "DELETE", `/api/calendar/series/${b}`),
  };

  it.each(Object.keys(changes) as Array<keyof typeof changes>)("is the member's who %s, and sets off nothing", async (change) => {
    const held = await heldByOne();
    await changes[change](held);
    // At once, in the request itself.
    expect(s.statusOf(held.L)).toBe("backlog");
    expect(await returned(held.L)).toBe(member());
    expect(lastMove(held.L).detail).toMatchObject({ reason: "No Todo it must come after is skipped any more" });
    expect(s.setOff(held.L)).toEqual(NOTHING);
  });

  it("is the operator's where they make the change, and sets off what their own move would", async () => {
    const { b, L } = await heldByOne("operator");
    await send("operator", "DELETE", `/api/calendar/series/${b}`);
    expect(await returned(L)).toBe("@operator");
    expect(s.setOff(L)).toMatchObject({ automations: 1, boardHooks: 1 });
  });

  it("names the session of an agent that makes it", async () => {
    const { b, later, L } = await heldByOne("operator");
    const author = s.authorOf("agent");
    s.series.settleAround({ db: s.h.db, config: s.h.context.getConfig(), now: Date.now() }, later, author, () =>
      s.h.db.prepare("DELETE FROM calendar_orders WHERE later_id = ? AND earlier_id = ?").run(later, b));
    expect(await returned(L)).toBe("employee:alice");
    expect(lastMove(L).detail).toMatchObject({ actorSessionId: author.sessionId });
  });

  it("is passed on down a chain", async () => {
    const { b, L, C } = await heldByOne("member", { chained: true });
    expect(s.statusOf(C!)).toBe("cancelled");
    await send("member", "DELETE", `/api/calendar/series/${b}`);
    expect([L, C!].map(s.statusOf)).toEqual(["backlog", "backlog"]);
    expect(await returned(C!)).toBe(member());
    expect(s.setOff(C!)).toEqual(NOTHING);
  });

  it("is the operator's who chooses the quick fix that sets the repeat's orders aside", async () => {
    const { b, L, later } = await heldByOne("operator", { opener: "member" });
    vi.setSystemTime(new Date(at(TUESDAY, "08:00")));
    s.sweep();
    await s.quiet();
    const [next, setUp] = [later, b].map((id) => s.days(id).find(({ date }) => date === TUESDAY)!.todoId);
    // Tuesday's "Set up" has no time on the calendar, so Tuesday's "Practice" waits for it and will miss its deadline.
    const { version } = await send("operator", "GET", `/api/work-items/${setUp}/schedule`);
    await send("operator", "PATCH", `/api/work-items/${setUp}/schedule`, { autoSchedule: false, expectedVersion: version });
    await s.quiet();
    expect(s.statusOf(L)).toBe("cancelled");
    s.forget();
    const { fixes } = await send("operator", "GET", `/api/work-items/${next}/deadline-fixes`);
    const fix = (fixes as Array<{ kind: string; orderIds?: string[] }>).find(({ kind }) => kind === "set_aside_order")!;
    await send("operator", "POST", `/api/work-items/${next}/deadline-fixes`, { kind: "set_aside_order", orderIds: fix.orderIds });
    expect(s.statusOf(L)).toBe("backlog");
    expect(await returned(L)).toBe("@operator");
    expect(s.setOff(L)).toMatchObject({ automations: 1, boardHooks: 1 });
  });
});

describe("a day released while nobody looked", () => {
  it("is the member's on their own calendar, whoever opened an earlier one again", async () => {
    const { b, L } = await heldByOne();
    await send("member", "PATCH", "/api/calendar/settings", { enabled: false });
    await send("member", "DELETE", `/api/calendar/series/${b}`);
    expect(s.statusOf(L)).toBe("cancelled");
    await send("member", "PATCH", "/api/calendar/settings", { enabled: true });
    expect(await returned(L)).toBe(member());
    expect(s.setOff(L)).toEqual(NOTHING);
  });

  it("is not the operator's again because that earlier Todo is moved once more, as when it is done", async () => {
    const { b, A, L } = await heldByOne();
    await send("member", "PATCH", "/api/calendar/settings", { enabled: false });
    await send("member", "DELETE", `/api/calendar/series/${b}`);
    s.h.db.prepare("UPDATE calendar_owners SET enabled = 1 WHERE owner = ?").run(member());
    s.transition(A, "done", member(), { human: true });
    await s.quiet();
    expect(s.statusOf(L)).toBe("backlog");
    expect(lastMove(L).actor).toBe(member());
    expect(s.setOff(L)).toEqual(NOTHING);
  });

  /** B's repeat is deleted, or its Todo opened again, by the member while their calendar was off; it is on again and nothing has looked since. */
  const unseen = {
    "deleted the earlier repeat": async ({ b }: { b: string }) => send("member", "DELETE", `/api/calendar/series/${b}`),
    "opened the earlier one again": async ({ B }: { B: string }) => s.reopen("member", B),
  };

  const writes: Record<string, [Method, Record<string, unknown>?]> = { saves: ["PATCH", { template: { title: "Water the plants", estimateMin: 45 } }], deletes: ["DELETE"] };
  const cases = Object.keys(unseen).flatMap((released) => Object.keys(writes).map((write) => [released, write])) as Array<[keyof typeof unseen, string]>;

  it.each(cases)("is the member's who %s, though the operator %s a repeat of their own before anything looks", async (released, write) => {
    const other = await s.repeat("Water the plants");
    // "Cool-down" comes after the day released, and is released with it.
    const held = await heldByOne("member", { chained: true });
    await send("member", "PATCH", "/api/calendar/settings", { enabled: false });
    await unseen[released](held);
    await s.quiet();
    s.h.db.prepare("UPDATE calendar_owners SET enabled = 1 WHERE owner = ?").run(member());
    expect([held.L, held.C!].map(s.statusOf)).toEqual(["cancelled", "cancelled"]);
    s.forget();
    const [method, body] = writes[write]!;
    await send("operator", method, `/api/calendar/series/${other}`, body);
    for (const day of [held.L, held.C!]) {
      expect(await returned(day)).toBe(member());
      expect(s.setOff(day)).toMatchObject({ automations: 0, boardHooks: 0 });
    }
  });
});
