import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle, startCalendar, stopCalendar } from "./placement-harness.js";

/** The at-risk list changing (FR-054): told once for the Todos that entered or left it when a calendar was placed. */

let db: import("better-sqlite3").Database;
let repair: Awaited<ReturnType<typeof startCalendar>>["repair"];
let changes: typeof import("../changes.js");
const heard: Array<{ owner: string; moves: Array<{ todoId: string; from: string | null; to: string | null }> }> = [];
let stopHearing: () => void;

beforeAll(async () => {
  ({ db, repair } = await startCalendar());
  changes = await import("../changes.js");
  stopHearing = changes.onDeadlineChanges((owner, moves) => void heard.push({ owner, moves }));
}, 60_000);
afterAll(async () => {
  stopHearing?.();
  await stopCalendar();
});
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  heard.length = 0;
});

/** Ten hours of work due at the end of a Monday whose Work hours hold eight and a half. */
const tooMuch = () => planned("too much", { estimateMin: 600 }, { dueAt: at(MONDAY, "18:00") });

describe("the at-risk list", () => {
  it("is told when a Todo enters it, when it leaves it, and not when the calendar is placed again as it was", async () => {
    const id = await tooMuch();
    await settle();
    expect(heard).toEqual([{ owner: "@operator", moves: [{ todoId: id, from: null, to: "will_miss" }] }]);
    heard.length = 0;
    repair.run("@operator");
    expect(heard).toEqual([]);
    const current = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
    await expectStatus(call("PATCH", `/api/work-items/${id}`, { expectedVersion: current.version, dueAt: at("2027-01-08", "18:00") }), 200);
    await settle();
    expect(heard).toEqual([{ owner: "@operator", moves: [{ todoId: id, from: "will_miss", to: null }] }]);
  });
});
