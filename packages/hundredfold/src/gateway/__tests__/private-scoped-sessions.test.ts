import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import { clearPrivacy, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { stopRouteHarness } from "./todo-route-harness.js";

/**
 * FR-078 inside a department scope: a scoped caller's lists, searches and Todo sessions are its department's, and of
 * those only what it may read. `home` is a private board `side-dev` is not on.
 */

let registry: Awaited<ReturnType<typeof startScopedHarness>>["registry"];
let workItems: Awaited<ReturnType<typeof startScopedHarness>>["workItems"];
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let caller: string;
let marked: string;
let plain: string;
let todoId: string;

async function titled(title: string): Promise<string> {
  const session = await sessionOf("side-qa");
  registry.updateSession(session.id, { title });
  registry.insertMessage(session.id, "user", "ocelot-token");
  return session.id;
}

beforeAll(async () => {
  ({ registry, workItems } = await startScopedHarness());
  db = (await import("../../shared/db.js")).initDb();
  caller = (await sessionOf("side-dev")).id;
  marked = await titled("ocelot marked");
  plain = await titled("ocelot plain");
  todoId = workItems.createWorkItem({ title: "scoped work", department: "side-project", createdBy: "operator" }).id;
  for (const id of [marked, plain]) workItems.linkSession(todoId, id, null);
}, 60_000);
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
  markSession(db, marked, "home");
});

describe("a scoped caller", () => {
  it.each([
    "/api/sessions", "/api/sessions?limit=0", "/api/sessions?q=ocelot", "/api/sessions?group=side-qa",
    "/api/search/sessions?text=ocelot", "/api/search/messages?q=ocelot-token",
  ])("is not listed a private session by %s", async (url) => {
    const reply = await as(caller)("GET", url);
    expect(reply.status).toBe(200);
    expect(JSON.stringify(reply.body)).toContain(plain);
    expect(JSON.stringify(reply.body)).not.toContain(marked);
  });

  it("is not listed one among a Todo's sessions", async () => {
    const reply = await as(caller)("GET", `/api/work-items/${todoId}/sessions`);
    expect(JSON.stringify(reply.body)).toContain(plain);
    expect(JSON.stringify(reply.body)).not.toContain(marked);
  });

  // The scope gate files its Todo on its own department, whatever the body names: that is the board judged.
  it("is judged on the board its new Todo will land on", async () => {
    const asMarked = as(marked);
    const refused = await asMarked("POST", "/api/work-items", { title: "quote", department: "home" });
    expect([refused.status, refused.body.code]).toEqual([403, "private_mark"]);
    clearPrivacy(db);
    makePrivate(db, "side-project");
    markSession(db, marked, "side-project");
    const filed = await asMarked("POST", "/api/work-items", { title: "quote" });
    expect(filed.status, JSON.stringify(filed.body)).toBeLessThan(300);
  });
});
