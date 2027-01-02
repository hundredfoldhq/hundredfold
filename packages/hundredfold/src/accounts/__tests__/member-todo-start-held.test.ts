import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-todo-start-held-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
let version: string | undefined = "9.9.9";
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => version }));

/**
 * A member who presses Start on a Todo given to their own employee is told at once when that employee could not take a turn: their
 * assistants off, the limit reached, the engine being checked or not available. A start that only failed in its session would turn the
 * Todo blocked a moment later, with the reason in that employee's chat alone. Nothing moves and nothing starts. One of their employees
 * that starts or delegates to another of them is answered the same.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let gate: typeof import("../../sessions/held/version-gate.js");
let employee: string;
let board: string;

const allow = (body: Record<string, unknown> = {}) =>
  world.asOwner(h, s.op, "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"], ...body });
const sessionsOf = (): number => h.db.prepare("SELECT COUNT(*) FROM sessions WHERE employee = ?").pluck().get(employee) as number;

beforeAll(async () => {
  world = await import("./operator-world.js");
  const w = await import("./personal-world.js");
  gate = await import("../../sessions/held/version-gate.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-start@example.test", "viewer", "ops", "Cleo");
  await allow();
  await w.reloadOrg(h);
  const made = await h.as(cleo, "POST", "/api/member/employees", { displayName: "Planner", persona: "Plans my week.", engine: "claude", model: "sonnet" });
  expect(made.status, made.text).toBe(201);
  employee = made.body.employee.name;
  board = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department;
}, 120_000);
afterAll(async () => { await h?.close(); });

async function given(title: string, status = "backlog"): Promise<string> {
  const todo = await h.as(cleo, "POST", `/api/member/boards/${board}/todos`, { title });
  expect(todo.status, todo.text).toBe(201);
  const id = todo.body.workItem.id as string;
  expect((await h.as(cleo, "POST", `/api/member/todos/${id}/assign`, { assignee: employee })).status).toBe(200);
  if (status !== "backlog") h.db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run(status, id);
  return id;
}
const statusOf = async (id: string): Promise<string> => (await h.as(cleo, "GET", `/api/member/todos/${id}`)).body.workItem.status;

describe("Start on a Todo given to the member's own agent", () => {
  const FROM = [["To do", "backlog"], ["In review", "in_review"], ["Blocked", "blocked"]] as const;

  it("is refused while the engine's version is being checked, from To do, In review and Blocked: nothing moves and no session is made", async () => {
    for (const [label, status] of FROM) {
      const id = await given(`while being checked ${label}`, status);
      const reply = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
      expect([label, reply.status, reply.body.code, reply.body.error]).toEqual([label, 409, "engine_unavailable", gate.BEING_CHECKED]);
      expect(await statusOf(id), label).toBe(status);
    }
    expect(sessionsOf()).toBe(0);
  });

  it("is refused on a version that failed the check, in the words a chat says, from each of them", async () => {
    gate.writeGate("claude", "9.9.9", "failed", "a request carried a tool outside the session's list");
    for (const [label, status] of FROM) {
      const id = await given(`on a failed version ${label}`, status);
      const reply = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
      expect([label, reply.status, reply.body.code, reply.body.error]).toEqual([label, 409, "engine_unavailable", gate.NOT_AVAILABLE]);
      expect(JSON.stringify(reply.body)).not.toMatch(/tool outside|9\.9\.9/);
      expect(await statusOf(id), label).toBe(status);
    }
    expect(sessionsOf()).toBe(0);
  });

  it("is refused when the engine's version cannot be read", async () => {
    version = undefined;
    const id = await given("no version");
    const reply = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
    version = "9.9.9";
    expect(reply.status).toBe(409);
    expect(reply.body.code).toBe("engine_unavailable");
    expect(await statusOf(id)).toBe("backlog");
  });

  it("starts once the version has passed and the assistants are on", async () => {
    gate.writeGate("claude", "9.9.9", "passed");
    const id = await given("when it can");
    const reply = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
    expect(reply.status, reply.text).toBeLessThan(300);
    expect(await statusOf(id)).toBe("executing");
    expect(sessionsOf()).toBe(1);
  });
});

describe("the same Todo started by another of the member's agents", () => {
  let colleague: string;
  let asking: string;
  let headers: (id: string) => Record<string, string>;
  const held = (method: string, url: string, body: unknown) => h.request(method, url, { bearer: true, headers: headers(asking), body });
  const sessionsFor = (name: string): number => h.db.prepare("SELECT COUNT(*) FROM sessions WHERE employee = ?").pluck().get(name) as number;
  const todos = (): number => h.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get() as number;
  const holder = (id: string): string | null => h.db.prepare("SELECT assignee FROM work_items WHERE id = ?").pluck().get(id) as string | null;

  beforeAll(async () => {
    const made = await h.as(cleo, "POST", "/api/member/employees", { displayName: "Scribe", persona: "Writes things down.", engine: "claude", model: "sonnet" });
    expect(made.status, made.text).toBe(201);
    colleague = made.body.employee.name;
    const { createSession } = await import("../../sessions/registry.js");
    const { holdDecision } = await import("../../sessions/held/standing.js");
    const identity = await import("../../mcp/identity.js");
    const person = `user:${cleo.userId}`;
    const { grant } = holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } };
    asking = createSession({ engine: "claude", source: "web", sourceRef: "start-held:asking", sessionKey: "start-held:asking", employee, held: grant, people: [person] } as never).id;
    headers = (id) => ({
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    });
  });

  /** What stops the colleague, the code it is refused with, and how it is put right again. */
  const STOPS: Array<[string, string, () => Promise<unknown>]> = [
    ["its version is being checked", "engine_unavailable", async () => gate.writeGate("claude", "9.9.9", "checking")],
    ["its version failed", "engine_unavailable", async () => gate.writeGate("claude", "9.9.9", "failed", "a tool outside the list")],
    ["its model is no longer ticked", "model", async () => allow({ models: ["opus"] })],
    ["the limit is reached", "limit", async () => allow({ limitUsd: 0 })],
  ];
  const putRight = async (): Promise<void> => { gate.writeGate("claude", "9.9.9", "passed"); await allow(); };

  it.each(STOPS)("is refused as the member's own Start is when %s: by a start and by a delegation, from To do and In review, and for a new Todo", async (why, code, stop) => {
    for (const status of ["backlog", "in_review"]) {
      const mine = await given(`${why}, held by the colleague, ${status}`, status);
      h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(colleague, mine);
      const other = await given(`${why}, to delegate, ${status}`, status);
      await stop();
      const own = await h.as(cleo, "POST", `/api/member/todos/${mine}/start`, {});
      expect([own.status, own.body.code], own.text).toEqual([409, code]);
      const before = todos();
      const answers = [
        await held("POST", `/api/work-items/${mine}/dispatch`, {}),
        await held("POST", "/api/delegations", { task: "Do it", employee: colleague, workItemId: other }),
        await held("POST", "/api/delegations", { task: "Something new", employee: colleague }),
      ];
      for (const reply of answers) expect([reply.status, reply.body.code, reply.body.error], reply.text).toEqual([409, code, own.body.error]);
      expect([await statusOf(mine), await statusOf(other)]).toEqual([status, status]);
      expect([holder(mine), holder(other)]).toEqual([colleague, employee]);
      expect([todos(), sessionsFor(colleague)]).toEqual([before, 0]);
      await putRight();
    }
  });

  it("goes ahead when it can take the turn: a delegation from In review puts the Todo in progress", async () => {
    const id = await given("can be delegated", "in_review");
    const reply = await held("POST", "/api/delegations", { task: "Do it", employee: colleague, workItemId: id });
    expect(reply.status, reply.text).toBe(201);
    expect([await statusOf(id), holder(id), sessionsFor(colleague)]).toEqual(["executing", colleague, 1]);
  });

  it("says nothing of a Todo its person may no longer read when a keyed delegation is sent again", async () => {
    const body = { task: "A keyed errand that moves away", employee: colleague, idempotencyKey: "held-moved" };
    const first = await held("POST", "/api/delegations", body);
    expect(first.status, first.text).toBe(201);
    const { workItemId: id, sessionId } = first.body;
    const readable = await held("POST", "/api/delegations", body);
    expect([readable.status, readable.body.sessionId, readable.body.replayed], readable.text).toEqual([200, sessionId, true]);
    h.db.prepare("UPDATE work_items SET department = ?, title = 'Renamed out of sight' WHERE id = ?").run(s.opBoard, id);
    expect((await held("GET", `/api/work-items/${id}`, undefined)).status).toBe(404);
    const before = [todos(), sessionsFor(colleague)];
    const again = await held("POST", "/api/delegations", body);
    expect(again.status, again.text).toBe(409);
    for (const told of [id, sessionId, "Renamed out of sight"]) expect(again.text).not.toContain(told);
    expect([todos(), sessionsFor(colleague)]).toEqual(before);
  });
});
