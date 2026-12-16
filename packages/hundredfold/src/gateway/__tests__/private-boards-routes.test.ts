import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, home, startRouteHarness, stopRouteHarness } from "./todo-route-harness.js";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";

/**
 * FR-073 on the gateway's routes: `home` is a private board, `outsider` is an employee who is not on it, `insider` one
 * granted on it. Every route that returns Todo content is asked as both.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let store: Awaited<ReturnType<typeof startRouteHarness>>["workItems"];
let db: import("better-sqlite3").Database;
let identity: typeof import("../../mcp/identity.js");
let outsider: Caller;
let insider: Caller;
let secret: string;
let secretChild: string;
let open: string;

interface Caller { id: string; headers: Record<string, string> }

/** A tool call from a new session of `employee`. */
function caller(employee: string): Caller {
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
  return {
    id: session.id,
    headers: {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: session.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
    },
  };
}

beforeAll(async () => {
  ({ registry, workItems: store } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  const create = (title: string, department: string, parentId?: string) =>
    store.createWorkItem({ title, department, createdBy: "operator", ...(parentId ? { parentId } : {}) }).id;
  secret = create("zebrafish mortgage", "home");
  secretChild = create("zebrafish solicitor", "home", secret);
  open = create("zebrafish release", "platform");
  const { addRelation } = await import("../../work-items/relations.js");
  addRelation(open, secret, "relates", "operator");
  const { addComment } = await import("../../work-items/comments.js");
  addComment({ workItemId: secret, body: "zebrafish rate", author: "operator", authorKind: "operator" });
  outsider = caller("route-worker");
  insider = caller("insider");
});
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
});

const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id).sort();
const get = async (url: string, who?: Caller) => call("GET", url, undefined, who?.headers ?? {});
const leaks = (body: unknown) => /mortgage|solicitor|zebrafish rate/.test(JSON.stringify(body));

/** Every route about one Todo, from the gateway's own route inventory, with each method it serves. */
async function perTodoRoutes(): Promise<Array<[string, string]>> {
  const { SCOPED_ROUTES, REFUSED_ROUTES } = await import("../department-scope/rules.js");
  const scoped = SCOPED_ROUTES.filter((row) => row.route.startsWith("/api/work-items/:id"))
    .flatMap((row) => (row.method === "*" ? ["GET", "POST", "PATCH", "PUT", "DELETE"] : [row.method]).map((method) => [method, row.route] as [string, string]));
  const refused = Object.keys(REFUSED_ROUTES).filter((route) => route.startsWith("/api/work-items/:id"))
    .flatMap((route) => ["POST", "PUT"].map((method) => [method, route] as [string, string]));
  return [...scoped, ...refused, ["GET", "/api/work-items/:id/dispatch-config"], ["DELETE", "/api/work-items/:id/comments/:cid"]];
}

const concrete = (route: string, todo: string) =>
  route.replace(":id", todo).replace(":sessionId", "s-1").replace(":cid", "wic_0a1b2c3d4e5f").replace(":aid", "wia_0a1b2c3d4e5f");

