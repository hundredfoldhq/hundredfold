import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-calendar-routes-"));

/** T040a: a board member's calendar, through the member gate, filtered as for any caller who is not the operator. */

let h: BoardHarness;
let mia: Member;
let vic: Member;
let store: typeof import("../../work-items/store.js");
let calendar: typeof import("../../calendar/changes.js");

const start = "2027-01-06T10:00:00.000Z";
const end = "2027-01-06T11:00:00.000Z";
const range = "from=2027-01-04&to=2027-01-10";

beforeAll(async () => {
  h = await (await import("./board-harness.js")).startBoardHarness({ calendar: { enabled: true, timeZone: "Europe/London" } });
  store = await import("../../work-items/store.js");
  calendar = await import("../../calendar/changes.js");
  mia = await h.join("mia@example.test", "collaborator", "ops", "Mia");
  vic = await h.join("vic@example.test", "viewer", "ops", "Vic");
}, 60_000);
afterAll(async () => { await h.close(); });

/** A Todo of `member`'s on the ops board, with time estimated, placed by them by hand. */
async function placed(member: Member, title: string, department = "ops"): Promise<{ todoId: string; blockId: string }> {
  const todo = store.createWorkItem({ title, department });
  const given = await h.operator("PATCH", `/api/work-items/${todo.id}`, { humanAssignee: `user:${member.userId}`, expectedVersion: todo.version });
  expect(given.status, given.text).toBe(200);
  const block = await h.as(member, "POST", "/api/calendar/blocks", { todoId: todo.id, start, end });
  expect(block.status, block.text).toBe(201);
  return { todoId: todo.id, blockId: block.body.block.id };
}

const read = (member: Member) => h.as(member, "GET", `/api/calendar?${range}`);

