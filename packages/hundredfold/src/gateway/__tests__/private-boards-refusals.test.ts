import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, context, firstUserMessage, home, startRouteHarness, stopRouteHarness } from "./todo-route-harness.js";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";

/**
 * A Todo on a personal board is never given to an employee, by any route (SC-009), and on another private board only an
 * employee on the board takes it (FR-070). `household` is private here; `route-worker` is not on it, `insider` is once
 * granted.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");
fs.writeFileSync(path.join(home, "org", "resident.yaml"),
  "name: resident\ndisplayName: Resident\ndepartment: household\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let store: Awaited<ReturnType<typeof startRouteHarness>>["workItems"];
let db: import("better-sqlite3").Database;
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  ({ registry, workItems: store } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
}, 60_000);
afterAll(stopRouteHarness);
beforeEach(() => clearPrivacy(db));

const personal = () => makePrivate(db, "household", { personalOwner: "@operator" });
const shared = () => makePrivate(db, "household");

const as = (sessionId: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: sessionId,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
});
const session = (employee?: string) =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, ...(employee ? { employee } : {}) } as never).id;
const todo = (title: string, extra: Record<string, unknown> = {}) =>
  store.createWorkItem({ title, department: "household", createdBy: "operator", ...extra }).id;
const assignee = (id: string) => store.getWorkItem(id)!.assignee;
const employeesOn = (id: string) => registry.listSessionsByWorkItem(id).map((s) => s.employee);

async function employee(name: string) {
  const { orgRegistry } = await import("../org-registry.js");
  return orgRegistry(context.getConfig()).get(name)!;
}
async function wake(workItemId: string, name: string) {
  const { wakeEmployeeOnTodo } = await import("../todo-employee-session.js");
  return wakeEmployeeOnTodo(context, {
    workItemId, employee: await employee(name), message: "look at this", displayMessage: "look", deliveryKind: "wake",
    sourceAttempt: `test:${Math.random()}`, role: "consult", actor: "operator", title: "wake",
  } as never);
}

describe("a Todo on a personal board is never dispatched", () => {
  beforeEach(personal);

  it("by the Dispatch button", async () => {
    const id = todo("mine");
    const reply = await call("POST", `/api/work-items/${id}/dispatch`, {});
    expect([reply.status, reply.body.code]).toEqual([409, "personal_board"]);
    expect(employeesOn(id)).toEqual([]);
  });

  it("by the board walk: it refuses every automatic start, and its digest never holds the Todo", async () => {
    const id = todo("mine", { status: "backlog" });
    const { listOpenTodos, noAutoStartReason, walkableTodo } = await import("../../board-walk/board.js");
    expect(noAutoStartReason(store.getWorkItem(id)!)).toBe("on a personal board");
    expect(walkableTodo(id)).toBeUndefined();
    expect(listOpenTodos().map((item) => item.id)).not.toContain(id);
    const { startTodoDispatcher } = await import("../todo-dispatch.js");
    startTodoDispatcher(store.getWorkItem(id)!, context, { actor: "board-walk" });
    expect(employeesOn(id)).toEqual([]);
  });

  it("by delegation to an existing Todo, to an employee or a bare engine", async () => {
    const id = todo("mine");
    for (const body of [{ employee: "route-worker" }, { engine: "codex" }]) {
      const reply = await call("POST", "/api/delegations", { workItemId: id, task: "do it", ...body });
      expect([reply.status, reply.body.code]).toEqual([409, "personal_board"]);
    }
    expect([assignee(id), employeesOn(id), store.getWorkItem(id)!.department]).toEqual([null, [], "household"]);
  });

  it("by waking an employee on it", async () => {
    const id = todo("mine");
    expect(await wake(id, "route-worker")).toMatchObject({ ok: false });
    expect(employeesOn(id)).toEqual([]);
  });

  it("by a comment that mentions one", async () => {
    const id = todo("mine");
    const { routeTodoComment } = await import("../todo-comment-routing.js");
    const { addComment } = await import("../../work-items/comments.js");
    routeTodoComment(context, addComment({ workItemId: id, body: "@route-worker please", author: "operator", authorKind: "operator" } as never));
    expect(employeesOn(id)).toEqual([]);
  });

  it("by a delivery into a session already running", async () => {
    const id = todo("mine");
    const live = registry.getSession(session("route-worker"))!;
    const { deliverIntoSessionOutcome } = await import("../todo-employee-session.js");
    expect(deliverIntoSessionOutcome(live, { workItemId: id, message: "do it", displayMessage: "d", deliveryKind: "wake", sourceAttempt: "p1" } as never)).toBe("private");
    expect(registry.getMessages(live.id)).toEqual([]);
  });

  it("by a capture landing on it", async () => {
    const id = todo("mine");
    const shaper = session("route-worker");
    // It acts for the operator, so it reads the board; it is still an employee's session landing on a Todo.
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    recordRequester(db, shaper, { person: "@operator", source: "started", scopeBoard: null });
    expect((await call("GET", `/api/work-items/${id}`, undefined, as(shaper))).status).toBe(200);
    const reply = await call("POST", `/api/work-items/${id}/capture-landing`, {}, as(shaper));
    expect([reply.status, reply.body.code]).toEqual([409, "personal_board"]);
    expect(employeesOn(id)).toEqual([]);
  });
});

describe("what a Todo says of its board, so that no screen offers to give it to an employee", () => {
  const at = new Date(Date.now() + 86_400_000).toISOString();
  const seen = async (id: string, root = id) => {
    const listed = (await call("GET", "/api/work-items?limit=200")).body.workItems.find((row: { id: string }) => row.id === id);
    const detail = (await call("GET", `/api/work-items/${id}`)).body;
    const node = (await call("GET", `/api/work-items/${root}/tree`)).body.tree.root;
    const inTree = node.id === id ? node : node.children.find((child: { id: string }) => child.id === id);
    return { flags: [listed, detail.workItem, inTree].map((row) => row.personalBoard), armed: [listed.scheduledDispatch, detail.scheduledDispatch].map(Boolean) };
  };

  it("is flagged in a list, its page and its tree, by the board of its root and not by its own department", async () => {
    personal();
    const mine = todo("mine");
    const childElsewhere = store.createWorkItem({ title: "step", parentId: mine, department: "platform", createdBy: "operator" }).id;
    const open = store.createWorkItem({ title: "open", department: "platform", createdBy: "operator" }).id;
    const openChild = store.createWorkItem({ title: "open step", parentId: open, department: "household", createdBy: "operator" }).id;
    expect((await seen(mine)).flags).toEqual([true, true, true]);
    expect((await seen(childElsewhere, mine)).flags).toEqual([true, true, true]);
    expect((await seen(open)).flags).toEqual([undefined, undefined, undefined]);
    expect((await seen(openChild, open)).flags).toEqual([undefined, undefined, undefined]);
  });

  it("is not flagged on a private board that is nobody's own, nor on a board that only has the name", async () => {
    shared();
    makePrivate(db, "personal");
    const named = store.createWorkItem({ title: "named", department: "personal", createdBy: "operator" }).id;
    for (const id of [todo("ours"), named]) expect((await seen(id)).flags).toEqual([undefined, undefined, undefined]);
  });

  it("is said to nobody who may not open the Todo, though they read one it is related to", async () => {
    personal();
    grantEmployee(db, "household", "insider");
    const mine = todo("mine");
    const open = store.createWorkItem({ title: "open", department: "platform", createdBy: "operator" }).id;
    expect((await call("POST", `/api/work-items/${mine}/relations`, { kind: "blocks", dstId: open })).status).toBeLessThan(300);
    const told = async (employeeName: string) => {
      const headers = as(session(employeeName));
      const paths = [`/api/work-items/${mine}`, `/api/work-items/${mine}/tree`, `/api/work-items/${open}`, "/api/work-items?limit=200", "/api/work-items?department=household"];
      const replies = await Promise.all(paths.map(async (url) => JSON.stringify((await call("GET", url, undefined, headers)).body)));
      return replies.map((reply) => [reply.includes(mine), reply.includes("personalBoard")]);
    };
    const [, , related, , asked] = await told("insider");
    expect([related![0], asked]).toEqual([true, [true, true]]);
    expect((await told("route-worker")).slice(2)).toEqual([[false, false], [false, false], [false, false]]);
    expect((await told("route-worker")).some(([, flagged]) => flagged)).toBe(false);
  });

  it("no longer says a dispatch is set once the Todo is on a personal board, where it would start nothing", async () => {
    const id = todo("armed", { status: "backlog" });
    expect((await call("POST", `/api/work-items/${id}/dispatch`, { at })).status).toBeLessThan(300);
    expect((await seen(id)).armed).toEqual([true, true]);
    personal();
    expect((await seen(id)).armed).toEqual([false, false]);
  });
});

describe("a Todo on another private board", () => {
  beforeEach(shared);

  it("is not dispatched to an assignee who is not on the board", async () => {
    const id = todo("ours", { assignee: "route-worker" });
    const reply = await call("POST", `/api/work-items/${id}/dispatch`, {});
    expect([reply.status, reply.body.code]).toEqual([409, "private_board_member"]);
    expect(employeesOn(id)).toEqual([]);
  });

  it("is not delegated to, or woken for, an employee who is not on the board", async () => {
    const id = todo("ours");
    for (const body of [{ employee: "route-worker" }, { engine: "codex" }]) {
      const reply = await call("POST", "/api/delegations", { workItemId: id, task: "do it", ...body });
      expect([reply.status, reply.body.code]).toEqual([409, "private_board_member"]);
    }
    expect(await wake(id, "route-worker")).toMatchObject({ ok: false });
    expect([assignee(id), employeesOn(id)]).toEqual([null, []]);
  });

  it("keeps a mention out of an outsider's own session on the Todo, even one that may read it", async () => {
    const owner = session("route-worker");
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    recordRequester(db, owner, { person: "@operator", source: "started", scopeBoard: null });
    const id = todo("ours", { source: "session", sourceRef: `session:${owner}:1` });
    const { owningEmployeeSession } = await import("../../work-items/todo-owner-session.js");
    expect(owningEmployeeSession(store.getWorkItem(id)!, "route-worker")?.id).toBe(owner);
    const { routeTodoComment } = await import("../todo-comment-routing.js");
    const { addComment } = await import("../../work-items/comments.js");
    routeTodoComment(context, addComment({ workItemId: id, body: "@route-worker please", author: "operator", authorKind: "operator" } as never));
    expect(db.prepare("SELECT 1 FROM callback_deliveries WHERE target_session_id = ?").all(owner)).toEqual([]);
    expect(employeesOn(id)).toEqual([]);
  });

  it("goes to an employee on the board, and stays on it", async () => {
    grantEmployee(db, "household", "insider");
    const id = todo("ours");
    const reply = await call("POST", "/api/delegations", { workItemId: id, employee: "insider", task: "do it" });
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    // The delegate is in another department: the Todo must not follow them off the private board.
    expect([assignee(id), store.getWorkItem(id)!.department]).toEqual(["insider", "household"]);
    expect(firstUserMessage(registry, reply.body.sessionId)).toMatch(/^PRIVATE BOARD "household"/);
    const dispatched = todo("ours too", { assignee: "insider" });
    const started = await call("POST", `/api/work-items/${dispatched}/dispatch`, {});
    expect(firstUserMessage(registry, started.body.sessionId)).toMatch(/^PRIVATE BOARD "household"/);
  });
});

describe("the board walk and another private board", () => {
  beforeEach(shared);

  it("sees none of it: not the Todo, its count in review, or a relation to it", async () => {
    const hidden = todo("ours", { status: "backlog" });
    const reviewing = todo("ours in review", { status: "in_review" });
    const open = store.createWorkItem({ title: "open", department: "platform", createdBy: "operator", status: "backlog" } as never);
    const { addRelation } = await import("../../work-items/relations.js");
    addRelation(open.id, hidden, "relates", "operator");
    const { digestTodo, listOpenTodos, listWalkable, walkableTodo } = await import("../../board-walk/board.js");
    expect([hidden, reviewing].map(walkableTodo)).toEqual([undefined, undefined]);
    expect(listOpenTodos().map((item) => item.id)).not.toContain(hidden);
    expect(listWalkable("in_review").map((item) => item.id)).not.toContain(reviewing);
    expect((await digestTodo(store.getWorkItem(open.id)!, { resolveLink: async (url) => ({ url }) as never })).relations).toEqual([]);
  });
});

describe("moving a Todo between boards", () => {
  beforeEach(shared);
  const root = () => store.createWorkItem({ title: "company work", department: "platform", createdBy: "operator" }).id;
  const reparent = (id: string, parentId: string | null, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    call("PUT", `/api/work-items/${id}/parent`, { parentId, ...extra }, headers);

  it("by reparenting under a shared root needs the board's owner and a confirmation", async () => {
    grantEmployee(db, "household", "insider");
    const id = todo("ours", { assignee: "insider" });
    const parent = store.createWorkItem({ title: "company work", department: "platform", assignee: "insider", createdBy: "operator" }).id;
    for (const [headers, extra] of [[as(session("insider")), { confirm: true }], [{}, {}]] as const) {
      const refused = await reparent(id, parent, extra, headers);
      expect([refused.status, refused.body.code]).toEqual([409, "private_board_move"]);
    }
    expect(store.getWorkItem(id)!.parentId).toBeNull();
    expect((await reparent(id, parent, { confirm: true })).status).toBe(200);
  });

  it("by detaching a sub-task from a private root onto its own open department", async () => {
    const parent = todo("ours");
    const child = todo("ours sub", { parentId: parent });
    db.prepare("UPDATE work_items SET department = 'platform' WHERE id = ?").run(child);
    const refused = await reparent(child, null);
    expect([refused.status, refused.body.code]).toEqual([409, "private_board_move"]);
    expect((await reparent(child, null, { confirm: true })).status).toBe(200);
  });

  it("by the department move and the pen", async () => {
    const moved = todo("ours");
    const edited = todo("ours too");
    const move = (confirm?: boolean) => call("POST", `/api/work-items/${moved}/department`, { department: "platform", ...(confirm ? { confirm } : {}) });
    const pen = (confirm?: boolean) => {
      const version = store.getWorkItem(edited)!.version;
      return call("PATCH", `/api/work-items/${edited}`, { department: "platform", expectedVersion: version, ...(confirm ? { confirm } : {}) });
    };
    for (const attempt of [move, pen]) {
      const refused = await attempt();
      expect([refused.status, refused.body.code]).toEqual([409, "private_board_move"]);
      expect((await attempt(true)).status).toBe(200);
    }
    expect([moved, edited].map((id) => store.getWorkItem(id)!.department)).toEqual(["platform", "platform"]);
  });

  it("onto a personal board is the owner's alone", async () => {
    clearPrivacy(db);
    makePrivate(db, "household", { personalOwner: "@operator" });
    const id = root();
    const parent = todo("mine");
    const refused = await reparent(id, parent, { confirm: true }, as(session("route-worker")));
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(store.getWorkItem(id)!.parentId).toBeNull();
    expect((await reparent(id, parent)).status).toBe(200);
  });
});

describe("the private-board notice", () => {
  beforeEach(() => {
    shared();
    grantEmployee(db, "household", "insider");
  });

  it("opens the brief for a new Todo when the delegator holds private content", async () => {
    const delegator = session("insider");
    markSession(db, delegator, "household");
    // A marked session hands new work only to someone on the board (FR-078), whose Todo is then minted on it.
    const reply = await call("POST", "/api/delegations", { employee: "resident", task: "tidy the list", title: "tidy" }, as(delegator));
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    expect(firstUserMessage(registry, reply.body.sessionId)).toMatch(/^PRIVATE BOARD "household"/);
  });

  it("opens every answer that carries private content, and no other", async () => {
    const id = todo("ours");
    const open = store.createWorkItem({ title: "open", department: "platform", createdBy: "operator" }).id;
    const who = as(session("insider"));
    await call("POST", `/api/work-items/${id}/comments`, { body: "a note" }, who);
    for (const url of [`/api/work-items/${id}`, `/api/work-items/${id}/comments`, "/api/work-items?sprint=all&department=household"]) {
      const { body } = await call("GET", url, undefined, who);
      expect([url, Object.keys(body)[0]]).toEqual([url, "privateNotice"]);
    }
    expect((await call("GET", `/api/work-items/${open}`, undefined, who)).body).not.toHaveProperty("privateNotice");
    // People in the app are not instructed.
    expect((await call("GET", `/api/work-items/${id}`)).body).not.toHaveProperty("privateNotice");
  });
});
