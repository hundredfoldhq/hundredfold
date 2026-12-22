import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, settings, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, emptyCalendar, expectStatus, call, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { home } from "../../gateway/__tests__/todo-route-harness.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({
  ...await original<object>(),
  heldEngineMayRun: () => true,
  heldRunVerdict: () => ({ ok: true }),
}));

/**
 * A board member's scheduler runs on one of their own employees while their owners have their employees on (calls C86 and C96): the run is
 * held to the scheduler's two tools, asked of the allowance before it starts, counted against the limit, and runs on the engine and model
 * the employee names, which the owners ticked. Never allowed, turned off, or the employee removed: it goes on without one.
 */

let h: RunsHarness;
let member: string;
let other: string;
let board: string;
let host: { getConfig: () => ReturnType<RunsHarness["context"]["getConfig"]>; emit: () => void };

beforeAll(async () => {
  h = await startRuns();
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  const make = (email: string) => {
    const user = createUser(h.db, { email, displayName: email.split("@")[0]!, passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    upsertGrant(h.db, { userId: user.id, department: "platform", role: "collaborator", grantedBy: "@operator" });
    return `user:${user.id}`;
  };
  member = make("sched-emp@example.test");
  other = make("sched-other@example.test");
  host = { getConfig: () => h.context.getConfig(), emit: () => undefined };
}, 60_000);
afterAll(() => stopRuns(h));

/** The member's personal board, as the member's own route finds it. */
async function boardOf(person: string): Promise<string> {
  const { memberActor, personalBoard } = await import("../../gateway/private-boards.js");
  return personalBoard(host, memberActor(person.slice("user:".length))).body.department as string;
}

const allow = async (patch: Partial<{ limitUsd: number; engines: Array<"claude" | "opencode">; models: string[] }> = {}) => {
  const { allowMember } = await import("../../sessions/held/member-allowance.js");
  allowMember(h.db, member, { limitUsd: 100, engines: ["claude"], models: ["sonnet"], account: null, ...patch }, "@operator");
};
const turnOff = async () => (await import("../../sessions/held/member-allowance.js")).turnOffMember(h.db, member, "@operator");

async function ownEmployee(name = "Pat", fields: Record<string, string> = {}): Promise<string> {
  const { makeOwnEmployee } = await import("../../gateway/personal-employee-make.js");
  const made = makeOwnEmployee(host, member, board, { displayName: name, persona: "Plans my days.", engine: "claude", model: "sonnet", ...fields });
  if (!made.ok) throw new Error(made.error);
  return made.name;
}

async function nameInFile(employee: string | null, owner = member): Promise<void> {
  const { configPathOf } = await import("../config-path.js");
  fs.mkdirSync(path.join(home, "calendar"), { recursive: true });
  fs.writeFileSync(path.join(home, configPathOf(owner)), `---\n${employee === null ? "" : `employee: ${employee}\n`}---\nKeep the mornings free\n`);
}

const rows = () => h.db.prepare("SELECT status, skip_reason AS reason, summary, employee FROM calendar_runs WHERE owner = ? ORDER BY rowid").all(member) as
  Array<{ status: string; reason: string | null; summary: string | null; employee: string | null }>;
const check = async () => (await import("../runs/gates.js")).checkConfig(h.context.getConfig(), member);

beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  board = await boardOf(member);
  emptyRuns(h);
  // Nothing of a member's is left from the case before: the employees, their allowance, their runs.
  const { removePersonalEmployee } = await import("../privacy/personal-employees.js");
  for (const name of h.db.prepare("SELECT employee FROM personal_employees WHERE person = ?").pluck().all(member) as string[]) removePersonalEmployee(h.db, name, { mark: false });
  h.db.prepare("DELETE FROM member_employee_allowance").run();
  h.db.prepare("DELETE FROM member_allowance_notices").run();
  const { updateOwnerSettings } = await import("../store.js");
  updateOwnerSettings(h.db, member, { enabled: true }, h.context.getConfig());
  await nameInFile(null);
  await giveTodo("Held work");
});

/** Something new on their calendar, so that the next run has a reason to start. */
async function giveTodo(title: string): Promise<void> {
  const id = await planned(title, { estimateMin: 60 }, { department: "platform" });
  const { version } = (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
  await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: member, expectedVersion: version }), 200);
  await settle();
}

