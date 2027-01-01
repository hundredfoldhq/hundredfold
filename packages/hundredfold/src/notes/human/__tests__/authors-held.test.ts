import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "../../../accounts/__tests__/board-harness.js";

/**
 * specs/025-notes-canvas, T011: what a member's own agent writes is by everybody behind its chat, not by the member whose
 * name the Todo routes store it under.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-text-authors-held-"));

vi.mock("../../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

let h: BoardHarness;
let cleo: Member;
let board: string;
let identity: typeof import("../../../mcp/identity.js");
let registry: typeof import("../../../sessions/registry.js");
let standing: typeof import("../../../sessions/held/standing.js");

const PLANNER = "cleos-planner";

beforeAll(async () => {
  const world = await import("../../../accounts/__tests__/operator-world.js");
  const personal = await import("../../../accounts/__tests__/personal-world.js");
  h = await world.startWorld();
  cleo = await h.join("cleo@example.test", "collaborator", "ops", "Cleo");
  (await import("../../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  board = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  await personal.makePersonalEmployee(h, board, `user:${cleo.userId}`, PLANNER);
  await personal.reloadOrg(h);
  identity = await import("../../../mcp/identity.js");
  registry = await import("../../../sessions/registry.js");
  standing = await import("../../../sessions/held/standing.js");
  (await import("../../../gateway/org-personal.js")).installPersonalEmployeeGuard();
}, 120_000);
afterAll(async () => { await h?.close(); });

function heldSession(): string {
  const person = `user:${cleo.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: "authors-held", sessionKey: "authors-held", employee: PLANNER, held: grant, people: [person],
  } as never).id;
}

const recorded = (ref: string): string[] =>
  [...new Set(h.db.prepare("SELECT person FROM text_authors WHERE ref = ? ORDER BY id").pluck().all(ref) as string[])];

describe("a member's own agent", () => {
  it("is recorded as its chat's people for what it writes, never as its member alone", async () => {
    const id = heldSession();
    const headers = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id)!,
    };
    const agent = async (method: string, url: string, body: unknown) => {
      const reply = await h.request(method, url, { bearer: true, headers, body });
      expect(reply.status, reply.text).toBeLessThan(300);
      return reply.body;
    };
    // This chat was made without saying who is behind it. An agent that is a person's own works from their description of it,
    // so they are behind it too, and neither alone is the answer.
    const theirs = ["unrecorded", `user:${cleo.userId}`];
    const todo = (await agent("POST", "/api/work-items", { title: "Plan the week", department: board })).workItem;
    expect(recorded(todo.id)).toEqual(theirs);
    const comment = (await agent("POST", `/api/work-items/${todo.id}/comments`, { body: "Drafted" })).comment;
    expect(recorded(comment.id)).toEqual(theirs);
    await agent("PATCH", `/api/work-items/${todo.id}`, { title: "Plan next week", expectedVersion: h.db.prepare("SELECT version FROM work_items WHERE id = ?").pluck().get(todo.id) });
    expect(recorded(todo.id)).toEqual(theirs);
  });
});
