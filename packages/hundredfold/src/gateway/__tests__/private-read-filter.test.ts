import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearPrivacy, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";

/** FR-073 on the logs that run across every board: rows naming what the caller may not read are left out. */

let registry: Registry;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let todoId: string;
let secret: string;
let open: string;
let runId: string;

const newSession = (title: string): string =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker", title } as never).id;

const asOutsider = (): Record<string, string> => {
  const id = newSession("reader");
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
  };
};

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  todoId = (await call("POST", "/api/work-items", { title: "roof", department: "home" })).body.workItem.id;
  secret = newSession("zebrafish chat");
  db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todoId, secret);
  open = newSession("open chat");
  const { finishRun, insertRun } = await import("../../board-hooks/run-store.js");
  runId = insertRun({ fireId: "fire", hook: "tidy", event: "todo.created", eventId: "e1", todoId, action: "spawn", status: "running", payload: {}, chain: [] } as never);
  finishRun(runId, { status: "ok", sessionId: secret } as never);
}, 60_000);
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
});

const bodyOf = async (url: string, headers: Record<string, string> = {}) => {
  const reply = await call("GET", url, undefined, headers);
  expect(reply.status, url).toBe(200);
  return JSON.stringify(reply.body);
};

/** The operator, on a board a member made private, is not on it. */
async function madePrivateByAMember(): Promise<void> {
  const { createUser, getUserByEmail } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  const member = getUserByEmail(db, "mia@example.test")
    ?? createUser(db, { email: "mia@example.test", displayName: "mia", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
  upsertGrant(db, { userId: member.id, department: "home", role: "owner", grantedBy: "@operator" });
  makePrivate(db, "home", { changedBy: `user:${member.id}` });
}

describe("the logs across every board", () => {
  it("leave a session without the private row in the sessions started, and keep the others", async () => {
    expect(await bodyOf("/api/auto-dispatch/sessions")).toContain(secret);
    const outsider = await bodyOf("/api/auto-dispatch/sessions", asOutsider());
    expect(outsider).toContain(open);
    expect(outsider).not.toContain(secret);
    expect(outsider).not.toContain("zebrafish");
  });

  it("leave someone off the board without the hook run, in the log and on its own", async () => {
    expect(await bodyOf("/api/hooks/runs")).toContain(todoId);
    expect(await bodyOf(`/api/hooks/runs/${runId}`)).toContain(secret);
    await madePrivateByAMember();
    const log = await bodyOf("/api/hooks/runs");
    expect(log).not.toContain(todoId);
    expect(log).not.toContain(secret);
    expect((await call("GET", `/api/hooks/runs/${runId}`)).status).toBe(404);
  });

  it("are unchanged while no board is private", async () => {
    clearPrivacy(db);
    expect(await bodyOf("/api/auto-dispatch/sessions", asOutsider())).toContain(secret);
    expect(await bodyOf("/api/hooks/runs")).toContain(todoId);
  });
});

describe("the Cron list of repeating Todos", () => {
  it("holds private content, so it has its own row and is pruned, not covered by the Cron glob that holds none", async () => {
    const { READ_RULES } = await import("../private-read-rules.js");
    const { isPrunedRoute } = await import("../private-read-filter.js");
    expect(READ_RULES["/api/cron/series"]).toBe("pruned");
    expect(READ_RULES["/api/cron*"]).toBe("no-content");
    expect(isPrunedRoute("/api/cron/series")).toBe(true);
    expect(isPrunedRoute("/api/cron")).toBe(false);
  });

  it("is answered by its own route, ahead of a job's, with an empty list for a caller with no calendar", async () => {
    const reply = await call("GET", "/api/cron/series");
    expect(reply.status).toBe(200);
    expect(Object.keys(reply.body)).toEqual(["series"]);
    expect(Array.isArray(reply.body.series)).toBe(true);
  });
});
