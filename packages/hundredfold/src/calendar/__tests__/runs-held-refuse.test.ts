import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, dropPlanner, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/** What is done to the person's account as the run is being made: the engine's check says it may run, and then this happens. */
const meanwhile = vi.hoisted(() => ({ act: undefined as (() => void) | undefined }));
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({
  ...await original<object>(),
  heldEngineMayRun: () => { meanwhile.act?.(); return true; },
  heldRunVerdict: () => { meanwhile.act?.(); return { ok: true }; },
}));

/** A run on a member's calendar is always held: a run is never made as an ordinary one because the person's standing was lost or unreadable. */

let h: RunsHarness;
let member: string;

beforeAll(async () => {
  h = await startRuns();
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  member = `user:${createUser(h.db, { email: "refuse-run@example.test", displayName: "refuse", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id}`;
  upsertGrant(h.db, { userId: member.slice("user:".length), department: "platform", role: "collaborator", grantedBy: "@operator" });
}, 60_000);
afterAll(() => stopRuns(h));

beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  meanwhile.act = undefined;
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  h.spawned.length = 0;
  h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(member.slice("user:".length));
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

const rows = () => h.db.prepare("SELECT status, summary FROM calendar_runs ORDER BY rowid").all() as Array<{ status: string; summary: string | null }>;

describe("a scheduler run on a member's calendar", () => {
  it("is made held, with its own tools", async () => {
    const result = await h.runs.fire(member, "manual");
    expect(JSON.stringify(result) + JSON.stringify(rows())).toContain("runId");
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]!.input.held).toMatchObject({ person: member, toolset: "calendar-run" });
  });

  it("is held for a member and not for an owner with the planner: the planner's run is an ordinary confined run, and the member's has no employee", async () => {
    // The operator's calendar names its planner, as turning it on makes one.
    await planned("The operator's work", { estimateMin: 60 });
    await settle();
    fs.copyFileSync(new URL("../../../template/calendar.md", import.meta.url), path.join(home, "calendar", "operator.md"));
    try {
      expect((await expectStatus(call("POST", "/api/calendar/planner", {}), 201)).employee).toBe("planner");
      await h.runs.fire(OPERATOR_ASSIGNEE, "manual");
      await h.runs.fire(member, "manual");
      const [owners, members] = [h.spawned.filter(({ input }) => input.requester?.person === OPERATOR_ASSIGNEE), h.spawned.filter(({ input }) => input.requester?.person === member)];
      expect([owners.length, members.length]).toEqual([1, 1]);
      const planner = owners[0]!.input;
      expect(planner).toMatchObject({ employee: "planner", starter: { kind: "run" }, provenance: { source: "calendar" } });
      expect(planner.held).toBeUndefined();
      const theirs = members[0]!.input;
      expect(theirs.employee).toBeNull();
      expect(theirs.held).toMatchObject({ person: member, toolset: "calendar-run" });
    } finally {
      dropPlanner(h.db);
    }
  });

  it("makes no session when the person's account is disabled between the check of the engine and the making of the session", async () => {
    meanwhile.act = () => { h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(member.slice("user:".length)); };
    await h.runs.fire(member, "manual");
    expect(h.spawned).toHaveLength(0);
    expect(rows().map((row) => row.status)).not.toContain("running");
    expect(rows().at(-1)?.status).toBe("refused");
  });

  it("makes no session when the person's standing cannot be read", async () => {
    meanwhile.act = () => { h.db.exec("ALTER TABLE users RENAME TO users_away"); };
    try {
      await h.runs.fire(member, "manual");
    } finally {
      h.db.exec("ALTER TABLE users_away RENAME TO users");
    }
    expect(h.spawned).toHaveLength(0);
  });
});

describe("a scheduler run on the operator's calendar", () => {
  it("is made as before: not held", async () => {
    const { updateOwnerSettings } = await import("../store.js");
    updateOwnerSettings(h.db, OPERATOR_ASSIGNEE, { enabled: true }, h.context.getConfig());
    await settle();
    const id = await planned("Operator work", { estimateMin: 60 }, { department: "platform" });
    await settle();
    await h.runs.fire(OPERATOR_ASSIGNEE, "manual");
    expect(h.spawned, `${id} ${JSON.stringify(rows())}`).toHaveLength(1);
    expect(h.spawned[0]!.input.held).toBeUndefined();
  });
});
