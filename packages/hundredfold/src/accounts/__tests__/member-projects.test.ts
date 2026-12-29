import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

/** specs/018-todo-projects, T014: projects on a board member's routes, by role. */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-projects-"));

let h: BoardHarness;
let owner: Member;
let writer: Member;
let viewer: Member;
let website: { id: string; ref: string };
let launch: { id: string; ref: string };

beforeAll(async () => {
  h = await (await import("./board-harness.js")).startBoardHarness();
  owner = await h.join("owner@example.test", "owner");
  writer = await h.join("writer@example.test", "collaborator");
  viewer = await h.join("viewer@example.test", "viewer");
  website = (await h.operator("POST", "/api/departments/ops/projects", { name: "Website" })).body;
  launch = (await h.operator("POST", "/api/departments/design/projects", { name: "Launch" })).body;
});
afterAll(async () => { await h.close(); });

const refs = (reply: { body: { projects: Array<{ ref: string }> } }) => reply.body.projects.map((p) => p.ref);
const create = (member: Member, title: string, department?: string, extra: Record<string, unknown> = {}) =>
  h.as(member, "POST", "/api/member/boards/ops/todos", { title, ...(department ? { department } : {}), ...extra });

describe("listing projects", () => {
  it("gives any member the projects of the boards they hold, and no others", async () => {
    for (const member of [owner, writer, viewer]) {
      const listed = await h.as(member, "GET", "/api/member/projects");
      expect(listed.status).toBe(200);
      expect(refs(listed)).toEqual(["ops:website"]);
    }
    expect((await h.as(viewer, "GET", "/api/member/projects?department=design")).body).toEqual({ projects: [] });
  });
});

describe("managing projects", () => {
  it("is for a board's owner", async () => {
    for (const [member, status] of [[viewer, 403], [writer, 403]] as const) {
      expect((await h.as(member, "POST", "/api/member/boards/ops/projects", { name: "Nope" })).status).toBe(status);
      expect((await h.as(member, "PATCH", `/api/member/projects/${website.id}`, { name: "Nope" })).status).toBe(status);
      expect((await h.as(member, "POST", `/api/member/projects/${website.id}/archive`, {})).status).toBe(status);
    }
    const made = await h.as(owner, "POST", "/api/member/boards/ops/projects", { name: "Billing" });
    expect(made.status, made.text).toBe(201);
    expect(made.body).toMatchObject({ ref: "ops:billing", todos: 0 });
    expect((await h.as(owner, "PATCH", `/api/member/projects/${made.body.id}`, { description: "Invoices" })).body.description).toBe("Invoices");
    expect((await h.as(owner, "POST", `/api/member/projects/${made.body.id}/archive`, {})).body.archived).toBe(true);
    expect((await h.as(owner, "POST", `/api/member/projects/${made.body.id}/unarchive`)).body.archived).toBe(false);
  });

  it("answers a project of a board they do not hold as one that is not there", async () => {
    for (const url of [`/api/member/projects/${launch.id}`, "/api/member/projects/prj_000000000000"]) {
      expect(await h.as(owner, "PATCH", url, { name: "x" })).toMatchObject({ status: 404, body: { error: "Not found" } });
    }
    expect((await h.as(owner, "POST", "/api/member/boards/design/projects", { name: "x" })).status).toBe(404);
  });
});

