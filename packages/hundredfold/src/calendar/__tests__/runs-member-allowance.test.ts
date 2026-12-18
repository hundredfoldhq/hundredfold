import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, settings, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({ ...await original<object>(), heldEngineMayRun: () => true, heldRunVerdict: () => ({ ok: true }) }));

/**
 * T116, a scheduler run on a member's calendar (call C96): a member who was never allowed has the scheduler as it is. One who was
 * allowed has it within their limit, with their chats and Todo work counted in; one turned off has it without an employee, within
 * the limit they had, and at 0 not at all. Each run that does not start says so, with the day it starts again.
 */

let h: RunsHarness;
let member: string;
let n = 0;

beforeAll(async () => {
  h = await startRuns();
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  member = `user:${createUser(h.db, { email: "allowance-run@example.test", displayName: "Mel", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id}`;
  upsertGrant(h.db, { userId: member.slice("user:".length), department: "platform", role: "collaborator", grantedBy: "@operator" });
}, 60_000);
afterAll(() => stopRuns(h));

beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  h.db.prepare("DELETE FROM member_employee_allowance").run();
  h.db.prepare("DELETE FROM member_allowance_notices").run();
  h.db.prepare("DELETE FROM turn_usage").run();
  h.db.prepare("DELETE FROM personal_employee_sessions").run();
  const { updateOwnerSettings } = await import("../store.js");
  const { configPathOf } = await import("../config-path.js");
  updateOwnerSettings(h.db, member, { enabled: true }, h.context.getConfig());
  fs.mkdirSync(path.join(home, "calendar"), { recursive: true });
  fs.writeFileSync(path.join(home, configPathOf(member)), "Keep the mornings free\n");
  const id = await planned("Held work", { estimateMin: 60 }, { department: "platform" });
  const { version } = (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
  await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: member, expectedVersion: version }), 200);
  await settle();
});

const rows = () => h.db.prepare("SELECT status, skip_reason AS reason, summary FROM calendar_runs WHERE owner = ? ORDER BY rowid").all(member) as Array<{ status: string; reason: string | null; summary: string | null }>;

async function allow(limitUsd: number, off = false): Promise<void> {
  const { allowMember, turnOffMember } = await import("../../sessions/held/member-allowance.js");
  allowMember(h.db, member, { limitUsd, engines: ["claude"], models: ["claude-sonnet-4-5"], account: null }, OPERATOR_ASSIGNEE, new Date(Date.now() - 60_000).toISOString());
  if (off) turnOffMember(h.db, member, OPERATOR_ASSIGNEE);
}

/** What one of their employees' chats cost this month, as the turn ledger holds it. */
function chatCost(cost: number | null): void {
  const id = `allowance-run-chat-${n += 1}`;
  h.db.prepare("INSERT INTO sessions (id, engine, source, source_ref, session_key, created_at, last_activity, status) VALUES (?, 'claude', 'web', ?, ?, ?, ?, 'idle')")
    .run(id, `web:${id}`, `web:${id}`, new Date().toISOString(), new Date().toISOString());
  h.db.prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'e', 'd', ?, ?)").run(id, member, new Date().toISOString());
  h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'claude', 'sonnet', 'web', ?, 1, ?, 10, 1)").run(id, id, Date.now(), cost);
}

