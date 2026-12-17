import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({ ...await original<object>(), heldEngineMayRun: () => true }));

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
  allowMember(h.db, member, { limitUsd, engines: ["claude"], models: ["claude-sonnet-4-5"], account: null }, OPERATOR_ASSIGNEE);
  if (off) turnOffMember(h.db, member, OPERATOR_ASSIGNEE);
}

/** What one of their employees' chats cost this month, as the turn ledger holds it. */
function chatCost(cost: number | null): void {
  const id = `allowance-run-chat-${n += 1}`;
  h.db.prepare("INSERT INTO sessions (id, engine, source, source_ref, session_key, created_at, last_activity, status) VALUES (?, 'claude', 'web', ?, ?, ?, ?, 'idle')")
    .run(id, `web:${id}`, `web:${id}`, new Date().toISOString(), new Date().toISOString());
  h.db.prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'e', 'd', ?, ?)").run(id, member, new Date().toISOString());
  h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost) VALUES (?, ?, 'claude', 'sonnet', 'web', ?, 1, ?)").run(id, id, Date.now(), cost);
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
    expect(result).toEqual({ skipped: "monthly_cost_cap" });
    expect(h.spawned).toHaveLength(0);
    expect(rows()).toEqual([{ status: "skipped", reason: "monthly_cost_cap", summary: expect.stringMatching(/allowance.*until \w{3} 1 \w{3}\./) }]);
  });

  it("does not start at a limit of 0, and does not start once their employees are turned off at 0", async () => {
    await allow(0);
    expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "monthly_cost_cap" });
    await allow(0, true);
    expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "monthly_cost_cap" });
    expect(h.spawned).toHaveLength(0);
  });

  it("starts when their employees are turned off, without an employee and within the limit they had, and stops at it", async () => {
    await allow(5, true);
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]!.input.employee).toBeNull();
    emptyRuns(h);
    chatCost(5);
    expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "monthly_cost_cap" });
  });

  it("does not start after a turn of theirs whose cost is not known, and says why", async () => {
    await allow(100);
    chatCost(null);
    const result = await h.runs.fire(member, "manual");
    expect(result).toEqual({ skipped: "unpriced_model" });
    expect(rows()[0]).toMatchObject({ reason: "unpriced_model", summary: expect.stringMatching(/not known.*until \w{3} 1 \w{3}\./) });
  });

  it("tells the owners once in the month, however many runs it stops", async () => {
    await allow(1);
    chatCost(1);
    for (let i = 0; i < 3; i += 1) await h.runs.fire(member, "manual");
    expect(h.told.filter((message) => /reached the limit of \$1/.test(message))).toHaveLength(1);
    expect(h.told[0]).toMatch(/until \w{3} 1 \w{3}/);
  });

  it("leaves the operator's own calendar to the operator's limits: a member's limit is theirs alone", async () => {
    await allow(0);
    expect(await h.runs.fire(OPERATOR_ASSIGNEE, "manual")).not.toEqual({ skipped: "monthly_cost_cap" });
  });
});