describe("a member's calendar", () => {
  it("tells the member the calendar is on", async () => {
    expect((await h.as(mia, "GET", "/api/features")).body).toEqual({ notesEnabled: false, calendarEnabled: true, memoryEnabled: false });
  });

  it("is their own by default, holds their blocks, and is nobody else's to name", async () => {
    const { todoId } = await placed(mia, "roof");
    expect((await h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
    const reply = await read(mia);
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.owner).toBe(`user:${mia.userId}`);
    expect(reply.body.blocks).toContainEqual(expect.objectContaining({ todoId, title: "roof" }));
    expect((await h.as(mia, "GET", `/api/calendar?owner=@operator&${range}`)).status).toBe(403);
    expect((await h.as(vic, "GET", `/api/calendar?owner=user:${mia.userId}&${range}`)).status).toBe(403);
  });

  it("reads and writes their own config file, lists their own runs, and never another's", async () => {
    const own = await h.as(mia, "GET", "/api/calendar/config");
    expect([own.status, own.body.owner]).toEqual([200, `user:${mia.userId}`]);
    const saved = await h.as(mia, "PUT", "/api/calendar/config", { text: own.body.text, expectedVersion: own.body.version });
    expect(saved.status, saved.text).toBe(200);
    expect((await h.as(mia, "GET", "/api/calendar/runs")).body).toEqual({ runs: [] });
    for (const url of ["/api/calendar/config?owner=@operator", "/api/calendar/runs?owner=@operator", `/api/calendar/config?owner=user:${vic.userId}`]) {
      expect((await h.as(mia, "GET", url)).status, url).toBe(403);
    }
  });

  it("changes single settings of their own file only, and is never told what the operator allows", async () => {
    const own = await h.as(mia, "GET", "/api/calendar/config");
    expect(own.body).toHaveProperty("caps");
    expect(own.body).not.toHaveProperty("allowed");
    const body = { set: { horizonDays: 9 }, expectedVersion: own.body.version };
    expect((await h.as(mia, "PATCH", "/api/calendar/config", { ...body, owner: "@operator" })).status).toBe(403);
    expect((await h.as(mia, "PATCH", "/api/calendar/config", { ...body, owner: `user:${vic.userId}` })).status).toBe(403);
    const saved = await h.as(mia, "PATCH", "/api/calendar/config", body);
    expect(saved.status, saved.text).toBe(200);
    expect((await h.as(mia, "GET", "/api/calendar/config")).body.settings.horizonDays).toBe(9);
    expect((await h.as(vic, "GET", "/api/calendar/config")).body.settings.horizonDays).toBe(14);
  });

  it("is told what its own runs cost this month and nobody else's, and may not change the instance's limits", async () => {
    const { insertRun } = await import("../../calendar/runs/store.js");
    const at = new Date().toISOString();
    const ran = (owner: string) => {
      const id = insertRun(h.db, { owner, trigger: "manual", status: "applied", fingerprint: "", startedAt: at, endedAt: at });
      h.db.prepare("UPDATE calendar_runs SET cost_usd = 0.5, model = 'opus', engine = 'claude' WHERE id = ?").run(id);
    };
    ran(`user:${mia.userId}`);
    ran(`user:${vic.userId}`);
    ran("@operator");
    const own = await h.as(mia, "GET", "/api/calendar/config");
    expect(own.body.spend).toEqual([{ owner: `user:${mia.userId}`, name: "Mia", runs: 1, costUsd: 0.5, runsCostUsd: 0.5, chatsCostUsd: 0, chats: 0, costUnknownRuns: 0 }]);
    expect(JSON.stringify(own.body)).not.toContain("Vic");
    const operators = await h.operator("GET", "/api/calendar/config");
    expect(operators.body.spend.map((row: { owner: string }) => row.owner).sort()).toEqual(["@operator", `user:${mia.userId}`, `user:${vic.userId}`].sort());
    // The route that writes the instance's limits is not one of a member's.
    const refused = await h.as(mia, "PATCH", "/api/calendar/limits", { set: { monthlyUsd: 0 } });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    h.db.prepare("DELETE FROM calendar_runs").run();
  });

  it("shows and undoes a run on their own calendar, and nobody else's", async () => {
    const { insertRun, recordRunTodos } = await import("../../calendar/runs/store.js");
    const at = "2027-01-04T09:00:00.000Z";
    const shown = store.createWorkItem({ title: "roster", department: "ops" });
    const applied = (owner: string) => {
      const id = insertRun(h.db, { owner, trigger: "manual", status: "applied", fingerprint: "", startedAt: at, endedAt: at });
      h.db.prepare("UPDATE calendar_runs SET summary = 'zebrafish' WHERE id = ?").run(id);
      // A run's words are given to whoever may read what it was shown.
      recordRunTodos(h.db, id, [shown.id]);
      return id;
    };
    const [own, operators, vics] = [applied(`user:${mia.userId}`), applied("@operator"), applied(`user:${vic.userId}`)];
    for (const id of [operators, vics]) {
      for (const [method, url] of [["GET", `/api/calendar/runs/${id}`], ["GET", `/api/calendar/runs/${id}/undo`], ["POST", `/api/calendar/runs/${id}/undo`]] as const) {
        const reply = await h.as(mia, method, url);
        expect([method, url, reply.status]).toEqual([method, url, 403]);
        expect(reply.text).not.toContain("zebrafish");
      }
    }
    expect((await h.as(mia, "GET", `/api/calendar/runs/${own}`)).body).toMatchObject({ id: own, summary: "zebrafish" });
    expect((await h.as(mia, "GET", `/api/calendar/runs/${own}/undo`)).body).toEqual({ restored: [], notRestored: [] });
    expect((await h.as(mia, "POST", `/api/calendar/runs/${own}/undo`)).status).toBe(200);
    expect((await h.as(mia, "GET", "/api/calendar/runs")).body.runs.map((run: { id: string; status: string }) => [run.id, run.status])).toEqual([[own, "undone"]]);
    expect((await read(mia)).body).toMatchObject({ lastRun: { id: own, status: "undone", changeCount: 0 } });
    expect((await h.as(vic, "POST", `/api/calendar/runs/${vics}/undo`)).status).toBe(200);
  });

  it("names the run behind a change of theirs, whose author reads as a plain word", async () => {
    const { insertRun } = await import("../../calendar/runs/store.js");
    const { commitChangeSet } = await import("../../calendar/changes.js");
    const { todoId, blockId } = await placed(mia, "hedge");
    const owner = `user:${mia.userId}`;
    const runId = insertRun(h.db, { owner, trigger: "manual", status: "applied", fingerprint: "", startedAt: "2027-01-04T09:30:00.000Z", endedAt: "2027-01-04T09:31:00.000Z" });
    commitChangeSet(h.db, owner, { actor: `run:${runId}`, source: "run" }, (set) => set.record("block", blockId, null, { todoId, start, end, reason: "Earlier" }, "Earlier"));
    const [change] = (await h.as(mia, "GET", "/api/calendar/changes?source=run")).body.changes;
    expect(change).toMatchObject({ actor: "system", source: "run", runId, undoable: false });
    expect((await h.as(mia, "GET", `/api/calendar/runs/${change.runId}`)).status).toBe(200);
  });

  it("is not given a run's own tools, nor a calendar route nobody listed", async () => {
    for (const url of ["/api/calendar/run-turn/context", "/api/calendar/run-turn/submit", "/api/calendar/unlisted"]) {
      const reply = await h.as(mia, "POST", url, {});
      expect([url, reply.status >= 400 && reply.status < 500]).toEqual([url, true]);
      expect(reply.body?.code, url).not.toBe("calendar_run_forbidden");
    }
  });

  it("reads a Todo the member can no longer read as busy time, and answers it as unknown", async () => {
    const { todoId, blockId } = await placed(mia, "zebrafish deed");
    h.db.prepare("UPDATE work_items SET department = 'design' WHERE id = ?").run(todoId);
    const reply = await read(mia);
    expect(reply.text).not.toContain("zebrafish");
    expect(reply.text).not.toContain(`"${todoId}"`);
    expect(reply.body.blocks.map((block: { id: string }) => block.id)).toContain(blockId);
    expect((await h.as(mia, "POST", "/api/calendar/blocks", { todoId, start, end })).status).toBe(404);
    expect((await h.as(mia, "DELETE", `/api/calendar/blocks/${blockId}`)).status).toBe(404);
    expect((await h.as(mia, "GET", `/api/member/todos/${todoId}/deadline-fixes`)).status).toBe(404);
  });

  it("names a change's author without a session id", async () => {
    const { todoId, blockId } = await placed(mia, "gutter");
    const session = "aaaaaaaa-0000-4000-8000-000000000000";
    calendar.commitChangeSet(h.db, `user:${mia.userId}`, { actor: `session:${session}`, source: "tool" }, (set) => {
      set.record("block", blockId, { todoId, start, end }, { todoId, start: end, end: "2027-01-06T12:00:00.000Z" });
    });
    const reply = await read(mia);
    expect(reply.body.changedSinceSeen.length).toBeGreaterThan(0);
    expect(reply.text).not.toContain(session);
  });

  it("lets a collaborator record done time, and a viewer only move their blocks", async () => {
    const [mine, theirs] = [await placed(mia, "paint"), await placed(vic, "sand")];
    expect((await h.as(mia, "PATCH", `/api/calendar/blocks/${mine.blockId}`, { doneMin: 30 })).status).toBe(200);
    expect((await h.as(vic, "PATCH", `/api/calendar/blocks/${theirs.blockId}`, { doneMin: 30 })).status).toBe(403);
    expect((await h.as(vic, "PATCH", `/api/calendar/blocks/${theirs.blockId}`, { pinned: true })).status).toBe(200);
  });

  it("lists what others changed on their calendar, and takes it back as far as their role goes", async () => {
    const [mine, theirs] = [await placed(mia, "fence"), await placed(vic, "shed")];
    const changesOf = async (member: Member) =>
      (await h.as(member, "GET", "/api/calendar/changes?source=web")).body.changes as Array<{ id: string; entityId: string; entity: string; actor: string; undoable: boolean; after: { owner?: string } }>;
    for (const { todoId } of [mine, theirs]) {
      const version = store.getWorkItem(todoId)!.version;
      expect((await h.operator("PATCH", `/api/work-items/${todoId}/schedule`, { estimateMin: 90, expectedVersion: version })).status).toBe(200);
    }
    const fenced = (await changesOf(mia)).find((change) => change.entityId === mine.todoId)!;
    expect(fenced).toMatchObject({ entity: "todo_schedule", actor: "operator", undoable: true });
    // Their own placing of the block is not somebody else's change, and nobody else's calendar is in the list.
    expect((await changesOf(mia)).map((change) => change.entityId)).not.toContain(mine.blockId);
    expect((await changesOf(mia)).map((change) => change.entityId)).not.toContain(theirs.todoId);

    const shed = (await changesOf(vic)).find((change) => change.entityId === theirs.todoId)!;
    expect((await h.as(mia, "POST", `/api/calendar/changes/${shed.id}/undo`, {})).status).toBe(403);
    // A viewer may not change the Todo, which is what putting this back would do.
    expect((await h.as(vic, "POST", `/api/calendar/changes/${shed.id}/undo`, {})).status).toBe(403);
    expect((await h.as(mia, "POST", `/api/calendar/changes/${fenced.id}/undo`, {})).status).toBe(200);
    expect(h.db.prepare("SELECT todo_id, estimate_min FROM todo_schedule WHERE todo_id IN (?, ?) ORDER BY estimate_min").all(mine.todoId, theirs.todoId))
      .toEqual([{ todo_id: mine.todoId, estimate_min: null }, { todo_id: theirs.todoId, estimate_min: 90 }]);
    expect((await changesOf(mia)).find((change) => change.id === fenced.id)!.undoable).toBe(false);
  });

  it("takes a collaborator's role to take back done time, by either of its changes", async () => {
    const { readBlock, updateBlock } = await import("../../calendar/placement-store.js");
    const { addProgress } = await import("../../calendar/progress.js");
    for (const [member, title, status, left] of [[vic, "viewed", 403, 20], [mia, "shared", 200, 0]] as const) {
      const { todoId, blockId } = await placed(member, title);
      calendar.commitChangeSet(h.db, `user:${member.userId}`, { actor: "employee:helper", source: "tool" }, (set) => {
        const block = readBlock(h.db, blockId)!;
        updateBlock(h.db, set, block, { ...block, doneMin: 20 });
        addProgress(h.db, set, todoId, 20, "employee:helper");
      });
      const marked = ((await h.as(member, "GET", "/api/calendar/changes?source=tool")).body.changes as Array<{ id: string; todoId: string; undoable: boolean }>)
        .filter((change) => change.todoId === todoId);
      expect(marked.map((change) => change.undoable)).toEqual([true, true]);
      for (const { id } of status === 403 ? marked : marked.slice(0, 1)) {
        expect((await h.as(member, "POST", `/api/calendar/changes/${id}/undo`, {})).status).toBe(status);
      }
      expect(h.db.prepare("SELECT progress_min FROM todo_schedule WHERE todo_id = ?").pluck().get(todoId)).toBe(left);
      expect(readBlock(h.db, blockId)!.doneMin).toBe(left);
    }
  });

  it("takes it too for a block that went when it was marked done before it began", async () => {
    const { deleteBlock, readBlock } = await import("../../calendar/placement-store.js");
    const { addProgress } = await import("../../calendar/progress.js");
    const { todoId, blockId } = await placed(vic, "ahead");
    calendar.commitChangeSet(h.db, `user:${vic.userId}`, { actor: "employee:helper", source: "tool" }, (set) => {
      deleteBlock(h.db, set, readBlock(h.db, blockId)!, "Done before it began");
      addProgress(h.db, set, todoId, 60, "employee:helper");
    });
    const gone = ((await h.as(vic, "GET", "/api/calendar/changes?source=tool")).body.changes as Array<{ id: string; todoId: string; entity: string }>)
      .filter((change) => change.todoId === todoId);
    expect(gone).toHaveLength(2);
    for (const { id } of gone) expect((await h.as(vic, "POST", `/api/calendar/changes/${id}/undo`, {})).status).toBe(403);
    expect(h.db.prepare("SELECT progress_min FROM todo_schedule WHERE todo_id = ?").pluck().get(todoId)).toBe(60);
  });

  it("does not name to a member whose calendar a Todo came from, unless they know them", async () => {
    const otto = await h.join("otto@example.test", "collaborator", "design", "Otto");
    const { todoId } = await placed(mia, "handed over");
    for (const from of [otto, vic]) {
      calendar.commitChangeSet(h.db, `user:${mia.userId}`, { actor: "@operator", source: "api" }, (set) => {
        set.record("todo_schedule", todoId, { owner: `user:${from.userId}` }, { owner: `user:${mia.userId}` });
      });
    }
    const reply = await h.as(mia, "GET", "/api/calendar/changes?source=api");
    expect(reply.text).not.toContain(otto.userId);
    expect((reply.body.changes as Array<{ before: unknown; after: unknown }>).map(({ before, after }) => [before, after])).toEqual([
      [{ owner: `user:${vic.userId}` }, { owner: `user:${mia.userId}` }], [{ owner: "member" }, { owner: `user:${mia.userId}` }],
    ]);
  });

  it("offers a member the deadline fixes, and takes from them only what their role changes", async () => {
    const { todoId } = await placed(vic, "tiles");
    expect((await h.as(vic, "GET", `/api/member/todos/${todoId}/deadline-fixes`)).status).toBe(200);
    for (const body of [{ kind: "raise_priority", priority: 3 }, { kind: "shorten_estimate", estimateMin: 30 }, { kind: "set_aside_order", orderIds: [] }]) {
      expect((await h.as(vic, "POST", `/api/member/todos/${todoId}/deadline-fixes`, body)).status, body.kind).toBe(403);
    }
    // A collaborator may change the scheduling fields, but not the Todo of an operator's tree.
    const other = await placed(mia, "grout");
    expect((await h.as(mia, "POST", `/api/member/todos/${other.todoId}/deadline-fixes`, { kind: "raise_priority", priority: 3 })).status).toBe(403);
    expect((await h.as(mia, "POST", `/api/member/todos/${other.todoId}/deadline-fixes`, { kind: "shorten_estimate", estimateMin: 30 })).status).toBe(200);
  });

  it("opens nothing else", async () => {
    for (const url of ["/api/work-items", "/api/sessions", "/api/status"]) {
      expect((await h.as(mia, "GET", url)).status, url).toBe(403);
    }
    expect((await h.as(mia, "POST", "/api/features")).status).toBe(403);
    // The address Google redirects to is served by nothing, and Google's own routes are open one by one: not by prefix.
    for (const [method, url] of [
      ["GET", "/api/calendar/google/callback"], ["POST", "/api/calendar/google/other"], ["GET", "/api/calendar/google/"],
      ["PUT", "/api/calendar/google/status"], ["GET", "/api/calendar/events"],
    ] as const) {
      const reply = await h.as(mia, method, url, method === "GET" ? undefined : {});
      expect([method, url, reply.status >= 400 && reply.status < 500]).toEqual([method, url, true]);
    }
  });

  it("opens Google's routes, each on the member's own calendar", async () => {
    expect((await h.as(mia, "GET", "/api/calendar/google/status")).status).toBe(200);
    expect((await h.as(mia, "POST", "/api/calendar/google/sync", {})).status).toBe(409);
    expect((await h.as(mia, "POST", "/api/calendar/google/disconnect", { deleteCalendar: false })).status).toBe(200);
    for (const [method, url] of [
      ["POST", "/api/calendar/google/start"], ["PATCH", "/api/calendar/google"], ["POST", "/api/calendar/events/primary/evt/todo"],
      ["DELETE", "/api/calendar/events/primary/evt/todo"], ["PATCH", "/api/calendar/events/primary/evt"],
    ] as const) {
      expect((await h.as(mia, method, url, { owner: "@operator" })).status, `${method} ${url}`).toBe(403);
    }
  });
});

describe("a member's repeating Todo and its project (specs/018-todo-projects)", () => {
  const repeat = (board: string) =>
    ({ board, template: { title: "Sweep the yard" }, rule: { freq: "weekly", interval: 1, days: ["fri"] }, kind: "must_do", startsOn: "2027-01-04" });

  it("takes a ref on a board they hold, asking their role of that board, and tells no other board's projects apart", async () => {
    const { createProject } = await import("../../work-items/projects.js");
    createProject({ department: "ops", name: "Yard", createdBy: "@operator" });
    createProject({ department: "design", name: "Rebrand", createdBy: "@operator" });
    expect((await h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
    const made = await h.as(mia, "POST", "/api/calendar/series", repeat("ops:yard"));
    expect(made.status, made.text).toBe(201);
    expect(made.body.series).toMatchObject({ board: "ops", project: { ref: "ops:yard", name: "Yard" } });
    const listed = await h.as(mia, "GET", "/api/calendar/series?board=ops%3Ayard");
    expect(listed.body.series.map((row: { id: string }) => row.id)).toEqual([made.body.series.id]);
    for (const [method, url, body] of [
      ["POST", "/api/calendar/series", repeat("design:rebrand")],
      ["POST", "/api/calendar/series", repeat("design:nothing")],
      ["PATCH", `/api/calendar/series/${made.body.series.id}`, { board: "design:rebrand" }],
      ["GET", "/api/calendar/series?board=design%3Arebrand", undefined],
    ] as const) {
      const refused = await h.as(mia, method, url, body);
      expect([url, refused.status, refused.body.code]).toEqual([url, 400, "project_unknown"]);
      expect(refused.text).not.toContain("Rebrand");
    }
    // A viewer of the board reads its projects and may not make Todos there, ref or not.
    expect((await h.as(vic, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
    expect((await h.as(vic, "POST", "/api/calendar/series", repeat("ops:yard"))).status).toBe(403);
  });
});

describe("a member and the Planned line (plan call C62)", () => {
  it("is told where their own Todo is on their own calendar, and the next block for its card", async () => {
    const { todoId } = await placed(mia, "gutters");
    expect((await h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
    const line = await h.as(mia, "GET", `/api/member/todos/${todoId}/schedule`);
    expect(line.status, line.text).toBe(200);
    expect(line.body.planned).toMatchObject({ state: "planned", timeZone: "Europe/London", removable: expect.any(Number) });
    const next = await h.as(mia, "GET", `/api/calendar/planned?ids=${todoId}`);
    expect(next.status, next.text).toBe(200);
    expect(next.body.planned[todoId]).toMatchObject({ start, end, more: 0, timeZone: "Europe/London" });
  });

  it("is told nothing of the operator's time on a Todo of the operator's they may read, but what is about the Todo", async () => {
    const todo = store.createWorkItem({ title: "scaffolding", department: "ops" });
    const reply = await h.as(vic, "GET", `/api/member/todos/${todo.id}/schedule`);
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.planned).toEqual({ state: "not_scheduled", why: "auto_off", text: "Auto-schedule is off" });
    const operatorBlock = await h.operator("POST", "/api/calendar/blocks", { todoId: todo.id, start, end });
    expect(operatorBlock.status, operatorBlock.text).toBe(201);
    const again = await h.as(vic, "GET", `/api/member/todos/${todo.id}/schedule`);
    expect(again.body.planned).toEqual({ state: "not_scheduled", why: "auto_off", text: "Auto-schedule is off" });
    expect(again.text).not.toContain(start);
    // With Auto-schedule on, what is left to say is the operator's time, and none of it is said.
    const current = await h.operator("GET", `/api/work-items/${todo.id}/schedule`);
    const on = await h.operator("PATCH", `/api/work-items/${todo.id}/schedule`, { expectedVersion: current.body.version, autoSchedule: true, estimateMin: 60 });
    expect(on.status, on.text).toBe(200);
    const quiet = await h.as(vic, "GET", `/api/member/todos/${todo.id}/schedule`);
    expect(quiet.body.planned).toBeNull();
    expect(quiet.text).not.toContain(start);
    expect((await h.as(vic, "GET", `/api/calendar/planned?ids=${todo.id}`)).body.planned).toEqual({});
  });
});

describe("a member turning Auto-schedule off on a Todo that is on the operator's calendar (plan call C63)", () => {
  /** An operator's Todo on the ops board, auto-scheduled, with one block of its own that the calendar may move. */
  async function operatorsTodo(title: string): Promise<{ todoId: string; blockId: string }> {
    const todo = store.createWorkItem({ title, department: "ops" });
    const current = await h.operator("GET", `/api/work-items/${todo.id}/schedule`);
    const on = await h.operator("PATCH", `/api/work-items/${todo.id}/schedule`, { expectedVersion: current.body.version, autoSchedule: true, estimateMin: 60 });
    expect(on.status, on.text).toBe(200);
    const block = await h.operator("POST", "/api/calendar/blocks", { todoId: todo.id, start, end });
    expect(block.status, block.text).toBe(201);
    const loose = await h.operator("PATCH", `/api/calendar/blocks/${block.body.block.id}`, { pinned: false });
    expect(loose.status, loose.text).toBe(200);
    return { todoId: todo.id, blockId: block.body.block.id };
  }
  const blocksOf = (todoId: string): number => h.db.prepare("SELECT COUNT(*) FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(todoId) as number;
  const versionOf = async (todoId: string): Promise<number> => (await h.as(mia, "GET", `/api/member/todos/${todoId}/schedule`)).body.version;

  it("changes the setting, and takes none of the operator's blocks, and is given no Undo", async () => {
    const { todoId } = await operatorsTodo("fence");
    expect(blocksOf(todoId)).toBe(1);
    const reply = await h.as(mia, "PATCH", `/api/member/todos/${todoId}/schedule`, { expectedVersion: await versionOf(todoId), autoSchedule: false });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.autoSchedule).toBe(false);
    expect(blocksOf(todoId)).toBe(1);
    expect(reply.body.changeId).toBeUndefined();
  });

  it("may not take them off with Remove from calendar either", async () => {
    const { todoId } = await operatorsTodo("shed");
    const reply = await h.as(mia, "PATCH", `/api/member/todos/${todoId}/schedule`, { expectedVersion: await versionOf(todoId), removeFromCalendar: true });
    expect(reply.status, reply.text).toBe(403);
    expect(blocksOf(todoId)).toBe(1);
  });

  it("takes their own blocks off their own calendar, and is given the Undo", async () => {
    const { todoId } = await placed(mia, "porch");
    expect((await h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
    const unpin = await h.as(mia, "PATCH", `/api/calendar/blocks/${(await h.as(mia, "GET", `/api/calendar?${range}`)).body.blocks.find((b: { todoId: string }) => b.todoId === todoId).id}`, { pinned: false });
    expect(unpin.status, unpin.text).toBe(200);
    const on = await h.as(mia, "PATCH", `/api/member/todos/${todoId}/schedule`, { expectedVersion: await versionOf(todoId), autoSchedule: true, estimateMin: 60 });
    expect(on.status, on.text).toBe(200);
    expect(blocksOf(todoId)).toBeGreaterThan(0);
    const reply = await h.as(mia, "PATCH", `/api/member/todos/${todoId}/schedule`, { expectedVersion: await versionOf(todoId), autoSchedule: false });
    expect(reply.status, reply.text).toBe(200);
    expect(blocksOf(todoId)).toBe(0);
    expect(reply.body.changeId).toEqual(expect.any(String));
  });
});

describe("a member marking the last of a Todo's time done", () => {
  const statusOf = (id: string) => store.getWorkItem(id)!.status;
  const mark = async (blockId: string) => {
    const reply = await h.as(mia, "PATCH", `/api/calendar/blocks/${blockId}`, { doneMin: 60 });
    expect(reply.status, reply.text).toBe(200);
    return reply.body as { changeId: string; todoClosed?: boolean; todoKept?: string };
  };

  it("closes one they may close, and Undo opens it again", async () => {
    const made = await h.as(mia, "POST", "/api/member/boards/ops/todos", { title: "gutters" });
    expect(made.status, made.text).toBe(201);
    const todoId = made.body.workItem.id as string;
    const given = await h.operator("PATCH", `/api/work-items/${todoId}`, { humanAssignee: `user:${mia.userId}`, expectedVersion: store.getWorkItem(todoId)!.version });
    expect(given.status, given.text).toBe(200);
    const block = await h.as(mia, "POST", "/api/calendar/blocks", { todoId, start: "2027-01-07T10:00:00.000Z", end: "2027-01-07T11:00:00.000Z" });
    expect(block.status, block.text).toBe(201);

    const reply = await mark(block.body.block.id);
    expect(reply.todoClosed).toBe(true);
    expect(statusOf(todoId)).toBe("done");

    const undone = await h.as(mia, "POST", `/api/calendar/changes/${reply.changeId}/undo`, {});
    expect(undone.status, undone.text).toBe(200);
    expect(statusOf(todoId)).toBe("backlog");
  });

  it("keeps the mark and leaves open one that is not theirs to close", async () => {
    const { todoId, blockId } = await placed(mia, "the operator's own");
    const reply = await mark(blockId);
    expect(reply.todoKept).toEqual(expect.any(String));
    expect(statusOf(todoId)).toBe("backlog");
  });
});