describe("a scheduler run on a board member's calendar", () => {
  it("starts as it does today for a member whose employees were never allowed", async () => {
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]!.input.employee).toBeNull();
    expect(rows().map((row) => row.status)).toEqual(["running"]);
  });

  it("starts within the limit of one who was allowed", async () => {
    await allow(10);
    chatCost(9);
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
  });

  it("does not start at the limit, which their chats count towards, and says so with the day it starts again", async () => {
    await allow(10);
    chatCost(10);
    const result = await h.runs.fire(member, "manual");
    expect(result).toMatchObject({ skipped: "monthly_cost_cap" });
    expect(h.spawned).toHaveLength(0);
    // Filed under the nearest skip reason, but it says what it is: this member's limit, not the scheduler's.
    const words = /^This member's limit of \$10 a month has been reached, so no scheduler run starts until \w{3} 1 \w{3}\. An owner can raise it\.$/;
    expect(rows()).toEqual([{ status: "skipped", reason: "monthly_cost_cap", summary: expect.stringMatching(words) }]);
    expect(result).toEqual({ skipped: "monthly_cost_cap", why: expect.stringMatching(words) });
  });

  it("does not start at a limit of 0, and does not start once their employees are turned off at 0", async () => {
    await allow(0);
    expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "monthly_cost_cap", why: "This member's limit is $0, so none of their employees' work or scheduler runs start. An owner can raise it." });
    await allow(0, true);
    expect(await h.runs.fire(member, "manual")).toEqual({
      skipped: "monthly_cost_cap", why: "This member's limit is $0, so none of their employees' work or scheduler runs start. An owner can raise it. Their employees are not on.",
    });
    expect(h.spawned).toHaveLength(0);
  });

  it("starts when their employees are turned off, without an employee and within the limit they had, and stops at it", async () => {
    await allow(5, true);
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]!.input.employee).toBeNull();
    emptyRuns(h);
    chatCost(5);
    expect(await h.runs.fire(member, "manual")).toMatchObject({ skipped: "monthly_cost_cap", why: expect.stringMatching(/limit of \$5 a month has been reached.* Their employees are not on\.$/) });
  });

  it("does not start after a turn of theirs whose cost is not known, and says why", async () => {
    await allow(100);
    chatCost(null);
    const result = await h.runs.fire(member, "manual");
    const words = /^A turn of this member's employees has no known cost this month, so no scheduler run starts until an owner saves their allowance, or until \w{3} 1 \w{3}\.$/;
    expect(result).toEqual({ skipped: "unpriced_model", why: expect.stringMatching(words) });
    expect(rows()[0]).toMatchObject({ reason: "unpriced_model", summary: expect.stringMatching(words) });
    // It is not an unpriced model, and says nothing of one.
    expect(rows()[0]!.summary).not.toMatch(/price|model/i);
  });

  it("starts again once an owner saves the allowance, as it is or with a higher limit, and holds again after the next unknown cost", async () => {
    const { allowMember } = await import("../../sessions/held/member-allowance.js");
    const save = (limitUsd: number) => allowMember(h.db, member, { limitUsd, engines: ["claude"], models: ["claude-sonnet-4-5"], account: null }, OPERATOR_ASSIGNEE);
    await allow(100);
    chatCost(null);
    expect(await h.runs.fire(member, "manual")).toMatchObject({ skipped: "unpriced_model" });
    save(100);
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
    emptyRuns(h);
    vi.setSystemTime(new Date(Date.now() + 60_000));
    chatCost(null);
    expect(await h.runs.fire(member, "manual")).toMatchObject({ skipped: "unpriced_model" });
    save(200);
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
  });

  it("is not counted as one of the scheduler's own caps: the daily notice is still owed for a real one", async () => {
    const { skippedSince } = await import("../runs/store.js");
    await allow(0);
    await h.runs.fire(member, "manual");
    expect(skippedSince(h.db, member, "monthly_cost_cap", "2000-01-01T00:00:00.000Z")).toBe(false);
  });

  it("tells the owners once in the month, however many runs it stops", async () => {
    await allow(1);
    chatCost(1);
    for (let i = 0; i < 3; i += 1) await h.runs.fire(member, "manual");
    expect(h.told.filter((message) => /reached the limit of \$1/.test(message))).toHaveLength(1);
    expect(h.told[0]).toMatch(/until \w{3} 1 \w{3}/);
  });

  it("lets another cap win: a member at their limit who is also over the runs a day is skipped for the day's, which says so", async () => {
    await allow(0);
    const before = settings.calendar;
    settings.calendar = { ...settings.calendar, maxRunsPerUserPerDay: 0 };
    try {
      expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "daily_cap" });
    } finally {
      settings.calendar = before;
    }
  });

  it("leaves a calendar that is not a member's to the scheduler's own limits, whatever allowance a row of theirs holds: a member made an owner keeps the row", async () => {
    // An allowance row under the operator's slot stands for the row a member keeps when an owner makes them an owner.
    const { allowMember } = await import("../../sessions/held/member-allowance.js");
    allowMember(h.db, OPERATOR_ASSIGNEE, { limitUsd: 0, engines: ["claude"], models: ["claude-sonnet-4-5"], account: null }, OPERATOR_ASSIGNEE);
    const { updateOwnerSettings } = await import("../store.js");
    updateOwnerSettings(h.db, OPERATOR_ASSIGNEE, { enabled: true }, h.context.getConfig());
    const id = await planned("Operator work", { estimateMin: 60 }, { department: "platform" });
    const { version } = (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
    await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: OPERATOR_ASSIGNEE, expectedVersion: version }), 200);
    await settle();
    const fired = await h.runs.fire(OPERATOR_ASSIGNEE, "manual");
    expect(fired).not.toMatchObject({ skipped: "monthly_cost_cap" });
    expect(fired).not.toMatchObject({ skipped: "unchanged" });
  });

  it("leaves the operator's own calendar to the operator's limits: a member's limit is theirs alone", async () => {
    await allow(0);
    expect(await h.runs.fire(OPERATOR_ASSIGNEE, "manual")).not.toEqual({ skipped: "monthly_cost_cap" });
  });
});

