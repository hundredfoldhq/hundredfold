import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, context, home, startRouteHarness, stopRouteHarness } from "./todo-route-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";

/**
 * Plan call C31: a session the gateway started for a Todo reads and acts on that one Todo of a private board, and
 * nothing else on the board. The Dispatcher hands it only to an employee on the board. `route-worker` and the
 * Dispatcher are not on it; `insider` is granted on it.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let store: Awaited<ReturnType<typeof startRouteHarness>>["workItems"];
let db: import("better-sqlite3").Database;
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  ({ registry, workItems: store } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
});
afterAll(stopRouteHarness);
beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "household");
});

const as = (sessionId: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: sessionId,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
});
const session = (employee?: string) =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, ...(employee ? { employee } : {}) } as never).id;
const todo = (title: string, parentId?: string) =>
  store.createWorkItem({ title, department: "household", createdBy: "operator", ...(parentId ? { parentId } : {}) }).id;
const status = async (who: string, url: string, method = "GET", body?: unknown) => (await call(method, url, body, as(who))).status;

/** A Todo with a parent, a sibling and a sub-task, all on the private board. */
function family() {
  const parent = todo("walrus parent");
  const own = todo("walrus own", parent);
  return { parent, own, sibling: todo("walrus sibling", parent), child: todo("walrus child", own) };
}

async function expectOneTodo(who: string, { parent, own, sibling, child }: ReturnType<typeof family>) {
  expect(await status(who, `/api/work-items/${own}`)).toBe(200);
  expect(await status(who, `/api/work-items/${own}/comments`, "POST", { body: "on it" })).toBeLessThan(300);
  for (const other of [parent, sibling, child]) {
    expect([other, await status(who, `/api/work-items/${other}`)]).toEqual([other, 404]);
    expect([other, await status(who, `/api/work-items/${other}/comments`, "POST", { body: "no" })]).toEqual([other, 404]);
  }
  for (const url of [`/api/work-items/${own}/tree`, `/api/work-items/trees?ids=${own}`]) {
    const { body } = await call("GET", url, undefined, as(who));
    const tree = body.tree ?? body.trees[own];
    expect([url, tree.root.id, tree.root.children, Object.values(tree.totals).reduce((a: number, b) => a + Number(b), 0)]).toEqual([url, own, [], 1]);
  }
  expect((await call("GET", "/api/work-items?sprint=all&department=household", undefined, as(who))).body.workItems).toEqual([]);
}

const STARTS: Array<[string, (id: string) => Promise<string>]> = [
  ["a Dispatch press", async (id) => (await call("POST", `/api/work-items/${id}/dispatch`, {})).body.sessionId],
  ["the board walk", async (id) => {
    const { startTodoDispatcher } = await import("../todo-dispatch.js");
    const started = startTodoDispatcher(store.getWorkItem(id)!, context, { actor: "board-walk", transportMeta: { startedBy: "board-walk" } });
    return (started as { body: { sessionId: string } }).body.sessionId;
  }],
  ["a re-dispatch", async (id) => {
    const { redispatchTodo } = await import("../todo-redispatch.js");
    const { transition } = await import("../../work-items/transitions.js");
    transition(id, "executing", "operator");
    const result = redispatchTodo(id, context, "start again");
    expect(result, JSON.stringify(result)).not.toHaveProperty("unavailable");
    return registry.listSessionsByWorkItem(id)[0].id;
  }],
];

