import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, home, startRouteHarness, stopRouteHarness } from "./todo-route-harness.js";
import { clearPrivacy, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";

/** Research R15: who each kind of session acts for, and what that lets it read. */

fs.mkdirSync(path.join(home, "org", "vault"), { recursive: true });
fs.writeFileSync(path.join(home, "org", "vault", "scoped-hand.yaml"),
  "name: scoped-hand\ndisplayName: Scoped\ndepartment: vault\nrank: employee\nengine: claude\nmodel: opus\npersona: test\n");
fs.writeFileSync(path.join(home, "org", "vault", "department.yaml"), "name: vault\nscope: scoped\n");

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let store: Awaited<ReturnType<typeof startRouteHarness>>["workItems"];
let db: import("better-sqlite3").Database;
let identity: typeof import("../../mcp/identity.js");
let requesters: typeof import("../../calendar/privacy/requesters.js");
let ann: string;
let bea: string;

beforeAll(async () => {
  ({ registry, workItems: store } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  requesters = await import("../../calendar/privacy/requesters.js");
  const { createUser } = await import("../../accounts/users.js");
  const user = (name: string) => createUser(db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator" }).id;
  [ann, bea] = [user("ann"), user("bea")];
});
afterAll(stopRouteHarness);
beforeEach(() => clearPrivacy(db));

/** Tool-call headers for an existing session. */
const as = (sessionId: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: sessionId,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
});
const session = (employee?: string) =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, ...(employee ? { employee } : {}) } as never).id;
const requester = (id: string) => requesters.requesterOf(db, id);
const todo = (title: string, department: string) => store.createWorkItem({ title, department, createdBy: "operator" }).id;

async function spawn(body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<string> {
  const reply = await call("POST", "/api/sessions", { prompt: "hello", ...body }, headers);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.id as string;
}

describe("a session a person starts in the app", () => {
  it("acts for the operator", async () => {
    expect(requester(await spawn({}))).toEqual({ person: "@operator", source: "started", scopeBoard: null });
  });
});

describe("a spawned or delegated session", () => {
  it("inherits the calling session's person and scope, never a named parent's", async () => {
    const scoped = session();
    requesters.recordRequester(db, scoped, { person: `user:${ann}`, source: "dispatch", scopeBoard: "household" });
    const operators = await spawn({});
    for (const body of [{}, { parentSessionId: operators }]) {
      expect(requester(await spawn(body, as(scoped)))).toEqual({ person: `user:${ann}`, source: "inherited", scopeBoard: "household" });
    }
  });

  it("acts for nobody when the caller does", async () => {
    expect(requester(await spawn({}, as(session())))).toBeUndefined();
  });

  it("inherits through a delegation", async () => {
    const delegator = session("route-worker");
    requesters.recordRequester(db, delegator, requesters.startedRequester(undefined));
    const work = todo("hand this on", "platform");
    expect((await call("POST", `/api/work-items/${work}/assign`, { assignee: "route-worker" })).status).toBe(200);
    const reply = await call("POST", "/api/delegations", { workItemId: work, employee: "route-worker", task: "do it" }, as(delegator));
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    expect(requester(reply.body.sessionId)).toEqual({ person: "@operator", source: "inherited", scopeBoard: null });
  });
});

describe("a session dispatched on a Todo", () => {
  it("acts for its human assignee on that board only, so it cannot read their personal Todo", async () => {
    const shared = todo("shared chore", "household");
    const personal = todo("bea's diary", "beas-own");
    const { writeTodoPerson } = await import("../../work-items/todo-people.js");
    writeTodoPerson(db, shared, `user:${bea}`, "operator", new Date().toISOString());
    makePrivate(db, "beas-own", { personalOwner: `user:${bea}` });
    const reply = await call("POST", `/api/work-items/${shared}/dispatch`, {});
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    const dispatched = reply.body.sessionId as string;
    expect(requester(dispatched)).toEqual({ person: `user:${bea}`, source: "dispatch", scopeBoard: "household" });
    expect((await call("GET", `/api/work-items/${personal}`, undefined, as(dispatched))).status).toBe(404);
    expect((await call("GET", `/api/work-items/${shared}`, undefined, as(dispatched))).status).toBe(200);
  });

  it("acts for nobody when the Todo names no person", async () => {
    const reply = await call("POST", `/api/work-items/${todo("nobody's chore", "household")}/dispatch`, {});
    expect(requester(reply.body.sessionId)).toBeUndefined();
  });

  it("acts for the person when a comment mention wakes an employee on it", async () => {
    const chore = todo("mentioned chore", "household");
    const { writeTodoPerson } = await import("../../work-items/todo-people.js");
    writeTodoPerson(db, chore, `user:${ann}`, "operator", new Date().toISOString());
    const { wakeEmployeeOnTodo } = await import("../todo-employee-session.js");
    const { context } = await import("./todo-route-harness.js");
    const { orgRegistry } = await import("../org-registry.js");
    const woken = wakeEmployeeOnTodo(context, {
      workItemId: chore, employee: orgRegistry(context.getConfig()).get("route-worker")!, message: "look", displayMessage: "look",
      title: "look", actor: "operator", role: "execute",
    } as never);
    const linked = registry.listSessionsByWorkItem(chore).map((row) => row.id);
    expect(linked, JSON.stringify(woken)).toHaveLength(1);
    expect(requester(linked[0])).toEqual({ person: `user:${ann}`, source: "dispatch", scopeBoard: "household" });
  });
});

describe("a requester and department scope", () => {
  it("never widens what a scoped employee may read", async () => {
    const elsewhere = todo("operator's private plan", "plans");
    makePrivate(db, "plans");
    const scoped = session("scoped-hand");
    expect(registry.getSession(scoped)!.scopeDepartment).toBe("vault");
    requesters.recordRequester(db, scoped, requesters.startedRequester(undefined));
    expect((await call("GET", `/api/work-items/${elsewhere}`, undefined, as(scoped))).status).toBe(404);
    const list = await call("GET", "/api/work-items?sprint=all&department=plans", undefined, as(scoped));
    expect(list.body.workItems).toEqual([]);
  });
});

describe("the connector's tool door", () => {
  it("acts for the operator", async () => {
    const { ensureRemoteMcpAnchor } = await import("../remote-mcp/principal.js");
    expect(requester(ensureRemoteMcpAnchor("person@example.test", "codex").id)).toEqual({ person: "@operator", source: "connector", scopeBoard: null });
  });
});