describe("a member's Todos", () => {
  it("are filed by one ref, within the board", async () => {
    const filed = await create(writer, "menu", "ops:website");
    expect(filed.status, filed.text).toBe(201);
    expect(filed.body.workItem.project).toMatchObject({ ref: "ops:website" });
    expect((await create(writer, "plain", "ops")).status).toBe(201);
    for (const ref of ["design:launch", "design:nothing", "design", "nowhere:x"]) {
      expect(await create(writer, "elsewhere", ref), ref).toMatchObject({ status: 404, body: { error: "Not found" } });
    }
    const unknown = await create(writer, "typo", "ops:nothing");
    expect([unknown.status, unknown.body.code]).toEqual([400, "project_unknown"]);
    const child = await create(writer, "child", "ops:website", { parentId: filed.body.workItem.id });
    expect([child.status, child.body.code]).toEqual([400, "project_on_subtask"]);
    expect((await create(viewer, "no", "ops:website")).status).toBe(403);
    expect((await h.as(writer, "POST", "/api/member/boards/ops/todos", { title: "x", project: "ops:website" })).status).toBe(400);
  });

  it("are read at the last colon on an old board whose name holds one", async () => {
    h.db.prepare("INSERT INTO departments (slug, prefix, created_at) VALUES ('a:b', 'ZZB', 'now')").run();
    const member = await h.join("legacy@example.test", "collaborator", "a:b");
    const make = (department: string) => h.as(member, "POST", "/api/member/boards/a:b/todos", { title: "old", department });
    const typo = await make("a:b:nope");
    expect([typo.status, typo.body.code], typo.text).toEqual([400, "project_unknown"]);
    expect((await make("a:b")).status).toBe(201);
    expect((await make("a")).status).toBe(404);
  });

  it("are listed by ref, counting a ref of another board as not available", async () => {
    const page = await h.as(viewer, "GET", "/api/member/boards/ops/todos?is.project=ops:website&is.project=design:launch");
    expect(page.status, page.text).toBe(200);
    expect(page.body.workItems.map((item: { title: string }) => item.title)).toEqual(["menu"]);
    expect(page.body.workItems[0].project).toMatchObject({ ref: "ops:website" });
    expect(page.body.unavailable).toBe(1);
    expect(page.body.projects.map((p: { ref: string }) => p.ref)).toContain("ops:website");
  });

  it("are given a project by whoever may edit them, within the board", async () => {
    const id = (await create(writer, "to file")).body.workItem.id as string;
    const set = await h.as(writer, "PUT", `/api/member/todos/${id}/project`, { project: "ops:website" });
    expect(set.status, set.text).toBe(200);
    expect(set.body.workItem.project).toMatchObject({ ref: "ops:website" });
    const detail = await h.as(viewer, "GET", `/api/member/todos/${id}`);
    expect(detail.body.project).toMatchObject({ ref: "ops:website" });
    expect(detail.body.events.filter((event: { kind: string }) => event.kind === "project_changed").map((event: { detail: unknown }) => event.detail))
      .toEqual([{ project: { id: website.id, ref: "ops:website", name: "Website" }, from: null }]);
    expect((await h.as(viewer, "PUT", `/api/member/todos/${id}/project`, { project: "ops:-" })).status).toBe(403);
    expect((await h.as(writer, "PUT", `/api/member/todos/${id}/project`, { project: "design:launch" })).status).toBe(404);
    expect((await h.as(writer, "PUT", `/api/member/todos/${id}/project`, { project: "ops:nothing" })).body.code).toBe("project_unknown");
    expect((await h.as(writer, "PUT", `/api/member/todos/${id}/project`, {})).status).toBe(400);
    expect((await h.as(writer, "PUT", `/api/member/todos/${id}/project`, { project: "ops:-" })).body.workItem.project).toBeNull();
    // A Todo the operator has assigned is no longer the members' to edit.
    await h.operator("POST", `/api/work-items/${id}/assign`, { assignee: "alice" });
    expect((await h.as(writer, "PUT", `/api/member/todos/${id}/project`, { project: "ops:website" })).status).toBe(403);
  });

  it("name no project of a board the member does not hold, once they have moved there", async () => {
    const id = (await create(writer, "moving away", "ops:website")).body.workItem.id as string;
    expect((await h.operator("POST", `/api/work-items/${id}/department`, { department: "design:launch" })).status).toBe(200);
    const detail = await h.as(writer, "GET", `/api/member/todos/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.text).not.toMatch(/Launch|design:launch/);
    expect(detail.body.project).toBeNull();
    expect(detail.body.workItem.project).toBeNull();
    const moved = await h.as(writer, "GET", "/api/member/boards/ops/moved");
    expect(moved.text).not.toMatch(/Launch|design:launch/);
  });
});

describe("the operator's routes on a member's private board", () => {
  it("refuse an owner account that may read the board and does not own it", async () => {
    const { upsertGrant } = await import("../board-members.js");
    const { ACT_AS_HEADER } = await import("../../gateway/auth.js");
    const maker = await h.join("maker@example.test", "collaborator");
    const board = (await h.as(maker, "POST", "/api/member/boards", { name: "Plans" })).body.department as string;
    const made = await h.as(maker, "POST", `/api/member/boards/${board}/projects`, { name: "Trip" });
    expect(made.status, made.text).toBe(201);
    const second = await h.join("second-owner@example.test", "viewer");
    h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(second.userId);
    const writes = [
      ["POST", `/api/departments/${board}/projects`, { name: "Theirs" }],
      ["PATCH", `/api/projects/${made.body.id}`, { name: "Theirs" }],
      ["POST", `/api/projects/${made.body.id}/archive`, {}],
      ["POST", `/api/projects/${made.body.id}/unarchive`, {}],
    ] as const;
    const asSecond = (method: string, url: string, body: unknown) =>
      h.request(method, url, { bearer: true, body, headers: { [ACT_AS_HEADER]: `user:${second.userId}` } });
    // Off the board they are told nothing is there; on it, without owning it, that it is not theirs to change.
    for (const [method, url, body] of writes) expect((await asSecond(method, url, body)).status, url).toBe(404);
    upsertGrant(h.db, { userId: second.userId, department: board, role: "collaborator", grantedBy: `user:${maker.userId}` });
    for (const [method, url, body] of writes) {
      const refused = await asSecond(method, url, body);
      expect([refused.status, refused.body.code], url).toEqual([403, "not_board_owner"]);
    }
    expect((await h.as(maker, "GET", "/api/member/projects")).body.projects.find((p: { id: string }) => p.id === made.body.id))
      .toMatchObject({ name: "Trip", archived: false });
  });
});
