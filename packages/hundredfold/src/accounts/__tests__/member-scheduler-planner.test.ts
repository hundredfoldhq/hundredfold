import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-scheduler-planner-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

/**
 * A board member chooses one of their own employees as their calendar's planner (calls C86 and C96), through the routes the settings page
 * uses: what the planner row is told, the one write that names it, and the words each refusal is given.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let dee: Member;
let ned: Member;
let deeTwo: Member;
const dee2 = (): Member => deeTwo;

beforeAll(async () => {
  world = await import("./operator-world.js");
  const w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-sched@example.test", "viewer", "ops", "Cleo");
  dee = await h.join("dee-sched@example.test", "viewer", "ops", "Dee");
  ned = await h.join("ned-sched@example.test", "viewer", "ops", "Ned");
  deeTwo = await h.join("dee2-sched@example.test", "viewer", "ops", "Dee Two");
  await allow(deeTwo);
  await allow(cleo);
  await allow(ned);
  for (const who of [cleo, dee, ned]) expect((await h.as(who, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
}, 120_000);
afterAll(async () => { await h?.close(); });

const allow = (m: Member, body: Record<string, unknown> = {}) =>
  world.asOwner(h, s.op, "PUT", `/api/people/${m.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"], ...body });
const mine = (m: Member, method: string, url: string, body?: unknown) => h.as(m, method, url, body);
const GOOD = { displayName: "Cleo's helper", persona: "Plans my week, kindly.", engine: "claude", model: "sonnet" };
const made = async (m: Member, extra: Record<string, unknown> = {}) => {
  const reply = await mine(m, "POST", "/api/member/employees", { ...GOOD, ...extra });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.employee as { name: string };
};
const planner = async (m: Member) => (await mine(m, "GET", "/api/calendar/settings")).body.planner;
const choose = async (m: Member, employee: string | null) => {
  const config = (await mine(m, "GET", "/api/calendar/config")).body;
  return mine(m, "PATCH", "/api/calendar/config", { set: { employee }, expectedVersion: config.version });
};

describe("what the planner row is told", () => {
  it("says a member never allowed has none to choose, and that no planner is made for them", async () => {
    expect(await planner(dee)).toEqual({ employee: null, offer: false, unavailable: "board_member", member: { allowance: "never", notUsed: null, choices: [] } });
    const asked = await mine(dee, "POST", "/api/calendar/planner", {});
    // The member's gate does not let the offer through at all: nothing is made by asking.
    expect(asked.status).toBe(403);
  });

  it("lists their own employees while their employees are on, and only theirs", async () => {
    const pat = await made(cleo);
    const reply = await planner(cleo);
    expect(reply.member).toMatchObject({ allowance: "on", notUsed: null });
    expect(reply.member.choices).toEqual([expect.objectContaining({ name: pat.name, engine: "claude", model: "sonnet", refusal: null })]);
    // Another member sees none of it, and neither does a company employee or the operator's.
    expect(JSON.stringify(await planner(ned))).not.toContain(pat.name);
    expect((await mine(ned, "GET", `/api/calendar/settings?owner=user:${cleo.userId}`)).status).toBe(403);
  });
});

describe("choosing one", () => {
  it("names one of their own employees, and no other: not a company employee, another member's, or none that exists", async () => {
    const pat = (await planner(cleo)).member.choices[0].name as string;
    const chosen = await choose(cleo, pat);
    expect(chosen.status, chosen.text).toBe(200);
    expect(await planner(cleo)).toMatchObject({ employee: pat, member: { notUsed: null } });
    const nedsOwn = await made(ned);
    for (const name of ["alice", nedsOwn.name, "nobody-of-that-name"]) {
      const refused = await choose(cleo, name);
      expect([refused.status, refused.body.code], name).toEqual([422, "calendar_config_invalid"]);
    }
    // What was chosen before is still chosen after the refusals.
    expect((await planner(cleo)).employee).toBe(pat);
    expect((await choose(cleo, null)).status).toBe(200);
    expect((await planner(cleo)).employee).toBeNull();
  });

  it("refuses an employee whose model the owners no longer tick, and shows it as refused in the list", async () => {
    const pat = (await planner(cleo)).member.choices[0].name as string;
    await allow(cleo, { models: ["haiku"] });
    try {
      const refused = await choose(cleo, pat);
      expect([refused.status, refused.body.code]).toEqual([422, "calendar_config_invalid"]);
      expect(refused.body.problems.join(" ")).toMatch(/model sonnet, which this person's owners have not allowed/);
      expect((await planner(cleo)).member.choices[0].refusal).toMatch(/^it runs on the model sonnet, which your owners have not allowed$/);
    } finally {
      await allow(cleo);
    }
  });

  it("goes on without it once their employees are turned off, and says why; and again when turned on", async () => {
    const pat = (await planner(cleo)).member.choices[0].name as string;
    expect((await choose(cleo, pat)).status).toBe(200);
    await world.asOwner(h, s.op, "DELETE", `/api/people/${cleo.userId}/employee-allowance`);
    const off = await planner(cleo);
    expect(off).toMatchObject({ employee: pat, member: { allowance: "off", choices: [], notUsed: expect.stringMatching(/not turned on/) } });
    const config = (await mine(cleo, "GET", "/api/calendar/config")).body;
    expect(config.problems).toEqual([]);
    expect(config.warnings).toEqual([expect.stringMatching(/not used: this person's employees are not turned on/)]);
    await allow(cleo);
    expect((await planner(cleo)).member.notUsed).toBeNull();
  });

  it("names none once the employee is removed: the file is cleared with it", async () => {
    const pat = (await planner(cleo)).member.choices[0].name as string;
    expect((await choose(cleo, pat)).status).toBe(200);
    const removed = await mine(cleo, "DELETE", `/api/member/employees/${pat}`);
    expect(removed.status, removed.text).toBe(200);
    expect(await planner(cleo)).toMatchObject({ employee: null, member: { allowance: "on", choices: [] } });
  });
});

describe("what the chosen employee's problems and removal do", () => {
  it("says why the employee the file names cannot run it once its model is no longer ticked, though the file has the problem already", async () => {
    const pat = await made(ned);
    expect((await choose(ned, pat.name)).status).toBe(200);
    await allow(ned, { models: ["haiku"] });
    try {
      const row = (await planner(ned)).member;
      expect(row.choices.find((choice: { name: string }) => choice.name === pat.name)).toMatchObject({ refusal: "it runs on the model sonnet, which your owners have not allowed" });
    } finally {
      await allow(ned);
    }
  });

  it("ends a scheduler run that runs as the removed employee, and one that runs as another is left", async () => {
    const pat = await made(dee2());
    const other = await made(dee2(), { displayName: "Second" });
    const registry = await import("../../sessions/registry.js");
    const person = `user:${deeTwo.userId}`;
    const hold = { person, toolset: "calendar-run" as const, tools: ["calendar_run_context", "calendar_run_submit"] };
    const run = (employee: string) => {
      const id = registry.createSession({ engine: "claude", source: "calendar", sourceRef: `run-${Math.random()}`, sessionKey: `run-${Math.random()}`, employee, held: hold, people: [person] } as never).id;
      registry.updateSession(id, { status: "running" } as never);
      return id;
    };
    const [removed, kept] = [run(pat.name), run(other.name)];
    const removal = await mine(deeTwo, "DELETE", `/api/member/employees/${pat.name}`);
    expect(removal.status, removal.text).toBe(200);
    const statusOf = (id: string) => h.db.prepare("SELECT status FROM sessions WHERE id = ?").pluck().get(id);
    expect(statusOf(removed)).not.toBe("running");
    expect(statusOf(kept)).toBe("running");
  });
});
