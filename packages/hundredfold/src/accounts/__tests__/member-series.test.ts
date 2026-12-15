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

describe("a member's list of what others changed", () => {
  interface Listed { entity: string; todoId?: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }
  const changesOf = async (member: Member) => (await h.as(member, "GET", "/api/calendar/changes?source=tool"));

  it("says who skipped one without a session's id, and shows a series only while they are on its board", async () => {
    const { commitChangeSet } = await import("../../calendar/changes.js");
    const { readSeries, skipByHand, writeSeries } = await import("../../calendar/series.js");
    const kay = await h.join("kay@example.test", "collaborator", "ops", "Kay");
    await h.as(kay, "PATCH", "/api/calendar/settings", { enabled: true });
    const { id, occurrences: [first] } = (await h.as(kay, "POST", "/api/calendar/series", series("ops"))).body.series;
    const session = "aaaaaaaa-0000-4000-8000-000000000000";
    const author = { actor: `session:${session}`, source: "tool" as const };
    expect(skipByHand(h.db, author, first.todoId).ok).toBe(true);
    commitChangeSet(h.db, `user:${kay.userId}`, author, (set) => writeSeries(h.db, set, { ...readSeries(h.db, id)!, template: { title: "walrus feed" } }));
    const shown = await changesOf(kay);
    expect(shown.text).not.toContain(session);
    expect((shown.body.changes as Listed[]).map(({ entity, todoId, after }) => [entity, todoId, after!.by ?? (after!.template as { title: string }).title])).toEqual([
      ["series", undefined, "walrus feed"], ["series", first.todoId, "agent"],
    ]);
    expect((await h.operator("DELETE", `/api/boards/ops/members/${kay.userId}`)).status).toBe(200);
    const after = await changesOf(kay);
    expect([after.status, after.text.includes("walrus")]).toEqual([200, false]);
    expect((after.body.changes as Listed[]).filter(({ before }) => before !== null)).toEqual([]);
  });
});

describe("a member who loses their role on the board", () => {
  const sweepAt = async (when: number) =>
    (await import("../../calendar/series.js")).sweepSeries(h.db, { calendar: { enabled: true, timeZone: "Europe/London" } }, when);
  const occurrences = (id: string) => h.db.prepare("SELECT COUNT(*) FROM calendar_occurrences WHERE series_id = ?").pluck().get(id) as number;
  const made = async (member: Member) =>
    (await h.as(member, "POST", "/api/calendar/series", series("ops", { kind: "must_do", template: { title: "Mulch" } }))).body.series.id as string;
  const inThreeDays = () => Date.now() + 3 * 24 * 60 * 60_000;

  it("has no more Todos made there once removed, and can still see, pause and delete the series", async () => {
    const ren = await h.join("ren@example.test", "collaborator", "ops", "Ren");
    await h.as(ren, "PATCH", "/api/calendar/settings", { enabled: true });
    const id = await made(ren);
    expect((await h.operator("DELETE", `/api/boards/ops/members/${ren.userId}`)).status).toBe(200);
    const before = occurrences(id);
    await sweepAt(inThreeDays());
    expect(occurrences(id)).toBe(before);
    const listed = (await h.as(ren, "GET", "/api/calendar/series")).body.series;
    expect(listed).toEqual([expect.objectContaining({ id, private: true, occurrences: [], problem: expect.objectContaining({ code: "board_unreadable" }) })]);
    expect((await h.as(ren, "PATCH", `/api/calendar/series/${id}`, { paused: true })).status).toBe(200);
    expect((await h.as(ren, "PATCH", `/api/calendar/series/${id}`, { board: "design", template: { title: "x" } })).status).toBe(404);
    expect((await h.as(ren, "DELETE", `/api/calendar/series/${id}?closeOpen=true`)).body).toMatchObject({ deleted: true, closed: 0, left: before });
  });

  it("has none made as a viewer either, and cannot close the open ones by deleting the series", async () => {
    const sol = await h.join("sol@example.test", "collaborator", "ops", "Sol");
    await h.as(sol, "PATCH", "/api/calendar/settings", { enabled: true });
    const id = await made(sol);
    h.db.prepare("UPDATE board_members SET role = 'viewer' WHERE user_id = ?").run(sol.userId);
    const before = occurrences(id);
    await sweepAt(inThreeDays());
    expect(occurrences(id)).toBe(before);
    expect((await h.as(sol, "GET", "/api/calendar/series")).body.series[0]).toMatchObject({ private: false, problem: { code: "board_read_only" } });
    expect((await h.as(sol, "DELETE", `/api/calendar/series/${id}?closeOpen=true`)).body).toMatchObject({ deleted: true, closed: 0, left: before });
  });

  it("has none made while their account is disabled, and again once it is not", async () => {
    const id = await made(mia);
    const before = occurrences(id);
    const setStatus = (status: string) => h.db.prepare("UPDATE users SET status = ? WHERE id = ?").run(status, mia.userId);
    setStatus("disabled");
    await sweepAt(inThreeDays());
    expect(occurrences(id)).toBe(before);
    setStatus("active");
    await sweepAt(inThreeDays());
    expect(occurrences(id)).toBeGreaterThan(before);
  });

  it("closes with the series only the Todos they may change, and says how many it left", async () => {
    const id = await made(mia);
    await sweepAt(inThreeDays());
    const open = h.db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start").pluck().all(id) as string[];
    h.db.prepare("UPDATE work_items SET department = 'design' WHERE id = ?").run(open[0]);
    expect((await h.as(mia, "DELETE", `/api/calendar/series/${id}?closeOpen=true`)).body).toMatchObject({ deleted: true, closed: open.length - 1, left: 1 });
    expect(open.map((todoId) => store.getWorkItem(todoId)!.status)).toEqual(["backlog", ...Array(open.length - 1).fill("cancelled")]);
  });
});

describe("with the calendar off", () => {
  it("answers a viewer's series write as every other calendar route does", async () => {
    const config = { enabled: false };
    const { runMemberCalendar } = await import("../member-calendar-routes.js");
    const status: number[] = [];
    const res = { writeHead: (code: number) => { status.push(code); return res; }, setHeader: () => res, end: () => res, on: () => res } as never;
    const url = new URL("http://localhost/api/calendar/series");
    await runMemberCalendar({
      req: { headers: {}, method: "POST" }, res, params: {}, principal: { userId: vic.userId },
      route: { method: "POST", pathname: url.pathname, url }, deps: { accounts: h.rt, home: h.home, getConfig: () => ({ calendar: config }) },
    } as never);
    expect(status).toEqual([404]);
  });
});
