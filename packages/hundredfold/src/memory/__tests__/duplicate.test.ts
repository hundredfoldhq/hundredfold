/** A copy of a chat has its source's memory rule (plan M4): the real route, without the fork of the engine's thread. */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryWorld } from "./api-world.js";

vi.mock("../../sessions/fork.js", () => ({ forkEngineSession: async () => ({ engineSessionId: "forked-thread" }) }));

let w: MemoryWorld;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");
let privacy: typeof import("../../calendar/__tests__/private-boards-fixture.js");

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  privacy = await import("../../calendar/__tests__/private-boards-fixture.js");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => { w.reset(); memory(true); });

function memory(enabled: boolean): void {
  w.h.context.config.memory = { ...w.h.context.config.memory!, enabled };
}

/** A chat that has answered once, with a thread to copy. */
function answered(sessionId: string): string {
  registry.insertMessage(sessionId, "assistant", "done");
  registry.recordEngineSessionId(sessionId, "claude", "the-thread");
  return sessionId;
}
async function copyOf(sessionId: string): Promise<string> {
  const reply = await w.person("POST", `/api/sessions/${sessionId}/duplicate`);
  expect(reply.status, reply.text).toBe(200);
  return reply.body.id as string;
}
const scopeOf = async (sessionId: string) => (await w.as(sessionId, "GET", "/api/memory/scope")).body;

async function dedicated(run: () => Promise<void>): Promise<void> {
  const file = path.join(process.env.HUNDREDFOLD_HOME!, "org", "walled", "department.yaml");
  const before = fs.readFileSync(file, "utf8");
  const { refreshOrg } = await import("../../gateway/org-registry.js");
  fs.writeFileSync(file, "name: walled\nscope: dedicated\n");
  refreshOrg(w.h.context.getConfig());
  try {
    await run();
  } finally {
    fs.writeFileSync(file, before);
    refreshOrg(w.h.context.getConfig());
  }
}

describe("a copy of a chat", () => {
  it("writes where its source does, and has been told nothing yet", async () => {
    const source = answered((await w.working("support-agent", "platform")).session.id);
    w.h.db.prepare("UPDATE session_memory_scope SET told = '{\"the-thread\":\"x\"}' WHERE session_id = ?").run(source);
    const copy = await copyOf(source);
    // A person made the copy, so it alone acts for one and is offered their personal store.
    expect({ ...(await scopeOf(copy)), deposit: null }).toEqual(await scopeOf(source));
    expect(await scopeOf(copy)).toMatchObject({ rule: "todo", writeStore: { id: "board:platform" } });
    expect(w.h.db.prepare("SELECT told FROM session_memory_scope WHERE session_id = ?").pluck().get(copy)).toBeNull();
  });

  it("has no memory when its source has none for a dedicated department's Todo", async () => {
    // Started before the department was closed off: nobody outside it is started on its Todos after that.
    const source = answered((await w.working(null, "walled")).session.id);
    await dedicated(async () => {
      const copy = await copyOf(source);
      expect([await scopeOf(source), await scopeOf(copy)].map((scope) => scope.rule)).toEqual(["unavailable", "unavailable"]);
      expect((await w.as(copy, "POST", "/api/memory/entries", { text: "x" })).status).toBe(403);
    });
  });

  it("carries no mark of a board made private after it was made, and writes as its own rules say", async () => {
    const source = answered((await w.working("support-agent", "platform")).session.id);
    const copy = await copyOf(source);
    privacy.makePrivate(w.h.db, "platform", { personalOwner: "user:somebody" });
    // The source is still on the Todo, so it is marked. The copy has no link and read nothing while the board was private,
    // and the Todo's rule gives a store it may not read, so the next one applies (FR-005a).
    expect([await scopeOf(source), await scopeOf(copy)].map((scope) => [scope.rule, scope.writeStore.id]))
      .toEqual([["mark", null], ["employee", "board:support"]]);
  });

  it("is held to the same when it was made while memory was off, from a chat not pinned yet", async () => {
    memory(false);
    const source = w.session(null).id;
    store.linkSession(w.todo("walled"), source, "operator", "execute", { via: "dispatch" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const copy = await copyOf(answered(source));
    memory(true);
    expect((await scopeOf(copy)).rule).toBe("default");
    await dedicated(async () => { expect((await scopeOf(copy)).rule).toBe("unavailable"); });
  });

  it("leaves no record of a chat that started on no Todo", async () => {
    memory(false);
    const copy = await copyOf(answered(w.session("support-agent").id));
    expect(w.h.db.prepare("SELECT 1 FROM session_memory_scope WHERE session_id = ?").get(copy)).toBeUndefined();
  });
});
