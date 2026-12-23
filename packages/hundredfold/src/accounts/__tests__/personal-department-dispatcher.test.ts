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
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  world = await import("./operator-world.js");
  const w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  registry = await import("../../sessions/registry.js");
  people = await import("../../calendar/privacy/session-people.js");
  identity = await import("../../mcp/identity.js");
  await (await import("./personal-world.js")).makePersonalEmployee(h, s.opBoard, "@operator", "scribe");
  await (await import("./personal-world.js")).reloadOrg(h);
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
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

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const tool = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });
async function chat(employee: string): Promise<string> {
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const created = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee, people: ["@operator"] } as never);
  recordRequester(h.db, created.id, { person: "@operator", source: "started", scopeBoard: null });
  return created.id;
}

describe("a dispatch the planner sets for later on an open Todo", () => {
  /** Armed from a chat, fired two hours on with a start that only counts: the outcome and what the start was asked for. */
  async function armedAndFired(armedFrom: string, readFirst?: string): Promise<{ tally: Record<string, number>; started: string[]; thread: string[] }> {
    const fire = await import("../../gateway/dispatch-schedule-fire.js");
    const id = await todo("Later");
    expect((await op("POST", `/api/work-items/${id}/assign`, { assignee: s.planner })).status).toBe(200);
    const armed = await tool(armedFrom, "POST", `/api/work-items/${id}/dispatch`, { at: new Date(Date.now() + 3_600_000).toISOString() });
    expect(armed.status, armed.text).toBeLessThan(300);
    // Something it reads after arming: the press is judged again when it fires.
    if (readFirst) expect((await tool(armedFrom, "GET", `/api/work-items/${readFirst}`)).status).toBe(200);
    const started: string[] = [];
    const tally = fire.fireDueDispatchSchedules(h.context, {
      now: new Date(Date.now() + 2 * 3_600_000),
      start: (item) => { started.push(item.id); return { ok: true, status: 201, body: { workItemId: item.id, sessionId: "x", status: "running", reused: false } }; },
    });
    const thread = h.db.prepare("SELECT detail FROM work_item_events WHERE work_item_id = ?").pluck().all(id) as string[];
    return { tally, started: started.filter((started) => started === id), thread };
  }

  it("is started when it fires: its own board's mark holds nothing back", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const result = await armedAndFired(planner);
    expect(result.tally.fired, JSON.stringify(result)).toBe(1);
    expect(result.started).toHaveLength(1);
  });

  it("is started when it fires even though it has read another private board by then: reading limits no write", async () => {
    const finance = (await op("POST", "/api/boards", { name: "Finance" })).body.department as string;
    const financeTodo = (await op("POST", "/api/work-items", { title: "Quarterly figures", department: finance })).body.workItem.id as string;
    const planner = await chat(s.planner);
    const result = await armedAndFired(planner, financeTodo);
    expect(result.tally.fired, JSON.stringify(result)).toBe(1);
    expect(result.tally.skipped).toBe(0);
    expect(result.started).toHaveLength(1);
    expect(result.thread.join(" ")).not.toMatch(/may no longer write to this Todo's board/);
  });
});
