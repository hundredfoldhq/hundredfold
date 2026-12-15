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

const bodyOf = async (url: string, headers: Record<string, string> = {}) => JSON.stringify((await call("GET", url, undefined, headers)).body);

describe("the logs across every board", () => {
  it.each(["/api/auto-dispatch/sessions", "/api/hooks/runs"])("%s leaves a non-member without the private row", async (url) => {
    const operator = await bodyOf(url);
    expect(operator).toContain(secret);
    const outsider = await bodyOf(url, asOutsider());
    expect(outsider).not.toContain(secret);
    expect(outsider).not.toContain(todoId);
    expect(outsider).not.toContain("zebrafish");
  });

  it("answers the operator, on a board a member made private, without the row and with no such run", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const member = createUser(db, { email: "mia@example.test", displayName: "mia", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    upsertGrant(db, { userId: member.id, department: "home", role: "owner", grantedBy: "@operator" });
    makePrivate(db, "home", { changedBy: `user:${member.id}` });
    expect(await bodyOf("/api/hooks/runs")).not.toContain(todoId);
    const detail = await call("GET", `/api/hooks/runs/${runId}`);
    expect(detail.status).toBe(404);
  });

  it("keeps every other row", async () => {
    expect(await bodyOf("/api/auto-dispatch/sessions", asOutsider())).toContain(open);
  });

  it("is unchanged while no board is private", async () => {
    clearPrivacy(db);
    for (const url of ["/api/auto-dispatch/sessions", "/api/hooks/runs"]) expect(await bodyOf(url, asOutsider()), url).toContain(secret);
    expect(await bodyOf(`/api/hooks/runs/${runId}`)).toContain(secret);
  });
});
