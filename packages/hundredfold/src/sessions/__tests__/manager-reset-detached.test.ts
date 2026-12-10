import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Engine } from "../../shared/types.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-reset-detached-"));

type Manager = typeof import("../manager.js");
let managerModule: Manager;
let registry: typeof import("../registry.js");
let store: typeof import("../../work-items/store.js");
let detachments: typeof import("../../work-items/todo-detachments.js");

beforeAll(async () => {
  managerModule = await import("../manager.js");
  registry = await import("../registry.js");
  store = await import("../../work-items/store.js");
  detachments = await import("../../work-items/todo-detachments.js");
  (await import("../../shared/db.js")).initDb();
}, 60_000);

function manager() {
  const engine: Engine = { name: "stub", run: async () => ({ sessionId: "stub", result: "ok" }) };
  return new managerModule.SessionManager(
    { gateway: {}, engines: { default: "stub", stub: {} }, sessions: {}, mcp: {} } as never,
    new Map([["stub", engine]]),
  );
}

/** `/new` on a session keeps what a linked one keeps: the row, as evidence of what it did. */
describe("/new on a session detached from a Todo", () => {
  it("preserves it as evidence, as it does a linked one, and deletes a session that never worked a Todo", () => {
    const sessionManager = manager();
    const item = store.createWorkItem({ title: "reset" });
    const make = (key: string) => registry.createSession({ engine: "stub", source: "web", sourceRef: key, connector: "web", sessionKey: key });
    const detached = make("test:reset:detached");
    store.linkSession(item.id, detached.id);
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: detached.id, by: "operator" });
    const free = make("test:reset:free");

    sessionManager.resetSession("test:reset:detached");
    sessionManager.resetSession("test:reset:free");

    expect(registry.getSession(detached.id)).toMatchObject({ sessionKey: `archived:${detached.id}` });
    expect(registry.getSession(free.id)).toBeUndefined();
    expect(detachments.openTodoDetachment(item.id, detached.id)).toBeDefined();
  });
});