describe("a member's scheduler on one of their own employees", () => {
  it("runs as the employee while their employees are on, on a model the operator's own list does not name (the owners' ticks are the member's list): held to the scheduler's tools, started for the person, on the employee's engine and model", async () => {
    await allow();
    const pat = await ownEmployee();
    await nameInFile(pat);
    expect((await check()).problems).toEqual([]);
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
    const { input } = h.spawned[0]!;
    expect(input).toMatchObject({ employee: pat, engine: "claude", model: "sonnet", starter: { kind: "run" } });
    expect(input.held).toMatchObject({ person: member, toolset: "calendar-run" });
    expect(rows()).toEqual([expect.objectContaining({ status: "running", employee: pat })]);
    // The start itself is the gateway's: the employee is reached by that run alone, and by nobody's run but its person's.
    const { reachRefusalFor } = await import("../privacy/dispatch-refusal.js");
    const { runStarter } = await import("../runs/session.js");
    expect(reachRefusalFor(h.db, pat, runStarter(member))).toBeUndefined();
    expect(reachRefusalFor(h.db, pat, runStarter(other))?.code).toBe("personal_employee");
    expect(reachRefusalFor(h.db, pat, runStarter("@operator"))?.code).toBe("personal_employee");
  });

  it("counts the run against their limit, and asks the allowance before it: at the limit the run is not started, and says why", async () => {
    await allow({ limitUsd: 5 });
    const pat = await ownEmployee();
    await nameInFile(pat);
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
    // What the run cost is the member's month, whoever the run was.
    h.db.prepare("UPDATE calendar_runs SET status = 'applied', ended_at = ?, cost_usd = 6 WHERE owner = ?").run(new Date().toISOString(), member);
    const { spendOfPerson } = await import("../runs/spend.js");
    expect(spendOfPerson(h.db, member, new Date(at(MONDAY, "00:00")).toISOString().slice(0, 8) + "01T00:00:00.000Z").costUsd).toBe(6);
    await giveTodo("More work");
    const fired = await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
    expect(JSON.stringify(fired)).toMatch(/limit of \$5/);
    expect(rows().at(-1)).toMatchObject({ status: "skipped", reason: "monthly_cost_cap" });
  });

  it("stops at a limit of 0 as well, and the owners are told once", async () => {
    await allow({ limitUsd: 0 });
    const pat = await ownEmployee("Pat", {});
    await nameInFile(pat);
    await h.runs.fire(member, "manual");
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(0);
    expect(h.told.filter((line) => /reached the limit/.test(line))).toHaveLength(1);
  });

  it("goes on without an employee, as before, for a member who was never allowed", async () => {
    // The file names an employee that exists; with no allowance it is not used, and the file is not touched.
    await allow();
    const pat = await ownEmployee();
    h.db.prepare("DELETE FROM member_employee_allowance").run();
    await nameInFile(pat);
    const verdict = await check();
    expect(verdict.problems).toEqual([]);
    expect(verdict.warnings).toEqual([expect.stringMatching(/not used: this person's agents are not turned on/)]);
    await h.runs.fire(member, "manual");
    expect(h.spawned[0]!.input.employee).toBeNull();
    expect(h.spawned[0]!.input.held).toMatchObject({ toolset: "calendar-run" });
    expect(fs.readFileSync(path.join(home, "calendar", `${member.replace(":", "-")}.md`), "utf-8")).toContain(`employee: ${pat}`);
  });

  it("goes on without an employee once their employees are turned off, and runs on it again when they are turned on", async () => {
    await allow();
    const pat = await ownEmployee();
    await nameInFile(pat);
    await turnOff();
    expect((await check()).settings.employee).toBeNull();
    await h.runs.fire(member, "manual");
    expect(h.spawned[0]!.input.employee).toBeNull();
    await allow();
    expect((await check()).settings.employee).toBe(pat);
  });

  it("goes on without an employee once it is removed, whether the file was cleared or could not be", async () => {
    await allow();
    const pat = await ownEmployee();
    await nameInFile(pat);
    const { removeOwnEmployee } = await import("../../gateway/personal-employee-remove.js");
    const removed = removeOwnEmployee(host, member, pat);
    expect(removed).toMatchObject({ ok: true, calendars: { cleared: [member], left: [] } });
    expect((await check()).settings.employee).toBeNull();
    // A file that went on naming it (one that could not be edited) is no problem for the run either: the name is not used.
    await nameInFile(pat);
    const verdict = await check();
    expect(verdict.problems).toEqual([]);
    expect(verdict.warnings).toEqual([expect.stringMatching(/not used: it was removed/)]);
    await h.runs.fire(member, "manual");
    expect(h.spawned[0]!.input.employee).toBeNull();
  });
});

describe("what a member's calendar may name", () => {
  it("refuses a company employee, though the operator lists it for the calendar, and another person's employee", async () => {
    await allow();
    const orgDir = path.join(home, "org", "platform");
    fs.mkdirSync(orgDir, { recursive: true });
    fs.writeFileSync(path.join(orgDir, "alice.yaml"), "name: alice\ndisplayName: Alice\ndepartment: platform\nrank: employee\nengine: claude\nmodel: sonnet\npersona: a company employee\n");
    (await import("../../gateway/org-registry.js")).refreshOrg(h.context.getConfig());
    settings.calendar = { ...settings.calendar, runs: { allowed: { models: ["sonnet"], employees: ["alice"] } } } as typeof settings.calendar;
    const { allowMember } = await import("../../sessions/held/member-allowance.js");
    allowMember(h.db, other, { limitUsd: 100, engines: ["claude"], models: ["sonnet"], account: null }, "@operator");
    const { makeOwnEmployee } = await import("../../gateway/personal-employee-make.js");
    const theirs = makeOwnEmployee(host, other, await boardOf(other), { displayName: "Theirs", persona: "x", engine: "claude", model: "sonnet" });
    if (!theirs.ok) throw new Error(theirs.error);
    for (const name of ["alice", theirs.name]) {
      await nameInFile(name);
      const verdict = await check();
      expect(verdict.problems, name).toEqual([expect.stringMatching(/board member's scheduler runs on one of those or on none/)]);
    }
    // The same company employee is allowed an owner's calendar, which is not touched by this.
    await nameInFile("alice", "@operator");
    const { checkConfig } = await import("../runs/gates.js");
    expect(checkConfig(h.context.getConfig(), "@operator").problems).toEqual([]);
  });

  it("refuses an employee whose engine or model the owners did not tick, or no longer tick, and holds the run with the reason", async () => {
    await allow();
    const pat = await ownEmployee();
    await nameInFile(pat);
    expect((await check()).problems).toEqual([]);
    await allow({ models: ["haiku"] });
    expect((await check()).problems).toEqual([expect.stringMatching(/runs on the model sonnet, which this person's owners have not allowed/)]);
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(0);
    await allow({ models: ["sonnet", "haiku"], engines: ["opencode"] });
    expect((await check()).problems).toEqual([expect.stringMatching(/runs on claude, which this person's owners have not allowed/)]);
  });

  it("judges what the run will use: a file that sets another model than the employee's does not get round the owners' list", async () => {
    await allow();
    const pat = await ownEmployee();
    const { configPathOf } = await import("../config-path.js");
    settings.calendar = { ...settings.calendar, runs: { allowed: { models: ["sonnet", "opus"] } } } as typeof settings.calendar;
    fs.writeFileSync(path.join(home, configPathOf(member)), `---\nemployee: ${pat}\nmodel: opus\n---\nRules\n`);
    expect((await check()).problems).toEqual([expect.stringMatching(/runs on the model opus, which this person's owners have not allowed/)]);
  });
});

describe("the instance's own lists", () => {
  it("name a family's model by its short name too, and nothing else of the family", async () => {
    await allow({ models: ["claude-sonnet-5-5", "claude-sonnet-4-6"] });
    const pat = await ownEmployee("Pat", { model: "claude-sonnet-5-5" });
    await nameInFile(pat);
    settings.calendar = { ...settings.calendar, runs: { allowed: { models: ["sonnet"] } } } as typeof settings.calendar;
    expect((await check()).problems).toEqual([]);
    // An older one the owners also ticked is not what `sonnet` runs.
    const sam = await ownEmployee("Sam", { model: "claude-sonnet-4-6" });
    await nameInFile(sam);
    expect((await check()).problems).toEqual([expect.stringMatching(/runs on the model claude-sonnet-4-6, which the operator does not allow/)]);
  });

  it("skip a run on a model the owners ticked and the instance's list leaves out, with the reason; a model on both runs; no list written, the ticks alone decide", async () => {
    await allow();
    const pat = await ownEmployee();
    await nameInFile(pat);
    // Ticked by the owners, and not on the operator's list of models: held, and said so.
    settings.calendar = { ...settings.calendar, runs: { allowed: { models: ["opus"] } } } as typeof settings.calendar;
    expect((await check()).problems).toEqual([expect.stringMatching(/runs on the model sonnet, which the operator does not allow \(calendar\.runs\.allowed\.models\)/)]);
    // The planner row says so, in the member's words.
    const { plannerState } = await import("../planner.js");
    expect(plannerState(h.db, member, h.context.getConfig()).member?.choices).toEqual([expect.objectContaining({ name: pat, refusal: "it runs on the model sonnet, which this instance does not allow for scheduler runs" })]);
    const fired = await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(0);
    expect(JSON.stringify(fired)).toMatch(/config_problem/);
    expect(rows().at(-1)).toMatchObject({ status: "skipped", reason: "config_problem" });
    // The engine too.
    settings.calendar = { ...settings.calendar, runs: { allowed: { engines: ["opencode"] } } } as typeof settings.calendar;
    expect((await check()).problems).toEqual([expect.stringMatching(/runs on claude, which the operator does not allow \(calendar\.runs\.allowed\.engines\)/)]);
    // On both lists: it runs.
    settings.calendar = { ...settings.calendar, runs: { allowed: { engines: ["claude"], models: ["sonnet"] } } } as typeof settings.calendar;
    expect((await check()).problems).toEqual([]);
    emptyRuns(h);
    settings.calendar = { ...settings.calendar, runs: { allowed: { engines: ["claude"], models: ["sonnet"] } } } as typeof settings.calendar;
    await giveTodo("One more");
    await h.runs.fire(member, "manual");
    expect(h.spawned[0]!.input).toMatchObject({ employee: pat, model: "sonnet" });
    // Neither written: only the ticks apply.
    settings.calendar = { enabled: true, timeZone: "Europe/London" } as typeof settings.calendar;
    expect((await check()).problems).toEqual([]);
  });
});

describe("the allowance is asked as the run's own turn begins", () => {
  it("refuses a turn of an employee's run that the owners no longer allow, and asks nothing more of a run with none", async () => {
    const { checkMemberTurn } = await import("../../sessions/held/allowance-check.js");
    await allow();
    const config = h.context.getConfig();
    const turn = { person: member, toolset: "calendar-run" as const, engine: "claude", model: "sonnet" };
    expect(checkMemberTurn(h.db, config, { ...turn, withEmployee: true })).toEqual({ ok: true });
    await allow({ models: ["haiku"] });
    expect(checkMemberTurn(h.db, config, { ...turn, withEmployee: true })).toMatchObject({ ok: false, reason: "model" });
    // The run with no employee is as it was: the limit and an unknown cost only.
    expect(checkMemberTurn(h.db, config, turn)).toEqual({ ok: true });
    await turnOff();
    expect(checkMemberTurn(h.db, config, { ...turn, withEmployee: true })).toMatchObject({ ok: false, reason: "not-allowed" });
    expect(checkMemberTurn(h.db, config, turn)).toEqual({ ok: true });
  });
});

describe("a run that the owners' ticks or the employees' end stop", () => {
  it("skips a run whose job names a model the owners did not tick, whatever the file says, and says why", async () => {
    await allow();
    const pat = await ownEmployee();
    await nameInFile(pat);
    const options = (h.runs as unknown as { options: { job?: () => { model?: string } } }).options;
    options.job = () => ({ model: "claude-haiku-4-5" });
    try {
      expect((await check()).problems).toEqual([]);
      const fired = await h.runs.fire(member, "manual");
      expect(h.spawned).toHaveLength(0);
      expect(JSON.stringify(fired)).toMatch(/model your owners have not allowed/);
      expect(rows().at(-1)).toMatchObject({ status: "skipped" });
    } finally {
      options.job = undefined;
    }
  });

  /** A run that is going on as the employee, its session held as the gateway holds it and marked running. */
  async function runningOnEmployee(employee: string | null): Promise<string> {
    const { getHold, recordHold } = await import("../../sessions/held/held-sessions.js");
    const { updateSession } = await import("../../sessions/registry.js");
    await h.runs.fire(member, "manual");
    const { input, session } = h.spawned.at(-1)!;
    expect(input.employee ?? null).toBe(employee);
    // The stand-in spawn makes a session as the registry does, which holds a member's employee as a chat; the gateway's own spawn passes the run's hold.
    if (getHold(session.id)) h.db.prepare("UPDATE held_sessions SET toolset = 'calendar-run' WHERE session_id = ?").run(session.id);
    else recordHold(h.db, session.id, input.held!);
    updateSession(session.id, { status: "running" } as never);
    return session.id;
  }
  const statusOf = (id: string) => h.db.prepare("SELECT status FROM sessions WHERE id = ?").pluck().get(id) as string;

  it("ends a run that runs as their employee when their employees are turned off, and leaves one that runs with none", async () => {
    await allow();
    const pat = await ownEmployee();
    await nameInFile(pat);
    const asEmployee = await runningOnEmployee(pat);
    const { endMemberChatsOf } = await import("../../gateway/member-chat-ends.js");
    expect(endMemberChatsOf(h.context as never, member, "turned-off")).toBe(1);
    expect(statusOf(asEmployee)).not.toBe("running");
    // With none: the same call for a run that has no employee ends nothing of it.
    emptyRuns(h);
    await nameInFile(null);
    await giveTodo("Another one");
    const plain = await runningOnEmployee(null);
    expect(endMemberChatsOf(h.context as never, member, "turned-off")).toBe(0);
    expect(statusOf(plain)).toBe("running");
  });
});
