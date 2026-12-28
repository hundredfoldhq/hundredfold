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

  it("lets a collaborator repeat under a Todo of their board, and refuses a viewer, and a Todo of a board they are not on", async () => {
    const own = store.createWorkItem({ title: "Garden", department: "ops" });
    const elsewhere = store.createWorkItem({ title: "Design review", department: "design" });
    const made = await h.as(mia, "POST", "/api/calendar/series", { ...series("ops"), board: undefined, parentId: own.id });
    expect(made.status, made.text).toBe(201);
    expect(made.body.series).toMatchObject({ parentId: own.id, board: "ops" });
    expect(store.getWorkItem(made.body.series.occurrences[0].todoId)).toMatchObject({ parentId: own.id, department: "ops" });
    // Unknown to them, as the Todo's own page is.
    expect((await h.as(mia, "POST", "/api/calendar/series", { ...series("ops"), board: undefined, parentId: elsewhere.id })).status).toBe(404);
    expect((await h.as(vic, "POST", "/api/calendar/series", { ...series("ops"), board: undefined, parentId: own.id })).status).toBe(403);
  });

  it("stops a member's repeat under a Todo once they lose the board, and says why", async () => {
    const kim = await h.join("kim@example.test", "collaborator", "ops", "Kim");
    await h.as(kim, "PATCH", "/api/calendar/settings", { enabled: true });
    const own = store.createWorkItem({ title: "Orchard", department: "ops" });
    const id = (await h.as(kim, "POST", "/api/calendar/series", { ...series("ops"), board: undefined, parentId: own.id })).body.series.id as string;
    expect((await h.operator("DELETE", `/api/boards/ops/members/${kim.userId}`)).status).toBe(200);
    const { readSeries, seriesView } = await import("../../calendar/series.js");
    const config = { calendar: { enabled: true, timeZone: "Europe/London" } };
    expect(seriesView(h.db, readSeries(h.db, id)!, config, Date.now()).problem).toMatchObject({ code: "parent_unreadable" });
    const before = h.db.prepare("SELECT COUNT(*) FROM calendar_occurrences WHERE series_id = ?").pluck().get(id);
    // Only this repeat is swept, so what the other tests made is not skipped under them.
    (await import("../../calendar/series.js")).sweepOneSeries({ db: h.db, config, now: Date.now() + 3 * 24 * 60 * 60_000 }, id);
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_occurrences WHERE series_id = ?").pluck().get(id)).toBe(before);
  });

  it("moves a repeat under a Todo of theirs that went to another board, as the editor saves one it was told nothing of", async () => {
    const lee = await h.join("lee@example.test", "collaborator", "ops", "Lee");
    await h.as(lee, "PATCH", "/api/calendar/settings", { enabled: true });
    const parent = (await h.as(lee, "POST", "/api/member/boards/ops/todos", { title: "Greenhouse" })).body.workItem.id as string;
    const made = (await h.as(lee, "POST", "/api/calendar/series", { ...series("ops"), board: undefined, parentId: parent })).body.series;
    const expectedVersion = store.getWorkItem(parent)!.version;
    expect((await h.operator("PATCH", `/api/work-items/${parent}`, { department: "design", expectedVersion })).status).toBe(200);
    const [listed] = (await h.as(lee, "GET", "/api/calendar/series")).body.series;
    expect(listed).toMatchObject({ private: true, parentId: null, template: { title: "" } });

    // The editor's body: what it was answered back, the board chosen and a new title. It names no parent, having been given none.
    const { rule: kept, fixedTime, kind, startsOn, endsOn, paused } = listed;
    const reply = await h.as(lee, "PATCH", `/api/calendar/series/${made.id}`, {
      board: "ops", template: { title: "Water the seedlings", estimateMin: null }, rule: kept, fixedTime, kind, startsOn, endsOn, paused,
    });

    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.series).toMatchObject({ board: "ops", parentId: null, private: false, problem: null, template: { title: "Water the seedlings" } });
    expect(reply.text).not.toContain("design");
  });

  it("moves such a repeat into the project it is saved with", async () => {
    const { createProject } = await import("../../work-items/projects.js");
    createProject({ department: "ops", name: "Allotment", createdBy: "@operator" });
    const ari = await h.join("ari@example.test", "collaborator", "ops", "Ari");
    await h.as(ari, "PATCH", "/api/calendar/settings", { enabled: true });
    const parent = (await h.as(ari, "POST", "/api/member/boards/ops/todos", { title: "Shed" })).body.workItem.id as string;
    const made = (await h.as(ari, "POST", "/api/calendar/series", { ...series("ops"), board: undefined, parentId: parent })).body.series;
    const expectedVersion = store.getWorkItem(parent)!.version;
    expect((await h.operator("PATCH", `/api/work-items/${parent}`, { department: "design", expectedVersion })).status).toBe(200);

    const reply = await h.as(ari, "PATCH", `/api/calendar/series/${made.id}`, { board: "ops:allotment", template: { title: "Oil the tools" } });

    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.series).toMatchObject({ board: "ops", parentId: null, project: { ref: "ops:allotment" } });
  });

  it("lets a member take off their series an assignee an agent of theirs put on it, and put none on", async () => {
    const made = (await h.as(mia, "POST", "/api/calendar/series", series("ops"))).body.series;
    h.db.prepare("UPDATE calendar_series SET template = json_set(template, '$.assignee', 'route-worker') WHERE id = ?").run(made.id);
    const patch = (assignee: string | null) => h.as(mia, "PATCH", `/api/calendar/series/${made.id}`, { template: { assignee } });
    expect((await patch("route-worker")).status).toBe(400);
    expect((await patch(null)).body.series.template.assignee).toBeNull();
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

it("tells a member of a session's skip by the Todo skipped, and nowhere by the session's id", async () => {
  const made = (await h.as(mia, "POST", "/api/calendar/series", series("ops", { template: { title: "Feed the cat" } }))).body.series;
  const { todoId } = made.occurrences[0];
  (await import("../../calendar/series.js")).skipByHand(h.db, { actor: "session:5e55-10a", source: "tool" }, todoId);
  const reply = await h.as(mia, "GET", "/api/calendar/changes");
  expect(reply.body.changes.filter((change: { after: { skipped?: string } | null }) => change.after?.skipped)).toEqual([
    expect.objectContaining({ actor: "agent", todoId, title: "Feed the cat", undoable: false }),
  ]);
  expect(reply.text).not.toContain("5e55-10a");
});

describe("a member's list of what others changed", () => {
  interface Listed { entity: string; actor: string; todoId?: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }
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
    expect((shown.body.changes as Listed[]).map(({ entity, todoId, actor, after }) => [entity, todoId, actor, (after!.template as { title: string } | undefined)?.title])).toEqual([
      ["series", undefined, "agent", "walrus feed"], ["series", first.todoId, "agent", undefined],
    ]);
    expect((await h.operator("DELETE", `/api/boards/ops/members/${kay.userId}`)).status).toBe(200);
    const after = await changesOf(kay);
    expect([after.status, after.text.includes("walrus")]).toEqual([200, false]);
    expect((after.body.changes as Listed[]).filter(({ before }) => before !== null)).toEqual([]);
  });
});

