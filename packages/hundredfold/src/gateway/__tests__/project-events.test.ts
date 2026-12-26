import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { home, stopRouteHarness } from "./todo-route-harness.js";
import { call, config, startProjectHarness, type ProjectHarness } from "./project-fixture.js";
import { clearPrivacy, grantEmployee, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";
import { recordRequester, startedRequester } from "../../calendar/privacy/requesters.js";

/** specs/018-todo-projects, T015b: an event holds ids, and each reader is told only the names they may be told. */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");
// May move a Todo's department on a turn the operator started.
fs.writeFileSync(path.join(home, "org", "mover.yaml"),
  "name: mover\ndisplayName: Mover\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\ncloseTodos: true\n");

let h: ProjectHarness;

beforeAll(async () => {
  h = await startProjectHarness();
  (await import("../org-registry.js")).refreshOrg(config());
});
afterAll(stopRouteHarness);
beforeEach(() => clearPrivacy(h.db));

const marksOf = (id: string) => h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ? ORDER BY 1").pluck().all(id) as string[];
type Event = { kind: string; detail: { project: unknown; from: unknown; reason?: string } };
const changes = async (todo: string, headers: Record<string, string> = {}) => {
  const read = await call("GET", `/api/work-items/${todo}`, undefined, headers);
  const batch = await call("GET", `/api/work-items?ids=${todo}`, undefined, headers);
  const found = (events: Event[]) => events.filter((event) => event.kind === "project_changed").map((event) => event.detail);
  expect(found(batch.body.workItems[0].events)).toEqual(found(read.body.events));
  return found(read.body.events);
};

/** A Todo filed in a project of `board`, then moved to `platform` by the operator, who confirms when the board is private. */
async function filedAndMoved(board: string, name: string) {
  h.workItems.ensureDepartmentRegistered(board);
  const project = await h.project(board, name);
  const todo = await h.todo(`from ${board}`, project.ref);
  const moved = await call("POST", `/api/work-items/${todo}/department`, { department: "platform", confirm: true });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  return { project, todo, moved };
}

describe("a Todo moved off a private board", () => {
  it("shows the old project to a person on the board and nothing at all to an agent", async () => {
    h.workItems.ensureDepartmentRegistered("safe");
    makePrivate(h.db, "safe");
    grantEmployee(h.db, "safe", "insider");
    const { project, todo, moved } = await filedAndMoved("safe", "Heron audit");
    const named = { id: project.id, ref: project.ref, name: "Heron audit" };
    expect(moved.body.project).toEqual({ from: named, to: null });
    expect(await changes(todo)).toEqual([
      expect.objectContaining({ project: named, from: null }),
      expect.objectContaining({ project: null, from: named, reason: "department_moved" }),
    ]);
    for (const employee of ["insider", "route-worker"]) {
      const session = h.session(employee);
      expect(await changes(todo, session.headers), employee).toEqual([]);
      expect(marksOf(session.id), employee).toEqual([]);
      const said = await call("POST", `/api/work-items/${todo}/comments`, { body: "still here" }, session.headers);
      expect(said.status, employee).toBeLessThan(300);
    }
  });
});

describe("a session that moves a Todo off a private board by its id, without reading it first", () => {
  it("is told no old project, is not marked, and can still comment", async () => {
    h.workItems.ensureDepartmentRegistered("cellar");
    const project = await h.project("cellar", "Newt survey");
    const todo = await h.todo("from the cellar", project.ref);
    makePrivate(h.db, "cellar");
    grantEmployee(h.db, "cellar", "mover");
    // A session the operator started acts for them, so it may move the Todo off their board.
    const mover = h.session("mover");
    recordRequester(h.db, mover.id, startedRequester(undefined));
    expect((await call("POST", `/api/sessions/${mover.id}/message`, { message: "Move that Todo to platform." })).status).toBe(200);
    const moved = await call("POST", `/api/work-items/${todo}/department`, { department: "platform", confirm: true }, mover.headers);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.project).toEqual({ from: null, to: null });
    expect(marksOf(mover.id)).toEqual([]);
    const said = await call("POST", `/api/work-items/${todo}/comments`, { body: "moved" }, mover.headers);
    expect(said.status).toBeLessThan(300);
  });
});

describe("a board made private afterwards", () => {
  it("hides the project from whoever is not on it and from a session reading the Todo elsewhere", async () => {
    const { todo } = await filedAndMoved("shed", "Otter rota");
    expect(await changes(todo, h.session("route-worker").headers)).toHaveLength(2);
    makePrivate(h.db, "shed");
    grantEmployee(h.db, "shed", "insider");
    for (const employee of ["insider", "route-worker"]) {
      const session = h.session(employee);
      expect(await changes(todo, session.headers), employee).toEqual([]);
      expect(marksOf(session.id)).toEqual([]);
    }
    expect(await changes(todo)).toHaveLength(2);
  });

  it("names it to a session on the board while the Todo is still there", async () => {
    h.workItems.ensureDepartmentRegistered("loft");
    const project = await h.project("loft", "Finch count");
    const todo = await h.todo("in the loft", project.ref);
    makePrivate(h.db, "loft");
    grantEmployee(h.db, "loft", "insider");
    const insider = h.session("insider");
    expect(await changes(todo, insider.headers)).toEqual([expect.objectContaining({ project: expect.objectContaining({ name: "Finch count" }), from: null })]);
    expect(marksOf(insider.id)).toEqual(["loft"]);
    expect((await call("GET", `/api/work-items/${todo}`, undefined, h.session("route-worker").headers)).status).toBe(404);
  });
});
