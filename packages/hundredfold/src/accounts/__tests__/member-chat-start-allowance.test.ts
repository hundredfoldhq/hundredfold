import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-chat-start-allowance-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
let version: string | undefined = "9.9.9";
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => version }));

/**
 * A chat started with one of the member's own employees is refused at once when that employee could not take a turn (assistants off,
 * the limit reached, a model no longer ticked, the engine being checked or not available), in the same words and with the same code
 * whoever starts it: the member's own route, or another of their employees. No session is made, so no empty chat is left behind.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let gate: typeof import("../../sessions/held/version-gate.js");
let planner: string;
let scribe: string;
let asking: string;
let headers: (id: string) => Record<string, string>;

const allow = (body: Record<string, unknown> = {}) =>
  world.asOwner(h, s.op, "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"], ...body });
const sessionsCount = (): number => h.db.prepare("SELECT COUNT(*) FROM sessions WHERE employee IN (?, ?) AND id <> ?").pluck().get(planner, scribe, asking) as number;
const held = (body: unknown) => h.request("POST", "/api/sessions", { bearer: true, headers: headers(asking), body });
const mine = (body: unknown) => h.as(cleo, "POST", "/api/member/chats", body);

beforeAll(async () => {
  world = await import("./operator-world.js");
  const w = await import("./personal-world.js");
  gate = await import("../../sessions/held/version-gate.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-chat-start@example.test", "viewer", "ops", "Cleo");
  await allow();
  await w.reloadOrg(h);
  for (const [displayName, persona] of [["Planner", "Plans my week."], ["Scribe", "Writes things down."]]) {
    const made = await h.as(cleo, "POST", "/api/member/employees", { displayName, persona, engine: "claude", model: "sonnet" });
    expect(made.status, made.text).toBe(201);
    if (displayName === "Planner") planner = made.body.employee.name; else scribe = made.body.employee.name;
  }
  const { createSession } = await import("../../sessions/registry.js");
  const { holdDecision } = await import("../../sessions/held/standing.js");
  const identity = await import("../../mcp/identity.js");
  const person = `user:${cleo.userId}`;
  const { grant } = holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } };
  asking = createSession({ engine: "claude", source: "web", sourceRef: "chat-allowance:asking", sessionKey: "chat-allowance:asking", employee: planner, held: grant, people: [person] } as never).id;
  headers = (id) => ({
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
  });
}, 120_000);
afterAll(async () => { await h?.close(); });

/** What stops the colleague, the code it is refused with, and how it is put right again. */
const STOPS: Array<[string, string, () => Promise<unknown>]> = [
  ["its version is being checked", "engine_unavailable", async () => gate.writeGate("claude", "9.9.9", "checking")],
  ["its version failed", "engine_unavailable", async () => gate.writeGate("claude", "9.9.9", "failed", "a tool outside the list")],
  ["its model is no longer ticked", "model", async () => allow({ models: ["opus"] })],
  ["the limit is reached", "limit", async () => allow({ limitUsd: 0 })],
  ["the assistants are turned off", "not-allowed", async () => world.asOwner(h, s.op, "DELETE", `/api/people/${cleo.userId}/employee-allowance`)],
];
const putRight = async (): Promise<void> => { gate.writeGate("claude", "9.9.9", "passed"); await allow(); };

describe("a chat started with one of the member's own employees", () => {
  it.each(STOPS)("is refused in the same words and code by both routes when %s, and no session is made", async (_why, code, stop) => {
    gate.writeGate("claude", "9.9.9", "passed");
    await stop();
    const before = sessionsCount();
    const own = await mine({ employee: scribe, prompt: "Hello" });
    const colleague = await held({ employee: scribe, prompt: "Hello" });
    expect([own.status, own.body.code], own.text).toEqual([409, code]);
    expect([colleague.status, colleague.body.code, colleague.body.error], colleague.text).toEqual([409, code, own.body.error]);
    expect(sessionsCount()).toBe(before);
    await putRight();
  });

  it("is made by both routes once the employee can take a turn", async () => {
    await putRight();
    const own = await mine({ employee: scribe, prompt: "Hello" });
    expect(own.status, own.text).toBe(201);
    const colleague = await held({ employee: scribe, prompt: "Hello again" });
    expect(colleague.status, colleague.text).toBe(201);
    expect(sessionsCount()).toBe(2);
  });
});
