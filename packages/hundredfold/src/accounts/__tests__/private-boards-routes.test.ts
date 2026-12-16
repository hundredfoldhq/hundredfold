import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodedId } from "../../calendar/__tests__/private-boards-fixture.js";
import { startBoardHarness, type BoardHarness, type Member } from "./board-harness.js";

/**
 * Personal boards, boards a person makes, the private setting and employee grants (FR-075, FR-076), through the
 * operator's routes and a member's.
 */

let h: BoardHarness;
let member: Member;
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  h = await startBoardHarness();
  member = await h.join("member@example.test", "owner", "ops", "Mel Member");
  identity = await import("../../mcp/identity.js");
}, 60_000);
afterAll(async () => { await h.close(); });

const departments = async () => (await h.operator("GET", "/api/departments")).body.departments as Array<Record<string, any>>;
const row = async (slug: string) => (await departments()).find((department) => department.slug === slug);
const privacy = (slug: string) => h.db.prepare("SELECT private, personal_owner, changed_by FROM board_privacy WHERE department = ?").get(slug) as Record<string, unknown>;
const todoOn = async (department: string) =>
  (await h.operator("POST", "/api/work-items", { title: `on ${department}`, department })).body.workItem as { id: string };

describe("the personal board", () => {
  it("is made on the first ask, the same one after, and takes over no existing department", async () => {
    const { ensureDepartmentRegistered } = await import("../../work-items/store.js");
    ensureDepartmentRegistered("personal");
    const first = await h.operator("GET", "/api/boards/personal");
    expect([first.status, first.body]).toEqual([200, { department: "personal-2", prefix: expect.any(String), private: true }]);
    expect((await h.operator("GET", "/api/boards/personal")).body).toEqual(first.body);
    expect(privacy("personal-2")).toEqual({ private: 1, personal_owner: "@operator", changed_by: "@operator" });
    expect(await row("personal-2")).toMatchObject({ private: true, personal: true });
    // A board that is not private carries neither field, so a listing with no private board is as it was.
    const open = (await row("ops"))!;
    expect(["private", "personal"].filter((key) => key in open)).toEqual([]);
    // The owner is told the board is theirs; an open board carries no such mark.
    expect((await row("personal-2"))?.owned).toBe(true);
    expect((await row("ops"))?.owned).toBeUndefined();
  });

  it("of a member is theirs alone: listed to them, unknown to the operator", async () => {
    const mine = (await h.as(member, "GET", "/api/member/boards/personal")).body.department as string;
    expect(privacy(mine)).toEqual({ private: 1, personal_owner: `user:${member.userId}`, changed_by: `user:${member.userId}` });
    expect((await h.as(member, "GET", "/api/member/boards")).body.boards.find((board: any) => board.department === mine))
      .toMatchObject({ role: "owner", private: true, personal: true });
    expect(await row(mine)).toBeUndefined();
    expect((await h.operator("GET", `/api/departments/${mine}`)).status).toBe(404);
    const todo = (await h.as(member, "POST", `/api/member/boards/${mine}/todos`, { title: "walrus" })).body.workItem;
    expect((await h.operator("GET", `/api/work-items/${todo.id}`)).status).toBe(404);
  });

  it("is named to its member on their Todo, in the list, its page and its tree, and on no other board they are on", async () => {
    const mine = (await h.as(member, "GET", "/api/member/boards/personal")).body.department as string;
    const shared = (await h.as(member, "POST", "/api/member/boards", { name: "Mel shares" })).body.department as string;
    const toldOn = async (board: string) => {
      const { id } = (await h.as(member, "POST", `/api/member/boards/${board}/todos`, { title: "heron" })).body.workItem;
      const listed = (await h.as(member, "GET", `/api/member/boards/${board}/todos`)).body.workItems.find((item: any) => item.id === id);
      const page = (await h.as(member, "GET", `/api/member/todos/${id}`)).body.workItem;
      const tree = (await h.as(member, "GET", `/api/member/todos/${id}/tree`)).body.tree.root;
      return [listed, page, tree].map((item) => [item.id === id, item.personalBoard]);
    };
    expect(await toldOn(mine)).toEqual([[true, true], [true, true], [true, true]]);
    for (const board of [shared, "ops"]) expect(await toldOn(board), board).toEqual([[true, undefined], [true, undefined], [true, undefined]]);
  });

  it("of a member tells another member nothing of its Todos: not in a list, a page or a tree", async () => {
    const other = await h.join("other@example.test", "owner", "ops", "Olu Other");
    const mine = (await h.as(member, "GET", "/api/member/boards/personal")).body.department as string;
    const { id } = (await h.as(member, "POST", `/api/member/boards/${mine}/todos`, { title: "bittern" })).body.workItem;
    for (const route of [`boards/${mine}/todos`, `todos/${id}`, `todos/${id}/tree`]) {
      expect((await h.as(member, "GET", `/api/member/${route}`)).status, route).toBe(200);
      const refused = await h.as(other, "GET", `/api/member/${route}`);
      expect(refused.status, route).toBe(404);
      expect(JSON.stringify(refused.body), route).not.toMatch(/personalBoard|bittern/);
    }
  });

  it("takes a Todo from its owner alone: nobody else moves one onto it, by the move or the pen", async () => {
    const mine = (await h.as(member, "GET", "/api/member/boards/personal")).body.department as string;
    const theirs = await todoOn("ops");
    const moved = await h.operator("POST", `/api/work-items/${theirs.id}/department`, { department: mine, confirm: true });
    const version = (await h.operator("GET", `/api/work-items/${theirs.id}`)).body.workItem.version;
    const penned = await h.operator("PATCH", `/api/work-items/${theirs.id}`, {
      department: mine, confirm: true, expectedVersion: version, idempotencyKey: crypto.randomUUID(),
    });
    expect([moved, penned].map((reply) => [reply.status, reply.body.code])).toEqual([[409, "personal_board"], [409, "personal_board"]]);
    expect((await h.operator("GET", `/api/work-items/${theirs.id}`)).body.workItem.department).toBe("ops");
  });

  it("is never made not private, archived or shared", async () => {
    const mine = (await h.as(member, "GET", "/api/member/boards/personal")).body.department as string;
    const refusals = [
      await h.operator("PATCH", "/api/departments/personal-2", { private: false, confirm: true }),
      await h.operator("POST", "/api/departments/personal-2/archive", { confirm: true }),
      await h.operator("POST", "/api/boards/personal-2/invites", { email: "x@example.test", role: "viewer" }),
      await h.as(member, "PATCH", `/api/member/boards/${mine}/privacy`, { private: false, confirm: true }),
      await h.as(member, "POST", `/api/member/boards/${mine}/invites`, { email: "x@example.test", role: "viewer" }),
      await h.as(member, "PATCH", `/api/member/boards/${mine}/members/${member.userId}`, { role: "viewer" }),
      await h.as(member, "DELETE", `/api/member/boards/${mine}/members/${member.userId}`),
    ];
    expect(refusals.map((reply) => [reply.status, reply.body.code])).toEqual(refusals.map(() => [409, "personal_board"]));
  });
});

