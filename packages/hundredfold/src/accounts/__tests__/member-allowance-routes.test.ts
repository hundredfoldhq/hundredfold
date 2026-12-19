import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-allowance-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));

/**
 * T116, the routes (call C96): what an owner has allowed a board member's own employees is written by an owner in the app and
 * by nobody else; the limit is the owner's to write, there is no default for it, and turning it off keeps it.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let s: Seeded;
let member: Member;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  world = await import("./operator-world.js");
  h = await world.startWorld();
  s = await world.seedWorld(h);
  member = await h.join("allowance-mel@example.test", "viewer", "ops", "Mel");
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
}, 120_000);
afterAll(async () => { await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const sam = (method: string, url: string, body?: unknown) => world.asOwner(h, s.other, method, url, body);
const URL_OF = (id: string) => `/api/people/${id}/employee-allowance`;
const MEL = () => URL_OF(member.userId);
const rowOf = (id: string) => h.db.prepare("SELECT * FROM member_employee_allowance WHERE person = ?").get(`user:${id}`) as Record<string, unknown> | undefined;
const good = { limitUsd: 25, engines: ["claude"], models: ["claude-sonnet-4-5"] };

describe("what an owner has allowed a member's employees", () => {
  it("is off until an owner allows it: no row, no limit shown, and nothing to fill in", async () => {
    const read = await op("GET", MEL());
    expect(read.status, read.text).toBe(200);
    expect(read.body).toMatchObject({ person: `user:${member.userId}`, allowance: null, month: { costUsd: 0, costUnknownTurns: 0 } });
    expect(read.body.choices.engines).toEqual(["claude", "opencode"]);
    // The models offered are those with a known price, concrete ones and not aliases: every one of them is accepted when ticked.
    expect(read.body.choices.models).toEqual(expect.arrayContaining(["claude-sonnet-5-5", "gpt-5.5"]));
    expect(read.body.choices.models).not.toContain("sonnet");
    // By engine too: Claude's are the table's, and opencode's come from opencode's own list, which a test gateway has none of.
    expect(read.body.choices.modelsByEngine.claude).toEqual(expect.arrayContaining(["claude-sonnet-5-5"]));
    expect(read.body.choices.modelsByEngine.opencode).toEqual(expect.any(Array));
    expect(read.body.choices.opencodeCatalogue).toEqual(expect.any(Boolean));
    const { priceFor } = await import("../../shared/model-pricing.js");
    expect((read.body.choices.models as string[]).filter((model) => priceFor(model) === undefined)).toEqual([]);
    expect(rowOf(member.userId)).toBeUndefined();
  });

  it("is refused without a limit, and a limit of 0 is allowed: the limit is the owner's to write, with no default", async () => {
    for (const body of [{ engines: ["claude"], models: ["claude-sonnet-4-5"] }, { ...good, limitUsd: null }, { ...good, limitUsd: "25" }, { ...good, limitUsd: -1 }]) {
      expect((await op("PUT", MEL(), body)).status).toBe(400);
    }
    expect(rowOf(member.userId)).toBeUndefined();
    const zero = await op("PUT", MEL(), { ...good, limitUsd: 0 });
    expect(zero.status, zero.text).toBe(200);
    expect(zero.body.allowance).toMatchObject({ limitUsd: 0, on: true });
  });

  it("takes only an engine that can be held and a model whose price is known", async () => {
    for (const body of [
      { ...good, engines: ["codex"] }, { ...good, engines: [] }, { ...good, models: ["some-unpriced-model"] }, { ...good, models: [] },
      { ...good, account: "claude:nobody" }, { ...good, surprise: true }, { ...good, engines: "claude" },
    ]) {
      const refused = await op("PUT", MEL(), body);
      expect([JSON.stringify(body), refused.status]).toEqual([JSON.stringify(body), 400]);
    }
    const allowed = await op("PUT", MEL(), { ...good, limitUsd: 10, engines: ["claude", "opencode", "claude"], models: [" claude-sonnet-4-5 ", "claude-sonnet-4-5"] });
    expect(allowed.body.allowance).toMatchObject({ limitUsd: 10, engines: ["claude", "opencode"], models: ["claude-sonnet-4-5"], account: null, on: true, turnedOffAt: null });
  });

  it("writes who allowed it and when", async () => {
    await op("PUT", MEL(), good);
    expect(rowOf(member.userId)).toMatchObject({ allowed_by: s.op.slot });
    const again = await sam("PUT", MEL(), { ...good, limitUsd: 40 });
    expect(again.body.allowance).toMatchObject({ limitUsd: 40, allowedBy: s.other.slot });
    expect(Date.parse(again.body.allowance.allowedAt)).not.toBeNaN();
    await h.operator("PUT", MEL(), good);
    expect(rowOf(member.userId)).toMatchObject({ allowed_by: "@operator" });
  });

  it("turns off and keeps the limit and the choices, and allowing again turns it on", async () => {
    await op("PUT", MEL(), { ...good, limitUsd: 12.5 });
    const off = await op("DELETE", MEL());
    expect(off.status, off.text).toBe(200);
    expect(off.body.allowance).toMatchObject({ limitUsd: 12.5, engines: ["claude"], models: ["claude-sonnet-4-5"], on: false, turnedOffBy: s.op.slot });
    expect(rowOf(member.userId)).toMatchObject({ limit_usd: 12.5 });
    const on = await sam("PUT", MEL(), { ...good, limitUsd: 12.5 });
    expect(on.body.allowance).toMatchObject({ on: true, turnedOffAt: null, turnedOffBy: null });
  });

  it("turns off nothing that was never allowed, for nobody who does not exist, and allows no owner's employees", async () => {
    const other = await h.join("allowance-nia@example.test", "viewer", "ops", "Nia");
    const never = await op("DELETE", URL_OF(other.userId));
    expect([never.status, never.body.code]).toEqual([404, "not_allowed"]);
    expect((await op("GET", URL_OF("usr_000000000000"))).status).toBe(404);
    expect((await op("PUT", URL_OF("usr_000000000000"), good)).status).toBe(404);
    const owner = await op("PUT", URL_OF(s.other.id), good);
    expect([owner.status, owner.body.code]).toEqual([409, "not_a_member"]);
    expect(rowOf(s.other.id)).toBeUndefined();
  });

  it("is written by an owner in the app and by nobody else: not an agent's session, not the member", async () => {
    await op("PUT", MEL(), { ...good, limitUsd: 5 });
    const before = rowOf(member.userId);
    const chat = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:allowance", sessionKey: "web:allowance", employee: "alice", people: ["@operator"] } as never).id;
    const asSession = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: chat,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(chat),
    };
    const attempts = [["GET", undefined], ["PUT", { ...good, limitUsd: 9999 }], ["DELETE", undefined]] as const;
    for (const [method, body] of attempts) {
      const session = await h.request(method, MEL(), { bearer: true, headers: asSession, ...(body ? { body } : {}) });
      expect([method, session.status]).toEqual([method, 403]);
      const theirs = await h.as(member, method, MEL(), body);
      expect([method, theirs.status >= 400]).toEqual([method, true]);
    }
    expect(rowOf(member.userId)).toEqual(before);
  });

  it("shows the month's figure, what it is made of and the day it starts again, in the member's calendar's time zone", async () => {
    const person = `user:${member.userId}`;
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:allowance-month", sessionKey: "web:allowance-month", employee: "their-employee" } as never).id;
    h.db.prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'their-employee', 'their-board', ?, ?)").run(session, person, new Date().toISOString());
    h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES ('allowance-1', ?, 'claude', 'sonnet', 'web', ?, 1, 1.5, 10, 1)").run(session, Date.now());
    h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES ('allowance-2', ?, 'claude', 'sonnet', 'web', ?, 1, NULL, 10, 1)").run(session, Date.now());
    const read = await op("GET", MEL());
    expect(read.body.month).toMatchObject({ timeZone: "Europe/London", costUsd: 1.5, chatsCostUsd: 1.5, chats: 1, costUnknownTurns: 1 });
    expect(read.body.month.startsAgain).toMatch(/^\d{4}-\d{2}-01$/);
    expect(Date.parse(read.body.month.since)).toBeLessThanOrEqual(Date.now());
  });
  it("says what holds their next turn, and an owner saving the allowance clears a turn of unknown cost, which a member cannot", async () => {
    const person = `user:${member.userId}`;
    await op("PUT", MEL(), { ...good, limitUsd: 500 });
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:allowance-hold", sessionKey: "web:allowance-hold", employee: "their-employee" } as never).id;
    h.db.prepare("INSERT OR IGNORE INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'their-employee', 'their-board', ?, ?)").run(session, person, new Date().toISOString());
    h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES ('allowance-hold', ?, 'claude', 'sonnet', 'web', ?, 1, NULL, 10, 1)").run(session, Date.now() + 5);
    const held = await op("GET", MEL());
    expect(held.body.month).toMatchObject({ costUnknownTurns: 1, hold: { reason: "cost-unknown", message: expect.stringMatching(/^What one of their turns cost this month is not known, .* until you save this, or until \w{3} 1 \w{3}\.$/) } });
    // The member cannot clear it, and nothing read changes it.
    expect((await h.as(member, "PUT", MEL(), { ...good, limitUsd: 500 })).status).toBeGreaterThanOrEqual(400);
    expect((await op("GET", MEL())).body.month.hold).toMatchObject({ reason: "cost-unknown" });
    // An owner saving it unchanged does.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const cleared = await op("PUT", MEL(), { ...good, limitUsd: 500 });
    expect(cleared.body.month).toMatchObject({ costUnknownTurns: 0, hold: null });
    expect(cleared.body.allowance.costClearedAt).toEqual(expect.any(String));
    // The limit, reached and then at nothing: told to an owner as theirs to raise, never in the member's words ("Your assistants…").
    expect((await op("PUT", MEL(), { ...good, limitUsd: 1 })).body.month.hold).toEqual({ reason: "limit", message: expect.stringMatching(/^They have used this month's allowance, .* until \w{3} 1 \w{3}\. Raise the limit/) });
    expect((await op("PUT", MEL(), { ...good, limitUsd: 0 })).body.month.hold).toEqual({ reason: "limit", message: expect.stringMatching(/^Their limit is \$0,/) });
  });
});