describe("a member's way back from a skip (plan call C40)", () => {
  const config = { calendar: { enabled: true, timeZone: "Europe/London" } };
  const DAY = 24 * 60 * 60_000;
  const sweepAt = async (when: number) => (await import("../../calendar/series.js")).sweepSeries(h.db, config, when);
  const statusOf = (todoId: string) => store.getWorkItem(todoId)!.status;
  const occurrencesOf = (seriesId: string) =>
    h.db.prepare("SELECT o.period_start AS period, o.todo_id AS todoId, w.status FROM calendar_occurrences o JOIN work_items w ON w.id = o.todo_id WHERE o.series_id = ? ORDER BY 1").all(seriesId) as Array<{ period: string; todoId: string; status: string }>;

  /** A new member with a repeating Todo of their own, and the first Todo it made. */
  async function ownerOf(name: string, extra: Record<string, unknown> = {}) {
    const member = await h.join(`${name}@example.test`, "collaborator", "ops", name);
    await h.as(member, "PATCH", "/api/calendar/settings", { enabled: true });
    const made = await h.as(member, "POST", "/api/calendar/series", series("ops", { kind: "must_do", ...extra }));
    expect(made.status, made.text).toBe(201);
    return { member, seriesId: made.body.series.id as string, todoId: made.body.series.occurrences[0].todoId as string };
  }
  const skip = (member: Member, todoId: string) => h.as(member, "POST", `/api/calendar/occurrences/${todoId}/skip`, {});
  const reopen = (member: Member, todoId: string) => h.as(member, "POST", `/api/member/todos/${todoId}/status`, { status: "backlog" });
  /** What the Todo page is told: whether to offer Reopen. */
  const offered = async (member: Member, todoId: string) => (await h.as(member, "GET", `/api/member/todos/${todoId}`)).body.workItem?.memberCanReopen;
  const refusedOn = async (member: Member, todoId: string, status: number) => {
    expect(await offered(member, todoId)).toBeUndefined();
    const reply = await reopen(member, todoId);
    expect(reply.status, reply.text).toBe(status);
    expect(statusOf(todoId)).toBe("cancelled");
  };

  const skips: Array<[string, (who: Awaited<ReturnType<typeof ownerOf>>) => Promise<unknown>]> = [
    ["their own", ({ member, todoId }) => skip(member, todoId)],
    ["an agent's", async ({ todoId }) =>
      (await import("../../calendar/series.js")).skipByHand(h.db, { actor: "employee:alice", source: "tool", reason: "it rained" }, todoId)],
    ["the calendar's", () => sweepAt(Date.now() + DAY)],
  ];
  it.each(skips)("opens again after %s skip, and the series leaves it open and makes no second one", async (name, skipped) => {
    const who = await ownerOf(`skip-${name.replace(/\W/g, "")}`, name === "the calendar's" ? { kind: "skippable" } : {});
    const { member, seriesId, todoId } = who;
    expect(await offered(member, todoId)).toBeUndefined();
    await skipped(who);
    expect(statusOf(todoId)).toBe("cancelled");
    expect(await offered(member, todoId)).toBe(true);
    const reply = await reopen(member, todoId);
    expect(reply.status, reply.text).toBe(200);
    expect(await offered(member, todoId)).toBeUndefined();
    for (const days of [0, 1, 2]) await sweepAt(Date.now() + days * DAY);
    const all = occurrencesOf(seriesId);
    expect(all.length).toBeGreaterThan(1);
    expect(all.filter(({ period }) => period === all[0]!.period)).toEqual([{ period: all[0]!.period, todoId, status: "backlog" }]);
  });

  it("starts nobody on it: it waits in the backlog, off the board walk", async () => {
    const { member, todoId } = await ownerOf("quiet");
    await skip(member, todoId);
    const sessions = () => h.db.prepare("SELECT COUNT(*) FROM sessions").pluck().get();
    const before = sessions();
    expect((await reopen(member, todoId)).status).toBe(200);
    expect(sessions()).toBe(before);
    expect(store.getWorkItem(todoId)).toMatchObject({ status: "backlog", assignee: null });
    expect(h.db.prepare("SELECT auto_start FROM work_item_auto_start WHERE work_item_id = ?").pluck().get(todoId)).toBe(0);
  });

  it("is closed to one assigned to an agent, whose reopening is the operator's and starts nobody either", async () => {
    const { member, todoId } = await ownerOf("assigned");
    await skip(member, todoId);
    h.db.prepare("UPDATE work_items SET assignee = 'alice' WHERE id = ?").run(todoId);
    await refusedOn(member, todoId, 403);
    expect((await h.operator("PUT", `/api/work-items/${todoId}/status`, { status: "backlog" })).status).toBe(200);
    expect(store.getWorkItem(todoId)).toMatchObject({ status: "backlog", assignee: "alice" });
    expect(h.db.prepare("SELECT COUNT(*) FROM sessions WHERE work_item_id = ?").pluck().get(todoId)).toBe(0);
    expect(h.db.prepare("SELECT auto_start FROM work_item_auto_start WHERE work_item_id = ?").pluck().get(todoId)).toBe(0);
  });

  it("is closed to one the operator cancelled by hand, also after an earlier skip was taken back", async () => {
    const { member, todoId } = await ownerOf("cancelled");
    const cancel = () => h.operator("PUT", `/api/work-items/${todoId}/status`, { status: "cancelled", note: "not needed" });
    expect((await cancel()).status).toBe(200);
    await sweepAt(Date.now());
    await refusedOn(member, todoId, 409);
    const again = await ownerOf("cancelled-later");
    await skip(again.member, again.todoId);
    expect((await reopen(again.member, again.todoId)).status).toBe(200);
    expect((await h.operator("PUT", `/api/work-items/${again.todoId}/status`, { status: "cancelled", note: "not needed" })).status).toBe(200);
    await refusedOn(again.member, again.todoId, 409);
  });

  it("is closed to one closed because its repeating Todo was deleted, which is no skip", async () => {
    const { member, seriesId, todoId } = await ownerOf("deleted");
    expect((await h.as(member, "DELETE", `/api/calendar/series/${seriesId}?closeOpen=true`)).body).toMatchObject({ closed: 1 });
    await refusedOn(member, todoId, 409);
    // One skipped before the deletion was a skip, and stays one.
    const earlier = await ownerOf("skipped-first");
    await skip(earlier.member, earlier.todoId);
    await h.as(earlier.member, "DELETE", `/api/calendar/series/${earlier.seriesId}?closeOpen=true`);
    expect((await reopen(earlier.member, earlier.todoId)).status).toBe(200);
  });

  it("is closed to an ordinary cancelled Todo, another member's, a viewer, and one who lost the board", async () => {
    const { member, todoId } = await ownerOf("strict");
    const plain = (await h.as(member, "POST", "/api/member/boards/ops/todos", { title: "once" })).body.workItem.id as string;
    expect((await h.operator("PUT", `/api/work-items/${plain}/status`, { status: "cancelled", note: "no" })).status).toBe(200);
    await refusedOn(member, plain, 409);
    expect((await skip(mia, todoId)).status).toBe(403);
    expect((await h.operator("POST", `/api/calendar/occurrences/${todoId}/skip`, {})).status).toBe(403);
    await skip(member, todoId);
    await refusedOn(mia, todoId, 409);
    await refusedOn(vic, todoId, 403);
    h.db.prepare("UPDATE board_members SET role = 'viewer' WHERE user_id = ?").run(member.userId);
    await refusedOn(member, todoId, 403);
    expect((await h.operator("DELETE", `/api/boards/ops/members/${member.userId}`)).status).toBe(200);
    await refusedOn(member, todoId, 404);
  });

  it("opens no other way out of cancelled", async () => {
    const { member, todoId } = await ownerOf("only-backlog");
    await skip(member, todoId);
    const reply = await h.as(member, "POST", `/api/member/todos/${todoId}/status`, { status: "done" });
    expect([reply.status, statusOf(todoId)]).toEqual([409, "cancelled"]);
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
