/**
 * What docs/calendar-planning.md says of a later repeat's skipped day that no other test holds it to (FR-031, FR-032).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startSkips, type Skips } from "./orders-skips-rig.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-order-guide-"));

vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: async () => ({ ok: true, dispatched: true, session: { id: "counted-only" } }) }));

let s: Skips;
beforeAll(async () => {
  s = await startSkips();
}, 60_000);
afterAll(async () => { await s.close(); });
beforeEach(async () => { await s.clean(); });

/** "Practice" must come after "Warm-up", today's Todo of each made. */
async function pair() {
  const earlier = await s.repeat("Warm-up");
  const later = await s.repeat("Practice");
  await s.order(later, earlier);
  await s.quiet();
  return { later, E: s.today(earlier), L: s.today(later) };
}

async function patch(seriesId: string, body: Record<string, unknown>): Promise<void> {
  vi.setSystemTime(Date.now() + 1_000);
  await s.ok(s.h.operator("PATCH", `/api/calendar/series/${seriesId}`, body));
  await s.quiet();
}

async function skipAndSettle(todoId: string): Promise<void> {
  await s.skip("operator", todoId);
  await s.quiet();
  s.sweep();
}

describe("a skipped day, as the guide tells it", () => {
  it("stays open while its repeat is paused, and is skipped once the repeat is resumed", async () => {
    const { later, E, L } = await pair();
    await patch(later, { paused: true });
    await skipAndSettle(E);
    expect(s.statusOf(L)).toBe("backlog");

    await patch(later, { paused: false });
    expect(s.statusOf(L)).toBe("cancelled");
  });

  it("stays open while it has open sub-Todos, and is skipped once they are closed", async () => {
    const { E, L } = await pair();
    const part = s.store.createWorkItem({ title: "Part", parentId: L });
    await skipAndSettle(E);
    expect(s.statusOf(L)).toBe("backlog");

    await s.ok(s.h.operator("PUT", `/api/work-items/${part.id}/status`, { status: "cancelled" }));
    await s.quiet();
    s.sweep();
    expect(s.statusOf(L)).toBe("cancelled");
  });

  it.each(["remove", "set_aside"])("is not brought back by the order alone when it is %sd, and stays open once opened by hand", async (op) => {
    const { later, E, L } = await pair();
    await skipAndSettle(E);
    expect(s.statusOf(L)).toBe("cancelled");
    const { series } = await s.ok(s.h.operator("GET", "/api/calendar/series"));
    const order = series.find((row: { id: string }) => row.id === later).orders.after[0].id;

    await patch(later, { orders: [{ do: op, order }] });
    s.sweep();
    expect(s.statusOf(L)).toBe("cancelled");

    await s.reopen("operator", L);
    await s.quiet();
    s.sweep();
    expect(s.statusOf(L)).toBe("backlog");
  });
});
