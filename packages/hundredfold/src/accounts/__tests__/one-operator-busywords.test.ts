import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-busywords-"));

/**
 * T101 (call C78) for the words of a calendar's busy time: the note on blocked time and the title of a Fixed event are
 * the operator's own once an account is confirmed. Another owner is told neither, on any route that reads or changes
 * the calendar (the calendar tools the agents use call these same routes).
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;
const NOTE = "Note-Heron-biopsy";
const TITLE = "Title-Heron-interview";
const RANGE = "from=2027-01-03&to=2027-01-10";
let blockId = "";
let eventId = "";

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
  await as("op", "PATCH", "/api/calendar/settings", { enabled: true });
  const block = await as("op", "POST", "/api/calendar/busy", { kind: "block", note: NOTE, start: "2027-01-04T12:00:00.000Z", end: "2027-01-04T13:00:00.000Z" });
  expect(block.status, block.text).toBe(201);
  blockId = block.body.busy.id;
  const event = await as("op", "POST", "/api/calendar/busy", { kind: "event", title: TITLE, start: "2027-01-05T12:00:00.000Z", end: "2027-01-05T13:00:00.000Z" });
  expect(event.status, event.text).toBe(201);
  eventId = event.body.busy.id;
}, 90_000);
afterAll(async () => { await h?.close(); });

const as = (who: "op" | "other", method: string, url: string, body?: unknown) => w.asOwner(h, who === "op" ? s.op : s.other, method, url, body);
const mentions = (value: unknown, ...words: string[]): boolean => words.some((word) => JSON.stringify(value ?? null).includes(word));

describe("the note on blocked time and the title of a Fixed event, once the operator is confirmed", () => {
  it("are the operator's to read, in the calendar", async () => {
    const view = (await as("op", "GET", `/api/calendar?${RANGE}`)).body;
    expect(mentions(view, NOTE)).toBe(true);
    expect(mentions(view, TITLE)).toBe(true);
  });

  it("are told to no other owner, by the calendar, its changes, its notices or any route that names the operator's", async () => {
    for (const url of [`/api/calendar?${RANGE}`, "/api/calendar/changes", "/api/calendar/notices/upcoming", "/api/calendar/series", "/api/calendar/settings"]) {
      expect(mentions((await as("other", "GET", url)).body, NOTE, TITLE), url).toBe(false);
    }
    for (const url of [`/api/calendar?${RANGE}&owner=%40operator`, "/api/calendar/changes?owner=%40operator", "/api/calendar/google/status?owner=%40operator"]) {
      const reply = await as("other", "GET", url);
      expect(reply.status, url).toBe(403);
      expect(mentions(reply.body, NOTE, TITLE), url).toBe(false);
    }
  });

  it("cannot be read, changed or taken away by another owner by the block's or the event's id, and the operator still can", async () => {
    for (const id of [blockId, eventId]) {
      for (const [method, body] of [["PATCH", { note: "mine now", title: "mine now" }], ["DELETE", undefined]] as const) {
        const reply = await as("other", method, `/api/calendar/busy/${id}`, body);
        expect([403, 404], `${method} ${id}`).toContain(reply.status);
        expect(mentions(reply.body, NOTE, TITLE), `${method} ${id}`).toBe(false);
      }
      // A write for the operator's calendar that names it.
      const named = await as("other", "POST", "/api/calendar/busy", { owner: "@operator", kind: "block", note: "mine now", start: "2027-01-06T12:00:00.000Z", end: "2027-01-06T13:00:00.000Z" });
      expect(named.status).toBe(403);
    }
    const after = (await as("op", "GET", `/api/calendar?${RANGE}`)).body;
    expect(mentions(after, NOTE)).toBe(true);
    expect(mentions(after, TITLE)).toBe(true);
    expect(mentions(after, "mine now")).toBe(false);
    expect((await as("op", "PATCH", `/api/calendar/busy/${blockId}`, { note: NOTE })).status).toBe(200);
  });

  it("and a browser with no account is told neither", async () => {
    const cookie = await w.pairBrowser(h);
    for (const url of [`/api/calendar?${RANGE}`, "/api/calendar/changes", "/api/calendar/notices/upcoming"]) {
      const reply = await h.request("GET", url, { cookie });
      expect(mentions(reply.body, NOTE, TITLE), url).toBe(false);
    }
  });
});
