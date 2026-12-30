/**
 * What "Blocked by" links already there do on the day orders arrive (specs/024-calendar-order, T025; FR-037, FR-038 and A2):
 * one cancelled before holds nothing, and a Todo that loses its time to an open one is warned of like any other deadline.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, blocksOf, MONDAY, planned, sent, settle, spans, startCalendar, stopCalendar } from "./placement-harness.js";
import { clean, close, link, tick, todo } from "../orders/__tests__/harness.js";

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let harness: Harness;
let db: DatabaseType;
let schema: typeof import("../orders/schema.js");

beforeAll(async () => {
  harness = await startCalendar();
  db = harness.db;
  schema = await import("../orders/schema.js");
});

afterAll(stopCalendar);
beforeEach(async () => {
  await settle();
  clean(db);
  sent.length = 0;
});

/** As a database is when the gateway first boots with orders: the moment is written down then, after all that was done before. */
function upgrade(): void {
  tick();
  db.prepare("DELETE FROM meta WHERE key = ?").run(schema.ORDERS_SINCE_MARKER);
  schema.markOrdersSince(db, new Date());
}

const repair = () => harness.repair.run("@operator");
const scheduled = (title: string, extra: Record<string, unknown> = {}) => planned(title, { estimateMin: 30 }, extra);

describe("links that were there before", () => {
  it("leave a Todo where it is when its blocker was cancelled before", async () => {
    const [write, send] = [await scheduled("Write"), await scheduled("Send")];
    await link(write, send);
    await close(write, "cancelled");
    upgrade();
    repair();
    const before = spans(await blocksOf(send));
    expect(before).toHaveLength(1);
    repair();
    expect(spans(await blocksOf(send))).toEqual(before);
  });

  it("warn of a Todo that loses its time and has a due date", async () => {
    const write = await todo("Write");
    const send = await scheduled("Send", { dueAt: at(MONDAY, "17:00") });
    repair();
    await settle();
    expect(await blocksOf(send)).toHaveLength(1);
    sent.length = 0;
    await link(write, send);
    upgrade();
    repair();
    await settle();
    expect(await blocksOf(send)).toEqual([]);
    expect(sent.join("\n")).toContain("Deadline will be missed");
    expect(sent.join("\n")).toContain(send);
  });

  it("tell of 25 such Todos in two messages, each once", async () => {
    const write = await todo("Write");
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) ids.push(await scheduled(`Send ${i}`, { dueAt: at("2027-01-08", "17:00") }));
    repair();
    await settle();
    sent.length = 0;
    for (const id of ids) await link(write, id);
    upgrade();
    for (let i = 0; i < 3; i++) {
      repair();
      await settle();
    }
    expect(sent).toHaveLength(2);
    const named = ids.map((id) => sent.filter((message) => new RegExp(`: ${id} `).test(message)).length);
    expect(named).toEqual(ids.map(() => 1));
  });
});
