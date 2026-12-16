import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-dispatcher-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
// The engine run is the one thing left out: the Dispatcher's session is made, linked and recorded as it is, and nothing is spawned.
vi.mock("../../gateway/web-session-dispatch.js", () => ({ dispatchWebSessionRun: vi.fn() }));

/**
 * The Todo Dispatcher's own start (call C85): the session it is made as carries the people behind whoever pressed Dispatch, or
 * nobody where the gateway started it by itself. Driven through the real route and the real sweep, with only the engine run
 * left out, so the row is read from the session the start made.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let registry: typeof import("../../sessions/registry.js");
let people: typeof import("../../calendar/privacy/session-people.js");

beforeAll(async () => {
  world = await import("./operator-world.js");
  const w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  registry = await import("../../sessions/registry.js");
  people = await import("../../calendar/privacy/session-people.js");
  // The Dispatcher's own tools need the authed smoke gate armed; nothing is probed here.
  (await import("../../mcp/attachment.js")).setHundredfoldAttachGate({ ok: true });
}, 120_000);
afterAll(async () => { await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const todo = async (title: string): Promise<string> => (await op("POST", "/api/work-items", { title, department: "ops" })).body.workItem.id as string;
const dispatcherOf = (todoId: string) => registry.listSessionsByWorkItem(todoId).find((session) => session.employee === "todo-dispatcher");

describe("the Todo Dispatcher's session", () => {
  it("carries the person who pressed Dispatch", async () => {
    const id = await todo("Pressed by a person");
    const pressed = await op("POST", `/api/work-items/${id}/dispatch`, {});
    expect(pressed.status, pressed.text).toBe(201);
    const session = dispatcherOf(id);
    expect(session, "a Dispatcher session was made").toBeDefined();
    expect(people.peopleOf(h.db, session!.id)).toEqual([s.op.slot]);
    // The gateway's own token is the operator, and nothing more.
    const second = await todo("Pressed with the token");
    expect((await h.operator("POST", `/api/work-items/${second}/dispatch`, {})).status).toBe(201);
    expect(people.peopleOf(h.db, dispatcherOf(second)!.id)).toEqual(["@operator"]);
  });

  it("carries nobody where the gateway started it by itself: a sweep", async () => {
    const { redispatchTodo } = await import("../../gateway/todo-redispatch.js");
    const id = await todo("Restarted by a sweep");
    // A Todo a sweep restarts is one that is executing and has nothing running.
    h.db.prepare("UPDATE work_items SET status = 'executing' WHERE id = ?").run(id);
    const restarted = redispatchTodo(id, h.context, "a sweep");
    expect(restarted, JSON.stringify(restarted)).not.toHaveProperty("unavailable");
    expect(people.peopleOf(h.db, dispatcherOf(id)!.id)).toEqual(["nobody"]);
  });
});