describe("a Dispatcher the gateway started on a private Todo", () => {
  it.each(STARTS)("reads and acts on that Todo alone, started by %s", async (_path, start) => {
    const todos = family();
    await expectOneTodo(await start(todos.own), todos);
  });

  it("cannot hand it to an agent who is not on the board", async () => {
    const todos = family();
    const dispatcher = (await call("POST", `/api/work-items/${todos.own}/dispatch`, {})).body.sessionId as string;
    const reply = await call("POST", "/api/delegations", { workItemId: todos.own, employee: "route-worker", task: "do it" }, as(dispatcher));
    expect([reply.status, reply.body.code]).toEqual([409, "private_board_member"]);
    expect(registry.listSessionsByWorkItem(todos.own).map((s) => s.employee)).toEqual(["todo-dispatcher"]);
  });

  it("is told whose department the work is, while a session of an agent who is not on the board is not", async () => {
    clearPrivacy(db);
    makePrivate(db, "platform");
    const own = store.createWorkItem({ title: "walrus platform", department: "platform", createdBy: "operator" }).id;
    const elsewhere = store.createWorkItem({ title: "open", department: "household", createdBy: "operator" }).id;
    const dispatched = async (id: string) => (await call("POST", `/api/work-items/${id}/dispatch`, {})).body.sessionId as string;
    const told = async (who: string) => {
      const org = (await call("GET", "/api/org", undefined, as(who))).body;
      const rows = (await call("GET", "/api/departments", undefined, as(who))).body.departments as Array<{ slug: string; todoCount: number }>;
      return {
        insider: org.employees.find((employee: { name: string }) => employee.name === "insider").department,
        one: (await call("GET", "/api/org/employees/insider", undefined, as(who))).body.department,
        listed: rows.filter((row) => row.slug === "platform").map((row) => row.todoCount),
      };
    };
    const dispatcher = await dispatched(own);
    expect(await told(dispatcher)).toEqual({ insider: "platform", one: "platform", listed: [0] });
    expect((await call("GET", `/api/work-items/${own}`, undefined, as(dispatcher))).body.workItem.department).toBe("platform");
    const untold = { insider: "", one: "", listed: [] };
    // Another Todo's Dispatcher is started for nothing on this board.
    expect(await told(await dispatched(elsewhere))).toEqual(untold);
    expect(await told(session("todo-dispatcher"))).toEqual(untold);
  });

  it("hands it to an agent on the board", async () => {
    grantEmployee(db, "household", "insider");
    const { own } = family();
    const dispatcher = (await call("POST", `/api/work-items/${own}/dispatch`, {})).body.sessionId as string;
    const reply = await call("POST", "/api/delegations", { workItemId: own, employee: "insider", task: "do it" }, as(dispatcher));
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    expect(await status(reply.body.sessionId, `/api/work-items/${own}`)).toBe(200);
  });

  it("grants a non-member nothing by a brief landed in its session, even from the Dispatcher", async () => {
    const todos = family();
    const dispatcher = (await call("POST", `/api/work-items/${todos.own}/dispatch`, {})).body.sessionId as string;
    const live = session("route-worker");
    store.linkSession(todos.own, live, null);
    const { recordLandedBrief } = await import("../../work-items/employee-session-delegation.js");
    recordLandedBrief({ briefKey: `delegation:${live}`, workItemId: todos.own, employee: "route-worker", sessionId: live, delegatorSessionId: dispatcher });
    expect(await status(live, `/api/work-items/${todos.own}`)).toBe(404);
  });

  it("grants nothing to a session that links itself, even one the Dispatcher spawned", async () => {
    const { own } = family();
    const dispatcher = (await call("POST", `/api/work-items/${own}/dispatch`, {})).body.sessionId as string;
    const spawned = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:spawned", employee: "route-worker", parentSessionId: dispatcher } as never).id;
    for (const [url, body] of [
      [`/api/work-items/${own}/status`, { status: "executing" }],
      [`/api/work-items/${own}/sessions/${spawned}/reattach`, {}],
    ] as const) {
      expect([url, await status(spawned, url, "POST", body)]).toEqual([url, 404]);
    }
    // And were such a link there all the same, it is not a delegation.
    store.linkSession(own, spawned, `session:${spawned}`);
    expect(await status(spawned, `/api/work-items/${own}`)).toBe(404);
  });

  it("grants nothing for a brief such a member lands in a session already on the Todo", async () => {
    const { own } = family();
    const live = session("route-worker");
    store.linkSession(own, live, null);
    const { delegatorsOf, recordLandedBrief } = await import("../../work-items/employee-session-delegation.js");
    recordLandedBrief({ briefKey: `delegation:${live}`, workItemId: own, employee: "route-worker", sessionId: live, delegatorSessionId: session("insider") });
    expect(delegatorsOf(own, live)).toHaveLength(1);
    expect(await status(live, `/api/work-items/${own}`)).toBe(404);
  });

  it("grants nothing for a link anything else made", async () => {
    const { own } = family();
    const delegator = session("route-worker");
    const linked = session("route-worker");
    const spawnedByOther = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:kid", employee: "route-worker", parentSessionId: delegator } as never).id;
    const namedLikeIt = session("todo-dispatcher");
    for (const id of [linked, spawnedByOther, namedLikeIt]) {
      store.linkSession(own, id, null);
      expect([id, await status(id, `/api/work-items/${own}`)]).toEqual([id, 404]);
    }
  });

  it("is lost when the session no longer works that Todo", async () => {
    const { own, sibling } = family();
    const dispatcher = (await call("POST", `/api/work-items/${own}/dispatch`, {})).body.sessionId as string;
    store.linkSession(sibling, dispatcher, null);
    expect([await status(dispatcher, `/api/work-items/${own}`), await status(dispatcher, `/api/work-items/${sibling}`)]).toEqual([404, 404]);
  });
});

describe("the sessions under a Todo", () => {
  it("leave out one working a Todo the reader may not see", async () => {
    const open = store.createWorkItem({ title: "open work", department: "platform", createdBy: "operator" }).id;
    const top = session("route-worker");
    store.linkSession(open, top, null);
    const under = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:under", title: "walrus under", parentSessionId: top } as never).id;
    store.linkSession(todo("walrus private"), under, null);
    const tree = await call("GET", `/api/work-items/${open}/sessions?tree=1`, undefined, as(session("route-worker")));
    expect(tree.status).toBe(200);
    expect(JSON.stringify(tree.body)).toContain(top);
    expect(JSON.stringify(tree.body)).not.toContain(under);
  });
});