describe("a board a person makes", () => {
  it("is private, named as they wrote it, and theirs", async () => {
    const made = await h.operator("POST", "/api/boards", { name: "Side Project" });
    expect([made.status, made.body]).toEqual([201, { department: "side-project", name: "Side Project" }]);
    expect(await row("side-project")).toMatchObject({ private: true, displayName: "Side Project", selectable: true });
    expect((await h.operator("POST", "/api/boards", { name: "side project" })).body.department).toBe("side-project-2");
    expect((await h.operator("POST", "/api/boards", { name: "  " })).status).toBe(400);
  });

  it("made by a member is closed to the operator until its owner opens it, with a confirmation", async () => {
    const made = await h.as(member, "POST", "/api/member/boards", { name: "Mel's plans" });
    const slug = made.body.department as string;
    expect(made.status).toBe(201);
    expect((await h.as(member, "GET", "/api/member/boards")).body.boards.find((board: any) => board.department === slug)).toMatchObject({ role: "owner", private: true });
    const operators = await h.operator("PATCH", `/api/departments/${slug}`, { private: false, confirm: true });
    expect([operators.status, operators.body.code]).toEqual([403, "not_board_owner"]);
    const unconfirmed = await h.as(member, "PATCH", `/api/member/boards/${slug}/privacy`, { private: false });
    expect([unconfirmed.status, unconfirmed.body.code]).toEqual([409, "board_public_confirm"]);
    expect((await h.as(member, "PATCH", `/api/member/boards/${slug}/privacy`, { private: false, confirm: true })).body).toEqual({ department: slug, private: false });
    expect(privacy(slug)).toMatchObject({ private: 0 });
    expect(await row(slug)).not.toHaveProperty("private");
  });

  it("of the operator's keeps who made it private when asked to be what it already is", async () => {
    await h.operator("PATCH", "/api/departments/design", { private: true });
    h.db.prepare("UPDATE board_privacy SET changed_by = 'user:someone' WHERE department = 'design'").run();
    expect((await h.operator("PATCH", "/api/departments/design", { private: true })).status).toBe(200);
    expect(privacy("design")).toMatchObject({ changed_by: "user:someone" });
    h.db.prepare("DELETE FROM board_privacy WHERE department = 'design'").run();
  });

  it("is usable under a closed department list", async () => {
    const config = path.join(h.home, "config.yaml");
    fs.writeFileSync(config, "gateway:\n  port: 7999\n  todoDepartments:\n    allowed: [ops]\nengines:\n  default: claude\n  claude:\n    bin: claude\n    model: sonnet\n");
    try {
      const made = (await h.operator("POST", "/api/boards", { name: "Closed Policy" })).body.department as string;
      expect((await todoOn(made)).id).toBeTruthy();
      expect(await row(made)).toMatchObject({ selectable: true });
      expect((await h.operator("POST", "/api/work-items", { title: "no", department: "nowhere" })).status).toBe(400);
    } finally {
      fs.rmSync(config, { force: true });
    }
  });

  it("announces itself and every change", async () => {
    h.broadcasts.length = 0;
    const slug = (await h.operator("POST", "/api/boards", { name: "Heard" })).body.department as string;
    await h.operator("PATCH", `/api/departments/${slug}`, { private: false, confirm: true });
    expect(h.broadcasts.filter((b) => b.payload.entity === "department").map((b) => [b.payload.action, b.payload.id]))
      .toEqual([["created", slug], ["updated", slug]]);
  });
});