describe("every route about one Todo", () => {
  it("answers a non-member exactly as it answers for a Todo that does not exist, read or write", async () => {
    const routes = await perTodoRoutes();
    expect(routes.length).toBeGreaterThan(25);
    for (const todo of [secret, secretChild]) {
      const missing = `${todo.slice(0, todo.lastIndexOf("-"))}-999999`;
      for (const who of [outsider.headers, { [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE }, {}]) {
        // With no tool headers the caller is the operator, who is on the board.
        if (Object.keys(who).length === 0) continue;
        for (const [method, route] of routes) {
          const answer = async (id: string) => {
            const reply = await call(method, concrete(route, id), method === "GET" ? undefined : {}, who);
            return [method, route, reply.status, JSON.stringify(reply.body).replaceAll(id, "<id>")];
          };
          const hidden = await answer(todo);
          expect(hidden).toEqual(await answer(missing));
          expect(leaks(hidden[3]), `${method} ${route}`).toBe(false);
        }
      }
    }
    expect(store.getWorkItem(secret)!.title).toBe("zebrafish mortgage");
  });

  it("reads the same percent-encoded", async () => {
    expect((await get(`/api/work-items/${secret.replace("-", "%2D")}`, outsider)).status).toBe(404);
    expect((await get(`/api/work-items/${secret.replace("-", "%2D")}/comments`, outsider)).status).toBe(404);
  });

  it("answers a member as it always did", async () => {
    for (const suffix of ["", "/tree", "/comments", "/attachments", "/sessions"]) {
      expect([suffix, (await get(`/api/work-items/${secret}${suffix}`, insider)).status]).toEqual([suffix, 200]);
    }
    expect((await get(`/api/work-items/${secret}`)).status).toBe(200);
  });

  it("gives a tool call that lost its identity nothing", async () => {
    const forged = { [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE };
    const reply = await call("GET", `/api/work-items/${secret}`, undefined, forged);
    expect([reply.status, leaks(reply.body)]).toEqual([403, false]);
  });
});

describe("lists, trees and search", () => {
  it("give a non-member nothing of the board, however it is asked for", async () => {
    for (const url of [
      "/api/work-items?sprint=all", "/api/work-items?sprint=all&department=home", `/api/work-items?sprint=all&parent=${secret}`,
      `/api/work-items?sprint=all&root=${secret}`, `/api/work-items?sprint=all&descendantOf=${secret}`, `/api/work-items?ids=${secret},${secretChild}`, "/api/search/work-items?q=zebrafish&sprint=all",
      `/api/search/work-items?q=${secret}&sprint=all`, "/api/search/work-items?department=home&sprint=all",
      `/api/work-items/trees?ids=${secret},${secretChild}`, "/api/search/global?q=zebrafish", `/api/search/global?q=${secret}`,
      "/api/search/global?q=zebrafish&scope=todo",
    ]) {
      const reply = await get(url, outsider);
      expect([url, reply.status, leaks(reply.body)]).toEqual([url, 200, false]);
    }
    const list = (await get("/api/work-items?sprint=all", outsider)).body;
    expect([ids(list.workItems), list.total, list.totals.backlog]).toEqual([[open], 1, 1]);
  });

  it("leave a member session's own private board out until the request names it", async () => {
    const list = async (query: string) => ids((await get(`/api/work-items?sprint=all${query}`, insider)).body.workItems);
    expect(await list("")).toEqual([open]);
    expect(await list("&department=home")).toEqual([secret, secretChild].sort());
    expect(await list(`&parent=${secret}`)).toEqual([secretChild]);
    expect(await list(`&root=${secret}`)).toEqual([secret, secretChild].sort());
    const named = (await get(`/api/work-items?ids=${secret},${open}`, insider)).body.workItems as Array<{ workItem: { id: string } }>;
    expect(ids(named.map((row) => row.workItem))).toEqual([secret, open].sort());
    expect(Object.keys((await get(`/api/work-items/trees?ids=${secret}`, insider)).body.trees)).toEqual([secret]);
    expect((await get("/api/search/work-items?q=mortgage&sprint=all", insider)).body.total).toBe(0);
    expect((await get("/api/search/work-items?q=mortgage&department=home&sprint=all", insider)).body.total).toBe(1);
    expect((await get("/api/search/global?q=mortgage&scope=todo", insider)).body.results).toEqual([]);
    expect((await get(`/api/search/global?q=${secret}&scope=todo`, insider)).body.results.map((row: { id: string }) => row.id)).toContain(secret);
  });

  it("show a person in the app their private boards as usual", async () => {
    expect(ids((await get("/api/work-items?sprint=all")).body.workItems)).toEqual([secret, secretChild, open].sort());
    expect((await get("/api/search/global?q=mortgage&scope=todo")).body.results.map((row: { id: string }) => row.id)).toEqual([secret]);
  });

  it("fill global session search past a page of hidden matches", async () => {
    const open = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:narwhal", title: "narwhal open" } as never);
    db.prepare("UPDATE sessions SET last_activity = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(open.id);
    for (let n = 0; n < 60; n += 1) {
      const hidden = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:narwhal-${n}`, title: "narwhal private" } as never);
      markSession(db, hidden.id, "home");
    }
    const reply = (await get("/api/search/global?q=narwhal&scope=session", outsider)).body;
    expect(reply.results.map((row: { id: string }) => row.id)).toEqual([open.id]);
  });

  it("leave out a session that carries the board from global search", async () => {
    const session = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:marked", title: "walrus notes" } as never);
    markSession(db, session.id, "home");
    const found = async (who?: Caller) => (await get("/api/search/global?q=walrus&scope=session", who)).body.results.map((row: { id: string }) => row.id);
    expect(await found()).toEqual([session.id]);
    expect(await found(outsider)).toEqual([]);
    expect(await found(insider)).toEqual([]);
  });
});

describe("what another Todo's payload says about a private one", () => {
  it("drops the ids a reparent event nests, for the parent the child left", async () => {
    const before = store.createWorkItem({ title: "open parent", department: "platform", createdBy: "operator" }).id;
    const moved = store.createWorkItem({ title: "moved away", department: "platform", parentId: before, createdBy: "operator" }).id;
    const { reparentWorkItem } = await import("../../work-items/reparent.js");
    reparentWorkItem(moved, secret);
    const named = (body: unknown) => [secret, moved].filter((id) => JSON.stringify(body).includes(`"${id}"`));
    expect(named((await get(`/api/work-items/${before}`, outsider)).body)).toEqual([]);
    expect(named((await get(`/api/work-items?ids=${before}`, outsider)).body)).toEqual([]);
    expect(named((await get(`/api/work-items/${before}`, insider)).body)).toEqual([secret, moved]);
    reparentWorkItem(moved, null);
    expect(named((await get(`/api/work-items/${moved}`, outsider)).body)).toEqual([moved]);
  });

  it("drops the relation and its history for a non-member", async () => {
    const reply = (await get(`/api/work-items/${open}`, outsider)).body;
    expect(reply.relations).toEqual([]);
    expect(JSON.stringify(reply)).not.toContain(secret);
    expect(JSON.stringify(reply)).not.toContain("mortgage");
    expect(JSON.stringify((await get(`/api/work-items?ids=${open}`, outsider)).body)).not.toContain(secret);
  });

  it("keeps them for a member", async () => {
    for (const who of [insider, undefined]) {
      expect((await get(`/api/work-items/${open}`, who)).body.relations.map((relation: { other: { id: string } }) => relation.other.id)).toEqual([secret]);
    }
  });
});

describe("naming a private Todo in a request body", () => {
  it("reads as naming a Todo that does not exist", async () => {
    const before = store.listWorkItems().length;
    expect((await call("POST", "/api/work-items", { title: "sneak", parentId: secret }, outsider.headers)).body)
      .toEqual({ error: `parent Todo ${secret} not found` });
    for (const method of ["POST", "DELETE"]) {
      expect((await call(method, `/api/work-items/${open}/relations`, { kind: "relates", dstId: secret }, outsider.headers)).status).toBe(404);
    }
    expect((await call("PUT", `/api/work-items/${open}/parent`, { parentId: secret }, outsider.headers)).body)
      .toEqual({ error: `parent Todo ${secret} not found` });
    const delegated = await call("POST", "/api/delegations", { workItemId: secret, employee: "route-worker", task: "read it" }, outsider.headers);
    expect([delegated.status, delegated.body]).toEqual([404, { error: `Todo ${secret} not found` }]);
    expect(store.listWorkItems().length).toBe(before);
    expect(store.getWorkItem(open)!.parentId).toBeNull();
  });
});

describe("a session's own views of its Todo", () => {
  it("withhold the title from a reader who is not on the board", async () => {
    const worker = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:worker" } as never);
    store.linkSession(secret, worker.id, null);
    const inspector = async (who?: Caller) => (await get(`/api/sessions/${worker.id}/inspector`, who)).body.todos;
    expect(leaks(await inspector(outsider))).toBe(false);
    expect(leaks(await inspector())).toBe(true);
    expect(leaks((await get(`/api/sessions/${worker.id}/waits`, outsider)).body)).toBe(false);
  });
});

describe("a plugin create", () => {
  it("cannot mint a Todo on a private board", async () => {
    const { todoVerbs } = await import("../../plugins/host/todos.js");
    const before = store.listWorkItems().length;
    expect(() => todoVerbs("demo-plugin", "plugin:demo-plugin").create({ title: "planted", department: "home" })).toThrow(/department home not found/);
    expect(store.listWorkItems().length).toBe(before);
    expect(todoVerbs("demo-plugin", "plugin:demo-plugin").create({ title: "welcome", department: "platform" }).department).toBe("platform");
  });
});
