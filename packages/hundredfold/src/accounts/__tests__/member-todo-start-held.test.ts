import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-todo-start-held-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
let version: string | undefined = "9.9.9";
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => version }));

/**
 * A member who presses Start on a Todo given to their own employee is told at once when that employee could not take a turn: their
 * assistants off, the limit reached, the engine being checked or not available. They have no route that reads the session a start
 * makes, so a start that only failed in it would leave the Todo running and nobody answering. Nothing moves and nothing starts.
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

describe("Start on a Todo given to the member's own employee", () => {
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
