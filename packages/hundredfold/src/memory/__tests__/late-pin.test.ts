/** A session pinned later than its first turn's start takes no store from its Todo (plan M4, §3.1): real turns, real routes. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryWorld } from "./api-world.js";
import type { TurnDriver } from "./turn-driver.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
vi.mock("../../sessions/availability-registry.js", async (original) => ({ ...await original<object>(), engineInstalledWhereRun: () => true }));
vi.mock("../../shared/claude-profile-signin.js", async (original) => ({ ...await original<object>(), verifyLocalClaudeProfile: () => undefined }));

let w: MemoryWorld;
let driver: TurnDriver;
let store: typeof import("../../work-items/store.js");

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  driver = await (await import("./turn-driver.js")).turnDriver(w);
  store = await import("../../work-items/store.js");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => { w.reset(); memory(true); });

function memory(enabled: boolean): void {
  w.h.context.config.memory = { ...w.h.context.config.memory!, enabled };
}

/** A support session dispatched on a new Todo of `department`, before its first turn. */
function dispatched(department: string) {
  const { session } = driver.working("codex");
  const todo = w.todo(department);
  store.linkSession(todo, session, "operator", "execute", { via: "dispatch" });
  return { id: session, todo };
}
const ok = (reply: { status: number; text: string }) => expect(reply.status, reply.text).toBeLessThan(300);
/** The session reassigns its own Todo, which takes it to the platform board. */
const moveAway = async ({ id, todo }: { id: string; todo: string }) =>
  ok(await w.as(id, "POST", `/api/work-items/${todo}/assign`, { assignee: "platform-agent" }));
const scopeOf = async (id: string) => (await w.as(id, "GET", "/api/memory/scope")).body;
const expectScope = async (id: string, rule: string, store_: string) =>
  expect(await scopeOf(id)).toMatchObject({ rule, writeStore: { id: store_ } });

describe("a session pinned as its first turn starts", () => {
  it("keeps its pin when memory is turned off and on again, whatever moves meanwhile", async () => {
    const made = dispatched("support");
    await driver.turn(made.id, "start the work");
    memory(false);
    await driver.turn(made.id, "carry on");
    await moveAway(made);
    memory(true);
    await driver.turn(made.id, "carry on");
    await expectScope(made.id, "todo", "board:support");
  });
});

describe("a session pinned later", () => {
  it("takes no board it moved its Todo to while memory was off", async () => {
    const made = dispatched("support");
    memory(false);
    await driver.turn(made.id, "start the work");
    await moveAway(made);
    memory(true);
    await driver.turn(made.id, "carry on");
    await expectScope(made.id, "employee", "board:support");
    expect((await scopeOf(made.id)).because).toBe("that is your department");
  });

  it("takes no store from a Todo that never moved either", async () => {
    const made = dispatched("platform");
    memory(false);
    await driver.turn(made.id, "start the work");
    memory(true);
    await driver.turn(made.id, "carry on");
    await expectScope(made.id, "employee", "board:support");
  });

  it("takes none when memory comes on in the middle of the first turn, after a move", async () => {
    memory(false);
    let during: unknown;
    const fresh = dispatched("support");
    await driver.turn(fresh.id, "start the work", async () => {
      await moveAway(fresh);
      memory(true);
      during = await scopeOf(fresh.id);
      return {};
    });
    expect(during).toMatchObject({ rule: "employee", writeStore: { id: "board:support" } });
  });

  it("takes none at its second turn when the first one failed", async () => {
    const made = dispatched("support");
    memory(false);
    await driver.turn(made.id, "start the work", { error: "the engine broke", result: "" });
    await moveAway(made);
    w.h.db.prepare("DELETE FROM messages WHERE session_id = ? AND role = 'assistant'").run(made.id);
    memory(true);
    await driver.turn(made.id, "try again");
    await expectScope(made.id, "employee", "board:support");
  });

  it("is held to the private board its Todo moved to, as a chat that carries its mark", async () => {
    const privacy = await import("../../calendar/__tests__/private-boards-fixture.js");
    const made = dispatched("support");
    memory(false);
    await driver.turn(made.id, "start the work");
    memory(true);
    await driver.turn(made.id, "carry on");
    w.h.db.prepare("UPDATE work_items SET department = 'vault' WHERE id = ?").run(made.todo);
    privacy.makePrivate(w.h.db, "vault");
    // As the gateway has it before a link goes: what came through it stays with the chat.
    (await import("../../calendar/privacy/marks.js")).keepLinkMark(w.h.db, made.id);
    w.h.db.prepare("UPDATE sessions SET work_item_id = NULL WHERE id = ?").run(made.id);
    expect(await scopeOf(made.id)).toMatchObject({ rule: "mark", writeStore: { id: null, name: "a private store" } });
  });
});
