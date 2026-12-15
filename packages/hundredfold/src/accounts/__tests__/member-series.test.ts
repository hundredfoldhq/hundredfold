import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-series-"));

/** A board member's repeating Todos, through the member gate: their own calendar, on boards their role lets them write. */

let h: BoardHarness;
let mia: Member;
let vic: Member;
let store: typeof import("../../work-items/store.js");

const rule = { freq: "daily", interval: 1 };
const series = (board: string, extra: Record<string, unknown> = {}) =>
  ({ board, template: { title: "Water the plants", estimateMin: 15 }, rule, kind: "skippable", leadMin: 0, ...extra });

beforeAll(async () => {
  h = await (await import("./board-harness.js")).startBoardHarness({ calendar: { enabled: true, timeZone: "Europe/London" } });
  store = await import("../../work-items/store.js");
  mia = await h.join("mia@example.test", "collaborator", "ops", "Mia");
  vic = await h.join("vic@example.test", "viewer", "ops", "Vic");
  for (const member of [mia, vic]) expect((await h.as(member, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
}, 60_000);
afterAll(async () => { await h.close(); });

describe("a member's repeating Todos", () => {
  it("lets a collaborator repeat a Todo on their board, on their own calendar, made for them", async () => {
    const reply = await h.as(mia, "POST", "/api/calendar/series", series("ops"));
    expect(reply.status, reply.text).toBe(201);
    expect(reply.body.series).toMatchObject({ owner: `user:${mia.userId}`, board: "ops", kind: "skippable" });
    const [occurrence] = reply.body.series.occurrences;
    const todo = store.getWorkItem(occurrence.todoId)!;
    expect(todo).toMatchObject({ department: "ops", title: "Water the plants" });
    expect(todo.humanAssignee).toBe(`user:${mia.userId}`);
    expect((await h.as(mia, "GET", "/api/calendar/series")).body.series).toHaveLength(1);
  });

  it("refuses a viewer, and a board nobody gave them, and never lets a member name another calendar", async () => {
    expect((await h.as(vic, "POST", "/api/calendar/series", series("ops"))).status).toBe(403);
    expect((await h.as(mia, "POST", "/api/calendar/series", series("design"))).status).toBe(404);
    expect((await h.as(mia, "POST", "/api/calendar/series", { ...series("ops"), owner: "@operator" })).status).toBe(403);
    expect((await h.as(mia, "GET", "/api/calendar/series?owner=@operator")).status).toBe(403);
    expect((await h.as(mia, "POST", "/api/calendar/series", series("ops", { template: { title: "x", assignee: "route-worker" } }))).status).toBe(400);
  });

  it("keeps one member's series from another, and refuses a viewer's change to or skip of the collaborator's", async () => {
    const made = (await h.as(mia, "POST", "/api/calendar/series", series("ops", { template: { title: "Stretch" } }))).body.series;
    expect((await h.as(vic, "GET", "/api/calendar/series")).body.series).toEqual([]);
    expect((await h.as(vic, "PATCH", `/api/calendar/series/${made.id}`, { paused: true })).status).toBe(403);
    expect((await h.as(vic, "DELETE", `/api/calendar/series/${made.id}`)).status).toBe(403);
    expect((await h.as(vic, "POST", `/api/calendar/occurrences/${made.occurrences[0].todoId}/skip`, {})).status).toBe(403);
    expect((await h.as(mia, "PATCH", `/api/calendar/series/${made.id}`, { paused: true })).status).toBe(200);
    expect((await h.as(mia, "PATCH", `/api/calendar/series/${made.id}`, { board: "design" })).status).toBe(404);
    expect((await h.as(mia, "POST", `/api/calendar/occurrences/${made.occurrences[0].todoId}/skip`, {})).status).toBe(200);
  });
});
