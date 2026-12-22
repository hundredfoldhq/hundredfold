import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, call, emptyCalendar, expectStatus, planned, readCalendar, sent, settle, startCalendar, stopCalendar,
} from "./placement-harness.js";

/** "Free" on a repeating busy block gives back one occurrence and leaves the rest of the series. */

let db: import("better-sqlite3").Database;

beforeAll(async () => {
  ({ db } = await startCalendar());
});
afterAll(stopCalendar);
beforeEach(() => {
  emptyCalendar(db);
  vi.setSystemTime(new Date(at("2027-01-04", "08:00")));
  sent.length = 0;
});

interface Fix { kind: string; busyId?: string; title?: string; date?: string }

const busy = async (start: string, end: string, body: Record<string, unknown> = {}): Promise<string> =>
  (await expectStatus(call("POST", "/api/calendar/busy", { title: "Lunch", start, end, repeat: { freq: "weekly" }, ...body }), 201)).busy.id;
const fixesOf = async (id: string): Promise<Fix[]> => (await expectStatus(call("GET", `/api/work-items/${id}/deadline-fixes`), 200)).fixes;
const freeOf = async (id: string): Promise<Fix[]> => (await fixesOf(id)).filter((fix) => fix.kind === "free_block");
const free = (todoId: string, body: Record<string, unknown>) => call("POST", `/api/work-items/${todoId}/deadline-fixes`, { kind: "free_block", ...body });
const starts = async (from: string, to: string): Promise<string[]> =>
  ((await readCalendar(from, to)).busy as { start: string }[]).map((row) => row.start.slice(0, 16));
const storedRepeat = (id: string): string => db.prepare("SELECT repeat FROM calendar_busy_blocks WHERE id = ?").pluck().get(id) as string;
const tooMuch = (estimateMin: number, due: string): Promise<string> => planned("report", { estimateMin }, { dueAt: due });

/** Every Monday, the whole of the Work hours. Ten hours due at the end of Tuesday do not fit until Monday is given back. */
const mondays = () => busy(at("2027-01-04", "09:00"), at("2027-01-04", "17:30"));
const overTwoDays = () => tooMuch(600, at("2027-01-05", "17:30"));

describe("freeing a repeating busy block", () => {
  it("frees the one day in the way, names it, and keeps the other weeks", async () => {
    const block = await mondays();
    const id = await overTwoDays();
    expect(await freeOf(id)).toEqual([expect.objectContaining({ busyId: block, title: "Lunch", date: "2027-01-04" })]);

    await expectStatus(free(id, { busyId: block, date: "2027-01-04" }), 200);
    expect(await starts("2027-01-04", "2027-01-31")).toEqual(["2027-01-11T09:00", "2027-01-18T09:00", "2027-01-25T09:00"]);
    expect(JSON.parse(storedRepeat(block))).toEqual({ freq: "weekly", interval: 1, except: ["2027-01-04"] });
  });

  it("frees a block that crosses midnight by the day it starts", async () => {
    const block = await busy(at("2027-01-04", "22:00"), at("2027-01-05", "12:00"));
    const id = await tooMuch(900, at("2027-01-05", "17:30"));
    expect(await freeOf(id)).toEqual([expect.objectContaining({ busyId: block, date: "2027-01-04" })]);

    await expectStatus(free(id, { busyId: block, date: "2027-01-04" }), 200);
    expect(await starts("2027-01-04", "2027-01-19")).toEqual(["2027-01-11T22:00", "2027-01-18T22:00"]);
  });

  it("frees a day after the clocks have changed, and the others keep their local time", async () => {
    // Mondays 10:00-17:30 in London: 10:00Z before 28 March 2027, 09:00Z after it.
    const block = await busy(at("2027-03-22", "10:00"), at("2027-03-22", "17:30"));
    vi.setSystemTime(new Date(at("2027-03-29", "07:00")));
    const id = await tooMuch(600, at("2027-03-30", "16:30"));
    expect(await freeOf(id)).toEqual([expect.objectContaining({ busyId: block, date: "2027-03-29" })]);

    await expectStatus(free(id, { busyId: block, date: "2027-03-29" }), 200);
    expect(await starts("2027-03-22", "2027-04-12")).toEqual(["2027-03-22T10:00", "2027-04-05T09:00", "2027-04-12T09:00"]);
  });

  it("is put back exactly as it was by undoing the change", async () => {
    const block = await mondays();
    const id = await overTwoDays();
    const before = storedRepeat(block);
    await expectStatus(free(id, { busyId: block, date: "2027-01-04" }), 200);
    const change = db.prepare("SELECT id FROM calendar_changes WHERE entity = 'busy' AND entity_id = ? ORDER BY rowid DESC").pluck().get(block);

    await expectStatus(call("POST", `/api/calendar/changes/${change}/undo`, {}), 200);
    expect(storedRepeat(block)).toBe(before);
    expect(await starts("2027-01-04", "2027-01-11")).toEqual(["2027-01-04T09:00", "2027-01-11T09:00"]);
  });

  it("refuses a fix that no longer says what it would do, and changes nothing", async () => {
    const block = await mondays();
    const once = await busy(at("2027-01-05", "09:00"), at("2027-01-05", "10:00"), { repeat: null });
    const id = await overTwoDays();
    const before = storedRepeat(block);
    // A repeating block with no day named, a day it does not fall on, and a one-off with one.
    for (const body of [{ busyId: block }, { busyId: block, date: "2027-01-05" }, { busyId: once, date: "2027-01-05" }]) {
      expect((await free(id, body)).body.code).toBe("calendar_fix_not_offered");
    }
    await expectStatus(free(id, { busyId: block, date: "2027-01-04" }), 200);
    expect((await free(id, { busyId: block, date: "2027-01-04" })).status).toBe(409);
    expect(await starts("2027-01-04", "2027-01-11")).toEqual(["2027-01-05T09:00", "2027-01-11T09:00"]);
    expect(storedRepeat(block)).not.toBe(before);
  });

  it("stays freed when the series is changed, until the days are given back", async () => {
    const block = await mondays();
    const id = await overTwoDays();
    await expectStatus(free(id, { busyId: block, date: "2027-01-04" }), 200);
    const patch = (repeat: Record<string, unknown>) => expectStatus(call("PATCH", `/api/calendar/busy/${block}`, { repeat }), 200);

    await patch({ freq: "weekly", until: "2027-01-11" });
    expect(await starts("2027-01-04", "2027-01-31")).toEqual(["2027-01-11T09:00"]);
    await patch({ freq: "weekly", except: [] });
    expect(await starts("2027-01-04", "2027-01-11")).toEqual(["2027-01-04T09:00", "2027-01-11T09:00"]);
    expect((await call("PATCH", `/api/calendar/busy/${block}`, { repeat: { freq: "weekly", except: ["monday"] } })).status).toBe(400);
  });

  it("names the day in the warning sent to the operator", async () => {
    await mondays();
    await overTwoDays();
    await settle();
    expect(sent.join("\n")).toContain("free “Lunch” on Mon 4 Jan only");
  });
});
