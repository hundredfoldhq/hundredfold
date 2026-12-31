/**
 * A change to an earlier one repairs the calendar of whatever waits for it (specs/024-calendar-order, T024), and a change to
 * the orders or the links repairs the calendar of the later one.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, expectStatus, MONDAY, settle, startCalendar, stopCalendar } from "./placement-harness.js";
import { clean, close, link, order, patchRepeat, repeat, scheduleOf, todo, unlink, write } from "../orders/__tests__/harness.js";

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let harness: Harness;
let db: DatabaseType;
let ana: string;
let insertOrder: typeof import("../orders/rows.js").insertOrder;

beforeAll(async () => {
  harness = await startCalendar();
  db = harness.db;
  insertOrder = (await import("../orders/rows.js")).insertOrder;
  const { createUser } = await import("../../accounts/users.js");
  ana = `user:${createUser(db, { email: "ana@example.test", displayName: "Ana", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id}`;
  (await import("../store.js")).updateOwnerSettings(db, ana, { enabled: true }, harness.context.getConfig());
});

afterAll(stopCalendar);
beforeEach(() => {
  clean(db);
  vi.restoreAllMocks();
});

/** A row as it stands once an order across two calendars has been set. */
const across = (later: string, earlier: string, kind: "after" | "must_after" = "after") =>
  insertOrder(db, { later, earlier, kind }, { by: "@operator", at: new Date().toISOString() });

const onAna = async (title: string): Promise<string> => {
  const id = await todo(title);
  await expectStatus(write(id, undefined, { owner: ana, autoSchedule: true, estimateMin: 30 }), 200);
  return id;
};

/** The calendars a repair was asked for while `change` ran. */
async function repaired(change: () => Promise<unknown>): Promise<Set<string>> {
  await settle();
  const asked = vi.spyOn(harness.repair, "request");
  await change();
  await settle();
  const owners = new Set(asked.mock.calls.map(([owner]) => owner));
  asked.mockRestore();
  return owners;
}

async function waiting(): Promise<{ earlier: string; later: string }> {
  const earlier = await todo("Write");
  await expectStatus(write(earlier, undefined, { autoSchedule: true, estimateMin: 30 }), 200);
  const later = await onAna("Send");
  across(later, earlier);
  return { earlier, later };
}

describe("a change to the earlier one repairs the later one's calendar", () => {
  it.each<[string, (earlier: string) => Promise<unknown>]>([
    ["its status", (earlier) => close(earlier, "done")],
    ["its due date", async (earlier) => {
      const { workItem } = await expectStatus(call("GET", `/api/work-items/${earlier}`), 200);
      return expectStatus(call("PATCH", `/api/work-items/${earlier}`, { expectedVersion: workItem.version, dueAt: "2027-01-08T00:00:00.000Z" }), 200);
    }],
    ["a sub-Todo made under it", (earlier) => todo("Draft", { parentId: earlier })],
    ["its calendar", async (earlier) => expectStatus(write(earlier, undefined, { owner: ana }), 200)],
    ["its board", (earlier) => expectStatus(call("POST", `/api/work-items/${earlier}/department`, { department: "marketing", confirm: true }), 200)],
  ])("by %s", async (_, change) => {
    const { earlier } = await waiting();
    expect(await repaired(() => change(earlier))).toContain(ana);
  });

  it("by what is done to one of its sub-Todos", async () => {
    const { earlier } = await waiting();
    const sub = await todo("Draft", { parentId: earlier });
    expect(await repaired(() => close(sub, "done"))).toContain(ana);
  });

  it("through a Blocked by link, and by the link being added or removed", async () => {
    const earlier = await todo("Write");
    const later = await onAna("Send");
    expect(await repaired(() => link(earlier, later))).toContain(ana);
    expect(await repaired(() => close(earlier, "done"))).toContain(ana);
    expect(await repaired(() => unlink(earlier, later))).toContain(ana);
  });

  it("for a day of a repeat that another repeat waits for, and by the repeat itself", async () => {
    const walk = await repeat("Walk");
    const run = await repeat("Run");
    db.prepare("UPDATE calendar_series SET owner = ? WHERE id = ?").run(ana, run.id);
    across(run.id, walk.id);
    const today = db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = ?").pluck().get(walk.id, MONDAY) as string;
    expect(await repaired(() => close(today, "done"))).toContain(ana);
    expect(await repaired(() => expectStatus(patchRepeat(walk.id, { paused: true }), 200))).toContain(ana);
  });
});

describe("a change to the orders repairs the later one's calendar", () => {
  it("by an order added, set aside and removed", async () => {
    const [earlier, later] = [await todo("Write"), await todo("Send")];
    for (const id of [earlier, later]) await expectStatus(write(id, undefined, { autoSchedule: true, estimateMin: 30 }), 200);
    expect(await repaired(() => order(later, earlier))).toContain("@operator");
    const [set] = (await scheduleOf(later)).orders.after;
    expect(await repaired(() => expectStatus(write(later, [{ do: "set_aside", order: set.id }]), 200))).toContain("@operator");
    expect(await repaired(() => expectStatus(write(later, [{ do: "remove", order: set.id }]), 200))).toContain("@operator");
  });
});
