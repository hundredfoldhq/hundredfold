import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, home, startRouteHarness, stopRouteHarness } from "./todo-route-harness.js";
import { grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { REMOTE_MCP_SESSION_SOURCE } from "../../sessions/remote-mcp-session.js";

/**
 * A reply repeats what its caller wrote, the id of a Todo on a private board among it. The private-board notice
 * (FR-077) names a board only to a session on it, or one that already holds something of it (FR-073). `insider` is
 * granted on the board and `route-worker` is not.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let store: Awaited<ReturnType<typeof startRouteHarness>>["workItems"];
let db: import("better-sqlite3").Database;
let identity: typeof import("../../mcp/identity.js");
let secret: string;
let open: string;

beforeAll(async () => {
  ({ registry, workItems: store } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  makePrivate(db, "household");
  grantEmployee(db, "household", "insider");
  secret = store.createWorkItem({ title: "private work", department: "household", createdBy: "operator" }).id;
  open = store.createWorkItem({ title: "open work", department: "platform", createdBy: "operator" }).id;
});
afterAll(stopRouteHarness);

const session = (employee: string) =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never).id;
const as = (sessionId: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: sessionId,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
});
const comment = (who: string) => call("POST", `/api/work-items/${open}/comments`, { body: secret }, as(who));
const NOTICE = /^PRIVATE BOARD "household"/;

describe("the notice on a reply that repeats a private Todo's id", () => {
  it("names no board to a session that is not on it, whatever the reply", async () => {
    const outsider = session("route-worker");
    expect((await call("GET", `/api/work-items/${secret}`, undefined, as(outsider))).status).toBe(404);

    const written = await comment(outsider);
    expect(written.status).toBe(201);
    const listed = await call("GET", `/api/work-items/${open}/comments`, undefined, as(outsider));
    const created = await call("POST", "/api/work-items", { title: secret, department: "platform" }, as(outsider));
    expect(created.status).toBe(201);
    const found = await call("GET", `/api/search/work-items?text=${secret}&sprint=all`, undefined, as(outsider));
    for (const reply of [written, listed, created, found]) {
      expect(reply.status).toBeLessThan(300);
      expect(JSON.stringify([reply.body, reply.headers])).not.toContain("household");
    }
  });

  it("still tells a session on the board", async () => {
    const reply = await comment(session("insider"));
    expect(reply.status).toBe(201);
    expect(reply.body.privateNotice).toMatch(NOTICE);
  });

  it("still tells a session that was handed something of the board", async () => {
    const holder = session("route-worker");
    markSession(db, holder, "household");
    expect((await comment(holder)).body.privateNotice).toMatch(NOTICE);
  });

  it("still tells a connector reading itself after its mark has lapsed", async () => {
    const anchor = registry.createSession({ engine: "codex", source: REMOTE_MCP_SESSION_SOURCE, sourceRef: "connector:lapsed" } as never).id;
    // The fixture's mark is long past the window a connector hands its marks on for.
    markSession(db, anchor, "household");
    const reply = await call("GET", `/api/sessions/${anchor}`, undefined, as(anchor));
    expect(reply.status).toBe(200);
    expect(reply.body.privateNotice).toMatch(NOTICE);
  });

  it("still tells the Dispatcher the gateway started for that Todo", async () => {
    const todo = store.createWorkItem({ title: "to route", department: "household", createdBy: "operator" }).id;
    const dispatcher = (await call("POST", `/api/work-items/${todo}/dispatch`, {})).body.sessionId as string;
    const reply = await call("GET", `/api/work-items/${todo}`, undefined, as(dispatcher));
    expect(reply.body.privateNotice).toMatch(NOTICE);
  });
});
