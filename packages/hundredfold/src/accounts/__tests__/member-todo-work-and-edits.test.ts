import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-todo-work-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: false }));

/**
 * The Todo page of a board member links to the work their own employee did on it, and a comment an employee wrote that its member
 * (or an owner) edits says who edited it while its author stays the employee.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let w: typeof import("./personal-world.js");
let cleo: Member;
let bo: Member;
let registry: typeof import("../../sessions/registry.js");
let comments: typeof import("../../work-items/comments.js");

const PLANNER = "work-link-planner";
const BOS = "work-link-bos-planner";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-work@example.test", "viewer", "ops", "Cleo");
  bo = await h.join("bo-work@example.test", "collaborator", "ops", "Bo");
  for (const [m, name] of [[cleo, PLANNER], [bo, BOS]] as const) {
    const board = (await h.as(m, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, `user:${m.userId}`, name);
  }
  await w.reloadOrg(h);
  registry = await import("../../sessions/registry.js");
  comments = await import("../../work-items/comments.js");
}, 120_000);
afterAll(async () => { await h?.close(); });

const mine = (method: string, url: string, body?: unknown) => h.as(cleo, method, url, body);
const heldChat = (m: Member, employee: string): string => registry.createSession({
  engine: "claude", source: "web", sourceRef: `work-link:${Math.random()}`, sessionKey: `work-link:${Math.random()}`, employee, model: "sonnet", people: [`user:${m.userId}`],
} as never).id;
const plainChat = (employee: string): string => registry.createSession({
  engine: "claude", source: "web", sourceRef: `work-link-plain:${Math.random()}`, sessionKey: `work-link-plain:${Math.random()}`, employee, people: ["@operator"],
} as never).id;
const link = (sessionId: string, todoId: string, role = "execute"): void => {
  h.db.prepare("UPDATE sessions SET work_item_id = ?, work_item_role = ? WHERE id = ?").run(todoId, role, sessionId);
};

async function ownTodo(title: string): Promise<string> {
  const board = (await mine("GET", "/api/member/boards/personal")).body.department as string;
  const made = await mine("POST", `/api/member/boards/${board}/todos`, { title });
  expect(made.status, made.text).toBe(201);
  return made.body.workItem.id as string;
}

describe("the work of a member's own employee, on their Todo", () => {
  it("lists the member's own employee's sessions on the Todo, newest first, and opens each as the member's chat", async () => {
    const todo = await ownTodo("Plan the week");
    const older = heldChat(cleo, PLANNER);
    const newer = heldChat(cleo, PLANNER);
    link(older, todo);
    link(newer, todo);
    h.db.prepare("UPDATE sessions SET last_activity = '2030-01-01T00:00:00.000Z' WHERE id = ?").run(older);
    h.db.prepare("UPDATE sessions SET last_activity = '2031-01-01T00:00:00.000Z' WHERE id = ?").run(newer);
    const read = await mine("GET", `/api/member/todos/${todo}`);
    expect(read.status, read.text).toBe(200);
    expect(read.body.employeeWork.map((entry: { chat: string }) => entry.chat)).toEqual([newer, older]);
    expect(Object.keys(read.body.employeeWork[0]).sort()).toEqual(["chat", "employeeName", "lastActivity", "status"]);
    for (const entry of read.body.employeeWork) {
      const opened = await mine("GET", `/api/member/chats/${entry.chat}`);
      expect(opened.status, opened.text).toBe(200);
      expect(opened.body.chat).toMatchObject({ kind: "todo-work", todo: { id: todo } });
    }
  });

  it("names no other session on the Todo: a company employee's, another member's employee's, a consult, one that was never held", async () => {
    const todo = await ownTodo("Plan the month");
    const own = heldChat(cleo, PLANNER);
    const company = plainChat("alice");
    const others = heldChat(bo, BOS);
    const consult = heldChat(cleo, PLANNER);
    const unheld = heldChat(cleo, PLANNER);
    h.db.prepare("DELETE FROM held_sessions WHERE session_id = ?").run(unheld);
    link(own, todo);
    link(company, todo);
    link(others, todo);
    link(consult, todo, "consult");
    link(unheld, todo);
    const read = await mine("GET", `/api/member/todos/${todo}`);
    expect(read.body.employeeWork.map((entry: { chat: string }) => entry.chat)).toEqual([own]);
    for (const hidden of [company, others, consult, unheld]) {
      // Not listed, and the chat route answers for them as for an id nobody made.
      expect(read.text.includes(hidden), hidden).toBe(false);
    }
    const madeUp = await mine("GET", "/api/member/chats/11111111-2222-4333-8444-555555555555");
    for (const hidden of [company, others, unheld]) {
      const answered = await mine("GET", `/api/member/chats/${hidden}`);
      expect(answered.status).toBe(madeUp.status);
      expect(answered.text).toBe(madeUp.text);
    }
  });

  it("tells a session that waits for the engine check as the chat it opens does: idle, not an error", async () => {
    const todo = await ownTodo("Waiting for the check");
    const waiting = heldChat(cleo, PLANNER);
    link(waiting, todo);
    const { BEING_CHECKED } = await import("../../sessions/held/version-gate.js");
    registry.updateSession(waiting, { status: "error", lastError: BEING_CHECKED });
    const read = await mine("GET", `/api/member/todos/${todo}`);
    expect(read.body.employeeWork[0]).toMatchObject({ chat: waiting, status: "idle" });
    expect((await mine("GET", `/api/member/chats/${waiting}`)).body.chat.status).toBe("idle");
  });

  it("is an empty list for a Todo no employee of theirs worked", async () => {
    const todo = await ownTodo("Nobody on it");
    const read = await mine("GET", `/api/member/todos/${todo}`);
    expect(read.body.employeeWork).toEqual([]);
  });
});

describe("an employee's comment that is edited", () => {
  async function employeeComment(todo: string): Promise<string> {
    const session = heldChat(cleo, PLANNER);
    link(session, todo);
    return comments.addComment({ workItemId: todo, body: "First draft", author: `user:${cleo.userId}`, authorKind: "system", sessionId: session }).id;
  }

  it("records the member as its editor when the member edits it, and keeps the employee as its author", async () => {
    const todo = await ownTodo("Edited by the member");
    const id = await employeeComment(todo);
    const edit = await mine("PATCH", `/api/member/todos/${todo}/comments/${id}`, { body: "Second draft" });
    expect(edit.status, edit.text).toBe(200);
    expect(edit.body.comment).toMatchObject({ body: "Second draft", editedBy: `user:${cleo.userId}` });
    expect(edit.body.comment.authorLabel).toMatch(/\(for Cleo, a board member\)/);
    const read = await mine("GET", `/api/member/todos/${todo}/comments`);
    expect(read.body.comments[0]).toMatchObject({ id, editedBy: `user:${cleo.userId}` });
    expect(read.body.comments[0].editedAt).not.toBeNull();
    expect(read.text).not.toMatch(/"sessionId"/);
  });

  it("records the operator as its editor, and an owner reads it with the same words", async () => {
    // A personal board is nobody's to read but the member's, so the owner's edit is on a shared board both read.
    const todo = (await import("../../work-items/store.js")).createWorkItem({ title: "Edited by the owner", department: "ops" }).id;
    const id = await employeeComment(todo);
    const edit = await h.operator("PATCH", `/api/work-items/${todo}/comments/${id}`, { body: "Owner's fix" });
    expect(edit.status, edit.text).toBe(200);
    expect(edit.body.comment).toMatchObject({ editedBy: "operator", author: `user:${cleo.userId}` });
    const owner = await h.operator("GET", `/api/work-items/${todo}/comments`);
    expect(owner.body.comments[0]).toMatchObject({ id, editedBy: "operator" });
    expect(owner.body.comments[0].authorLabel).toMatch(/\(for Cleo, a board member\)/);
    const member = await mine("GET", `/api/member/todos/${todo}/comments`);
    expect(member.body.comments[0]).toMatchObject({ id, editedBy: "operator" });
  });

  it("records nobody for a member's own comment edited by the member, or an operator comment edited by the operator", async () => {
    const todo = await ownTodo("Plain edits");
    const own = (await mine("POST", `/api/member/todos/${todo}/comments`, { body: "Mine" })).body.comment.id as string;
    const edited = await mine("PATCH", `/api/member/todos/${todo}/comments/${own}`, { body: "Mine, again" });
    expect(edited.body.comment.editedBy).toBeUndefined();
    const shared = (await import("../../work-items/store.js")).createWorkItem({ title: "Plain edits, shared", department: "ops" }).id;
    const op = (await h.operator("POST", `/api/work-items/${shared}/comments`, { body: "Operator's" })).body.comment.id as string;
    const opEdit = await h.operator("PATCH", `/api/work-items/${shared}/comments/${op}`, { body: "Operator's, again" });
    expect(opEdit.body.comment.editedBy).toBeUndefined();
  });

  it("is cleared when the employee's own session edits it again, and never set by that session", async () => {
    const todo = await ownTodo("Edited back");
    const session = heldChat(cleo, PLANNER);
    link(session, todo);
    const id = comments.addComment({ workItemId: todo, body: "Draft", author: `user:${cleo.userId}`, authorKind: "system", sessionId: session }).id;
    const asMember = { author: `user:${cleo.userId}`, authorKind: "system" as const, operator: false };
    expect(comments.editComment(id, "By hand", asMember).editedBy).toBe(`user:${cleo.userId}`);
    expect(comments.getComment(id)?.editedBy).toBe(`user:${cleo.userId}`);
    expect(comments.editComment(id, "By its employee", { ...asMember, sessionId: session }).editedBy).toBeUndefined();
    expect(comments.getComment(id)?.editedBy).toBeUndefined();
  });
});