describe("employees on a private board", () => {
  it("are granted and removed by its owner, and only on a private board", async () => {
    const slug = (await h.operator("POST", "/api/boards", { name: "Granting" })).body.department as string;
    expect((await h.operator("PUT", `/api/boards/${slug}/employees/nobody`)).status).toBe(404);
    expect((await h.operator("PUT", `/api/boards/${slug}/employees/alice`)).body).toEqual({ employees: ["alice"] });
    expect((await h.operator("GET", `/api/boards/${slug}/employees`)).body).toEqual({ employees: ["alice"] });
    expect((await h.operator("DELETE", `/api/boards/${slug}/employees/alice`)).body).toEqual({ employees: [] });
    const open = await h.operator("PUT", "/api/boards/ops/employees/alice");
    expect([open.status, open.body.code]).toEqual([409, "board_not_private"]);
  });

  it("on a member's board are the member's to choose, not the operator's", async () => {
    const slug = (await h.as(member, "POST", "/api/member/boards", { name: "Mel grants" })).body.department as string;
    const operators = await h.operator("PUT", `/api/boards/${slug}/employees/alice`);
    expect([operators.status, operators.body.code]).toEqual([403, "not_board_owner"]);
    expect((await h.as(member, "PUT", `/api/member/boards/${slug}/employees/alice`)).body).toEqual({ employees: ["alice"] });
    expect((await h.as(member, "GET", `/api/member/boards/${slug}/employees`)).body).toEqual({ employees: ["alice"] });
  });

  it("are never lent to a personal board, and one lent before can be taken off", async () => {
    const slug = (await h.as(member, "GET", "/api/member/boards/personal")).body.department as string;
    const mine = (await h.operator("GET", "/api/boards/personal")).body.department as string;
    for (const reply of [
      await h.as(member, "PUT", `/api/member/boards/${slug}/employees/alice`),
      await h.operator("PUT", `/api/boards/${mine}/employees/alice`),
    ]) expect([reply.status, reply.body.code]).toEqual([409, "personal_board"]);
    expect((await h.as(member, "GET", `/api/member/boards/${slug}/employees`)).body).toEqual({ employees: [] });
    const { initDb } = await import("../../shared/db.js");
    initDb().prepare("INSERT INTO board_employee_grants (department, employee, granted_by, granted_at) VALUES (?, 'alice', 'x', 'x')").run(slug);
    expect((await h.as(member, "GET", `/api/member/boards/${slug}/employees`)).body).toEqual({ employees: ["alice"] });
    expect((await h.as(member, "DELETE", `/api/member/boards/${slug}/employees/alice`)).body).toEqual({ employees: [] });
  });

  it("are never one of the gateway's own, whoever asks, and one already there can be taken off", async () => {
    const slug = (await h.as(member, "POST", "/api/member/boards", { name: "Sys grants" })).body.department as string;
    const mine = (await h.operator("POST", "/api/boards", { name: "Sys grants" })).body.department as string;
    for (const reply of [
      await h.as(member, "PUT", `/api/member/boards/${slug}/employees/todo-dispatcher`),
      await h.operator("PUT", `/api/boards/${mine}/employees/todo-dispatcher`),
    ]) expect([reply.status, reply.body.code]).toEqual([409, "system_employee"]);
    expect((await h.as(member, "GET", `/api/member/boards/${slug}/employees`)).body).toEqual({ employees: [] });
    const { initDb } = await import("../../shared/db.js");
    initDb().prepare("INSERT INTO board_employee_grants (department, employee, granted_by, granted_at) VALUES (?, 'todo-dispatcher', 'x', 'x')").run(slug);
    expect((await h.as(member, "DELETE", `/api/member/boards/${slug}/employees/todo-dispatcher`)).body).toEqual({ employees: [] });
  });

  it("are held to the same rules however the path writes the board and the employee", async () => {
    const slug = (await h.as(member, "POST", "/api/member/boards", { name: "Mel encodes" })).body.department as string;
    const mine = (await h.operator("POST", "/api/boards", { name: "Encoding" })).body.department as string;
    const grant = (board: string, employee: string) => `boards/${encodedId(board)}/employees/${encodedId(employee)}`;
    for (const method of ["PUT", "DELETE"]) {
      const operators = await h.operator(method, `/api/${grant(slug, "alice")}`);
      expect([operators.status, operators.body.code], method).toEqual([403, "not_board_owner"]);
    }
    for (const reply of [await h.as(member, "PUT", `/api/member/${grant(slug, "todo-dispatcher")}`), await h.operator("PUT", `/api/${grant(mine, "todo-dispatcher")}`)]) {
      expect([reply.status, reply.body.code]).toEqual([409, "system_employee"]);
    }
    expect((await h.operator("PUT", `/api/${grant("ops", "alice")}`)).body.code).toBe("board_not_private");
    expect((await h.as(member, "PUT", `/api/member/${grant(slug, "alice")}`)).body).toEqual({ employees: ["alice"] });
    expect((await h.operator("PUT", `/api/${grant(mine, "alice")}`)).body).toEqual({ employees: ["alice"] });
    expect((await h.operator("DELETE", `/api/${grant(mine, "alice")}`)).body).toEqual({ employees: [] });
  });

  it("are never an agent's to change, nor is anything else here", async () => {
    const registry = await import("../../sessions/registry.js");
    const id = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:agent", employee: "alice" } as never).id;
    const headers = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    };
    for (const [method, url, body] of [
      ["GET", "/api/boards/personal", undefined], ["POST", "/api/boards", { name: "agent" }],
      ["PUT", "/api/boards/side-project/employees/alice", undefined], ["DELETE", "/api/boards/side-project/employees/alice", undefined],
      ["PUT", `/api/boards/${encodedId("side-project")}/employees/${encodedId("alice")}`, undefined],
      ["PATCH", "/api/departments/side-project", { private: false, confirm: true }],
    ] as const) {
      const reply = await h.request(method, url, { bearer: true, headers, ...(body ? { body } : {}) });
      expect([url, method, reply.status]).toEqual([url, method, 403]);
    }
  });
});