describe("a scheduler run for an owner who was made a member, whose file still names the planner", () => {
  let file: string;
  let text: string;

  /** As it was when they were an owner: their own employee, in their own personal department, named in their calendar file. */
  beforeEach(async () => {
    const { ownerPersonalBoard } = await import("../../gateway/private-boards.js");
    const { fingerprintOf, recordPersonalEmployee } = await import("../privacy/personal-employees.js");
    const { refreshOrg } = await import("../../gateway/org-registry.js");
    const { configPathOf } = await import("../config-path.js");
    const department = ownerPersonalBoard({ getConfig: h.context.getConfig, emit: () => undefined } as never, member);
    fs.mkdirSync(path.join(home, "org", department), { recursive: true });
    fs.writeFileSync(path.join(home, "org", department, "planner.yaml"), `name: planner\ndisplayName: Planner\ndepartment: ${department}\nrank: employee\nengine: claude\nmodel: sonnet\npersona: the planner\n`);
    recordPersonalEmployee(h.db, { employee: "planner", department, person: member, fingerprint: fingerprintOf({ persona: "the planner", engine: "claude", model: "sonnet" }) });
    refreshOrg(h.context.getConfig());
    file = path.join(home, configPathOf(member));
    text = fs.readFileSync(new URL("../../../template/calendar.md", import.meta.url), "utf-8").replace("employee: null", "employee: planner");
    fs.writeFileSync(file, text);
    h.db.prepare("DELETE FROM calendar_runs").run();
  });

  it("goes without the employee when they were never allowed: it is no config problem, and the file is left alone", async () => {
    const { checkConfig } = await import("../runs/gates.js");
    const check = checkConfig(h.context.getConfig(), member);
    expect(check.problems).toEqual([]);
    expect(check.warnings).toEqual([expect.stringMatching(/employee planner is not used.*without one/)]);
    expect(check.settings.employee).toBeNull();
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]!.input.employee).toBeNull();
    expect(rows().map((row) => row.reason)).not.toContain("config_problem");
    expect(fs.readFileSync(file, "utf-8")).toBe(text);
  });

  it("goes without it once their employees are turned off, within their limit, and not at all at 0", async () => {
    await allow(5, true);
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]!.input.employee).toBeNull();
    emptyRuns(h);
    await allow(0, true);
    expect(await h.runs.fire(member, "manual")).toMatchObject({ skipped: "monthly_cost_cap", why: expect.stringMatching(/limit is \$0.*Their employees are not on\./) });
    expect(h.spawned).toHaveLength(0);
    expect(fs.readFileSync(file, "utf-8")).toBe(text);
  });

  it("is held to the runs a day like every member's: at a limit of 0 a day it does not start", async () => {
    settings.calendar = { ...settings.calendar, maxRunsPerUserPerDay: 0 };
    expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "daily_cap" });
    expect(h.spawned).toHaveLength(0);
  });

  it("is still a config problem for an owner whose own employee is not theirs: only a member's scheduler goes without", async () => {
    const { checkConfigText } = await import("../runs/gates.js");
    expect(checkConfigText(h.context.getConfig(), text, OPERATOR_ASSIGNEE).problems).toEqual([expect.stringMatching(/employee planner is not one of this calendar's person's own/)]);
  });
});
