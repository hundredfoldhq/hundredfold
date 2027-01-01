import { as, call, context, home, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { setDecisionContextProvider } from "../../decisions/service.js";
import { archiveSession, getMessages, getSession, listSessionsByWorkItem, updateSession } from "../../sessions/registry.js";
import { claimWorkItem, liveWorkItemClaim } from "../../work-items/claims.js";
import { DepartmentBoundaryError } from "../../work-items/department-scope.js";
import { createWorkItem, getWorkItem, linkSession, listWorkItems } from "../../work-items/store.js";
import { wakeRootOnTodo } from "../todo-employee-session.js";

/**
 * A session with no agent is a member of no department, so on a dedicated one's Todo
 * it is everyone else: no delegation, dispatch or spawn makes it work there.
 */

beforeAll(async () => { await startScopedHarness(); });

const outsider = () => sessionOf("eng-dev");

async function madeBy(sessionId: string, body: Record<string, unknown>): Promise<string> {
  const made = await as(sessionId)("POST", "/api/work-items", body);
  expect(made.status).toBe(201);
  return made.body.workItem.id;
}

const PLACES = [
  ["a Todo made in the department", (by: string) => madeBy(by, { title: "made there", department: "other-side" })],
  ["a sub-Todo under one there", async (by: string) => {
    const parent = createWorkItem({ title: "parent", department: "other-side" });
    return madeBy(by, { title: "under it", parentId: parent.id });
  }],
] as const;

const linked = (todo: string) => listSessionsByWorkItem(todo).map((session) => session.employee ?? null);

function expectRefused(response: { status: number; body: any }, todo: string): void {
  expect({ status: response.status, code: response.body.code }).toEqual({ status: 409, code: "department-boundary" });
  expect(response.body.error).toContain(`${todo} is in dedicated department "other-side"`);
}

describe.each(PLACES)("%s", (_place, make) => {
  const delegate = (todo: string, extra: Record<string, unknown> = {}) => ({ engine: "claude", workItemId: todo, task: "work", ...extra });

  it("takes no delegation to a bare engine, from an outside agent or the operator, to execute or to review", async () => {
    const creator = await outsider();
    const todo = await make(creator.id);
    const before = getWorkItem(todo)!;
    for (const intent of [undefined, "execute", "review"]) {
      expectRefused(await as(creator.id)("POST", "/api/delegations", delegate(todo, { intent })), todo);
      expectRefused(await call("POST", "/api/delegations", delegate(todo, { intent })), todo);
    }
    expect(linked(todo)).toEqual([]);
    expect(liveWorkItemClaim(todo)).toBeUndefined();
    expect(getWorkItem(todo)).toMatchObject({ status: before.status, version: before.version });
  });

  it("is never taken on by a spawned session with no agent", async () => {
    const creator = await outsider();
    const todo = await make(creator.id);
    const spawned = await as(creator.id)("POST", "/api/sessions", { engine: "claude", prompt: "work", workItemId: todo });
    expect(spawned.status).toBe(201);
    const session = spawned.body.id as string;
    expect(getSession(session)).toMatchObject({ employee: null, workItemId: null });

    await as(session)("POST", `/api/work-items/${todo}/status`, { status: "executing" });
    expect((await as(session)("POST", "/api/delegations", delegate(todo))).status).toBeGreaterThanOrEqual(400);
    expect(() => linkSession(todo, session, "operator", "execute")).toThrow(DepartmentBoundaryError);
    expect(() => linkSession(todo, session, "operator", "review")).toThrow(DepartmentBoundaryError);
    expect(linked(todo)).toEqual([]);
    expect(() => linkSession(todo, session, "operator", "consult")).not.toThrow();
  });

  it("dispatched by a session with no agent, reaches only the department's agents", async () => {
    const creator = await sessionOf(null);
    const todo = await make(creator.id);
    const dispatched = await as(creator.id)("POST", `/api/work-items/${todo}/dispatch`, {});
    expect(dispatched.status).toBe(201);
    const dispatcher = dispatched.body.sessionId as string;
    expect(linked(todo)).toEqual(["todo-dispatcher"]);

    expectRefused(await as(dispatcher)("POST", "/api/delegations", delegate(todo)), todo);
    const named = await as(dispatcher)("POST", "/api/delegations", { employee: "eng-dev", workItemId: todo, task: "work" });
    expect(named.status).toBeGreaterThanOrEqual(400);
    const member = await as(dispatcher)("POST", "/api/delegations", { employee: "other-dev", workItemId: todo, task: "work" });
    expect(member.status).toBe(201);
    expect(linked(todo).sort()).toEqual(["other-dev", "todo-dispatcher"]);
  });

  it("still takes a delegation to one of the department's agents, from an outsider or the operator", async () => {
    const creator = await outsider();
    for (const send of [as(creator.id), call]) {
      const todo = await make(creator.id);
      const made = await send("POST", "/api/delegations", { employee: "other-dev", workItemId: todo, task: "work" });
      expect(made.status).toBe(201);
      expect(linked(todo)).toEqual(["other-dev"]);
    }
  });

  it("gives the org root a consultation when it is woken there, not the Todo", async () => {
    const todo = await make((await outsider()).id);
    const woke = wakeRootOnTodo(context, {
      workItemId: todo, role: "execute", actor: "operator", title: "answer", sourceAttempt: `test:${todo}`,
      deliveryKind: "decision-answer", message: "answered", displayMessage: "answered", by: { kind: "board" }, from: null,
    });
    expect(woke.ok).toBe(true);
    if (woke.ok) expect(getSession(woke.session.id)).toMatchObject({ employee: null, workItemId: todo, workItemRole: "consult" });
  });

  it("does not tell the org root the Todo is its own when an answer finds the asker gone", async () => {
    setDecisionContextProvider(() => context);
    const todo = await make((await outsider()).id);
    const asker = await sessionOf("other-dev");
    linkSession(todo, asker.id);
    const moved = await as(asker.id)("POST", `/api/work-items/${todo}/status`, { status: "executing" });
    expect(moved.body.error ?? moved.status).toBe(200);
    updateSession(asker.id, { status: "running" });
    claimWorkItem({ workItemId: todo, owner: "delegation:test", sessionId: asker.id });
    const asked = await as(asker.id)("POST", "/api/decisions", { question: "which?", options: [{ label: "one" }, { label: "two" }], recommended: 1, workItemId: todo });
    expect(asked.body.error ?? asked.status).toBe(201);
    archiveSession(asker.id);
    expect((await call("POST", `/api/decisions/${asked.body.decision.id}/answer`, { surface: "chat", option: 1 })).status).toBe(200);
    const root = listSessionsByWorkItem(todo).find((session) => session.employee === null)!;
    expect(root).toMatchObject({ workItemRole: "consult" });
    const prompt = getMessages(root.id).find((message) => message.role === "user")!.content;
    expect(prompt).toContain("Only its department's own members can work on it");
    expect(prompt).not.toContain("You own");
  });
});

describe.each(["side-project", "engineering"])("a Todo in %s", (department) => {
  it("takes a delegation to a bare engine as before", async () => {
    const todo = createWorkItem({ title: "open to engines", department });
    const made = await call("POST", "/api/delegations", { engine: "claude", workItemId: todo.id, task: "work" });
    expect(made.status).toBe(201);
    expect(linked(todo.id)).toEqual([null]);
  });
});

describe("when the default department is dedicated", () => {
  const config = path.join(home, "config.yaml");
  const policy = "engines:\n  default: claude\n  claude: {}\nportal:\n  companyName: Acme\n  companyPrefix: ACM\ngateway:\n  port: 8061\n  host: 127.0.0.1\n  todoDepartments:\n    allowed: [other-side]\n    default: other-side\n";
  afterEach(() => fs.rmSync(config, { force: true }));

  it("refuses a delegation to a bare engine that names no Todo, and makes none", async () => {
    fs.writeFileSync(config, policy);
    const before = listWorkItems({}).length;
    const refused = await call("POST", "/api/delegations", { engine: "claude", task: "work" });
    expect({ status: refused.status, code: refused.body.code }).toEqual({ status: 409, code: "department-boundary" });
    expect(listWorkItems({}).length).toBe(before);
  });
});
