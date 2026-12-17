import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-reads-"));

/**
 * T101 (call C78), what is read. Two owner accounts who are different people, the first confirmed as the operator: the
 * other asks for every personal thing of the operator's and finds none, and the operator asks for the other's and finds none.
 * What each may do with the company is checked from the other side, below.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;
const UNKNOWN_TODO = "TST-99999";

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
}, 90_000);
afterAll(async () => { await h?.close(); });

const as = (who: "op" | "other", method: string, url: string, body?: unknown) => w.asOwner(h, who === "op" ? s.op : s.other, method, url, body);
const mentions = (value: unknown, word: string): boolean => JSON.stringify(value ?? null).includes(word);

describe("another owner account, once the operator's is confirmed, finds nothing personal to the operator", () => {
  it("in a list, a search, a page and a tree of Todos", async () => {
    const list = await as("other", "GET", "/api/work-items?limit=200");
    expect(list.status).toBe(200);
    expect(mentions(list.body, SECRET())).toBe(false);
    expect(mentions(list.body, "Shared roadmap")).toBe(true);
    expect(mentions(list.body, w.OTHER_SECRET)).toBe(true);
    expect(mentions((await as("other", "GET", `/api/work-items?text=${encodeURIComponent(SECRET())}&limit=50`)).body, SECRET())).toBe(false);
    // The search echoes what was asked, so what it found is read, and it is found by the operator as a control.
    const found = (who: "op" | "other") => as(who, "GET", `/api/search/global?q=${encodeURIComponent(SECRET())}`).then((reply) => reply.body.results);
    expect(mentions(await found("op"), SECRET())).toBe(true);
    expect(mentions(await found("other"), SECRET())).toBe(false);
    // The page answers as for a Todo that does not exist, and the tree likewise.
    const page = await as("other", "GET", `/api/work-items/${s.opTodo}`);
    const missing = await as("other", "GET", `/api/work-items/${UNKNOWN_TODO}`);
    expect([page.status, page.body?.error?.replace(s.opTodo, "<id>")]).toEqual([missing.status, missing.body?.error?.replace(UNKNOWN_TODO, "<id>")]);
    expect((await as("other", "GET", `/api/work-items/${s.opTodo}/tree`)).status).toBe((await as("other", "GET", `/api/work-items/${UNKNOWN_TODO}/tree`)).status);
    expect(mentions(page.body, SECRET())).toBe(false);
  });

  it("and the operator finds none of theirs, which works both ways", async () => {
    expect(mentions((await as("op", "GET", "/api/work-items?limit=200")).body, w.OTHER_SECRET)).toBe(false);
    expect((await as("op", "GET", `/api/work-items/${s.otherTodo}`)).status).toBe(404);
    expect(mentions((await as("op", "GET", "/api/work-items?limit=200")).body, SECRET())).toBe(true);
    expect((await as("op", "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
  });

  it("on the personal board route, which is each person's own", async () => {
    expect((await as("other", "GET", "/api/boards/personal")).body.department).toBe(s.otherBoard);
    expect((await as("op", "GET", "/api/boards/personal")).body.department).toBe(s.opBoard);
    expect(s.otherBoard).not.toBe(s.opBoard);
  });

  it("on the calendar page: the other owner reads their own by default, never the operator's, and the operator the reverse", async () => {
    await as("op", "PATCH", "/api/calendar/settings", { enabled: true });
    const busy = await as("op", "POST", "/api/calendar/busy", { title: "Dentist-Heron", start: "2027-01-04T12:00:00.000Z", end: "2027-01-04T13:00:00.000Z" });
    expect(busy.status, busy.text).toBe(201);
    const range = "from=2027-01-03&to=2027-01-10";
    expect(mentions((await as("op", "GET", `/api/calendar?${range}`)).body, "Dentist-Heron")).toBe(true);
    const theirs = await as("other", "GET", `/api/calendar?${range}`);
    expect(mentions(theirs.body, "Dentist-Heron")).toBe(false);
    const named = await as("other", "GET", `/api/calendar?${range}&owner=%40operator`);
    expect(named.status).toBe(403);
    expect(named.body).toMatchObject({ code: "calendar_owner_forbidden" });
    expect((await as("op", "GET", `/api/calendar?${range}&owner=${encodeURIComponent(s.other.slot)}`)).status).toBe(403);
    // Its Google events and its notices: the same.
    expect((await as("other", "GET", "/api/calendar/google/status?owner=%40operator")).status).toBe(403);
    expect(mentions((await as("other", "GET", "/api/calendar/notices/upcoming")).body, "Dentist-Heron")).toBe(false);
    expect((await as("other", "GET", "/api/calendar/changes?owner=%40operator")).status).toBe(403);
  });

  it("in a repeating Todo and its previews, which follow the one operator and nobody else", async () => {
    await as("op", "PATCH", "/api/calendar/settings", { enabled: true });
    const made = await as("op", "POST", "/api/calendar/series", {
      board: s.opBoard, template: { title: "Stretch-Heron", estimateMin: 30 }, rule: { freq: "daily", interval: 1 }, kind: "must_do",
    });
    expect(made.status, made.text).toBe(201);
    const id = made.body.series.id as string;
    const today = new Date().toISOString().slice(0, 10);
    const range = `from=${today}&to=${new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)}`;
    expect(mentions((await as("op", "GET", "/api/calendar/series")).body, "Stretch-Heron")).toBe(true);
    expect(mentions((await as("op", "GET", `/api/calendar?${range}`)).body, "Stretch-Heron")).toBe(true);
    // The other owner sees no repeat and no preview of it, names none, and changes none.
    expect(mentions((await as("other", "GET", "/api/calendar/series")).body, "Stretch-Heron")).toBe(false);
    expect(mentions((await as("other", "GET", `/api/calendar?${range}`)).body, "Stretch-Heron")).toBe(false);
    expect((await as("other", "GET", "/api/calendar/series?owner=%40operator")).status).toBe(403);
    expect((await as("other", "POST", "/api/calendar/series", {
      owner: "@operator", board: s.opBoard, template: { title: "Take-over" }, rule: { freq: "daily", interval: 1 }, kind: "must_do",
    })).status).toBe(403);
    expect([403, 404]).toContain((await as("other", "PATCH", `/api/calendar/series/${id}`, { paused: true })).status);
    expect([403, 404]).toContain((await as("other", "DELETE", `/api/calendar/series/${id}`)).status);
    expect(mentions((await as("op", "GET", "/api/calendar/series")).body, "Stretch-Heron")).toBe(true);
  });

  it("in a scheduler run's chat and in a chat that read the operator's board", async () => {
    for (const id of [s.opRun, s.opChat]) {
      const real = await as("other", "GET", `/api/sessions/${id}`);
      const missing = await as("other", "GET", "/api/sessions/00000000-0000-4000-8000-0000000000aa");
      expect(real.status).toBe(404);
      expect(JSON.stringify(real.body).replace(id, "<id>")).toBe(JSON.stringify(missing.body).replace("00000000-0000-4000-8000-0000000000aa", "<id>"));
      expect((await as("op", "GET", `/api/sessions/${id}`)).status).toBe(200);
    }
    // A chat that read nothing private is open to every owner, as now.
    expect((await as("other", "GET", `/api/sessions/${s.openChat}`)).status).toBe(200);
    // And the operator may not read the other owner's chat.
    expect((await as("op", "GET", `/api/sessions/${s.otherChat}`)).status).toBe(404);
  });

  it("in lists of chats", async () => {
    const list = (await as("other", "GET", "/api/sessions?limit=200")).body;
    const ids = (Array.isArray(list) ? list : list.sessions ?? []).map((row: { id: string }) => row.id);
    expect(ids).not.toContain(s.opChat);
    expect(ids).not.toContain(s.opRun);
    expect(ids).toContain(s.otherChat);
    expect(ids).toContain(s.openChat);
  });
});

// The operator's secret title, read here so the tests above stay one line each.
function SECRET(): string {
  return "Heron-merger-plan";
}
