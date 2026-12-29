import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, home, startRouteHarness, stopRouteHarness } from "./todo-route-harness.js";
import { clearPrivacy, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";

/**
 * A Todo given to an employee of a private board its giver is not on stays readable under its root. Detached, it would be
 * on that board: so every way the root of a Todo can change is held to what the caller may read afterwards (plan call C55).
 */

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
beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "household");
});

const as = (sessionId: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: sessionId,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
});
const session = (employee: string) =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never).id;
const reparent = (id: string, parentId: string | null, headers: Record<string, string> = {}) =>
  call("PUT", `/api/work-items/${id}/parent`, { parentId }, headers);

/** A root on an open board, with a sub-Todo that its owner has given to an employee of the private board. */
function givenAway() {
  const root = store.createWorkItem({ title: "company work", department: "platform", assignee: "route-worker", createdBy: "operator" }).id;
  const child = store.createWorkItem({ title: "sub work", parentId: root, assignee: "route-worker", createdBy: "operator" }).id;
  return { root, child };
}

describe("detaching a sub-Todo that was given to a private board", () => {
  it("is refused to a caller who is not on that board, and names no board", async () => {
    const { root, child } = givenAway();
    const caller = as(session("route-worker"));
    const given = await call("POST", `/api/work-items/${child}/assign`, { assignee: "resident" }, caller);
    expect(given.status).toBe(200);
    expect(store.getWorkItem(child)!.department).toBe("household");

    const refused = await reparent(child, null, caller);
    expect([refused.status, refused.body.code]).toEqual([409, "private_board_move"]);
    expect(JSON.stringify(refused.body)).not.toContain("household");
    expect(store.getWorkItem(child)!.parentId).toBe(root);
    // The caller still reads it, which is what the refusal keeps.
    expect((await call("GET", `/api/work-items/${child}`, undefined, caller)).status).toBe(200);
  });

  it("goes ahead for someone who is on the board", async () => {
    const { child } = givenAway();
    await call("POST", `/api/work-items/${child}/assign`, { assignee: "resident" }, as(session("route-worker")));
    expect((await reparent(child, null)).status).toBe(200);
    expect(store.getWorkItem(child)!.parentId).toBeNull();
  });

  it("is the same through every way the root can change: hanging a Todo under a private root", async () => {
    const { child } = givenAway();
    const hidden = store.createWorkItem({ title: "household work", department: "household", createdBy: "operator" }).id;
    const refused = await reparent(child, hidden, as(session("route-worker")));
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(store.getWorkItem(child)!.parentId).not.toBe(hidden);
  });
});
