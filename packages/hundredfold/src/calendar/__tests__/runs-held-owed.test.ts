import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { BEING_CHECKED, NOT_AVAILABLE } from "../../sessions/held/version-gate.js";

// The quiet moment before a run, and the wait after an unfinished check, are real timers here: short ones.
vi.mock("../../sessions/held/version-gate.js", async (original) => ({ ...await original<object>(), retryDelayMs: () => 400 }));
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
/** What the check of the engine's version says now: it is being checked, not available on this version, or passed. */
const gate = vi.hoisted(() => ({ verdict: { ok: false, waits: true, message: "This assistant is being checked and cannot answer yet. Try again in a few minutes." } as { ok: true } | { ok: false; waits: boolean; message: string } }));
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({ ...await original<object>(), heldRunVerdict: () => gate.verdict, heldEngineMayRun: () => gate.verdict.ok }));

/**
 * A scheduler run on a member's calendar that is held back by the check of its engine's version is owed: it stays asked for, across a
 * restart, starts once the check passes, is asked again after an unfinished one once its wait is over, and is given up on a failed version,
 * each said in words on the run's row, once.
 */

let h: RunsHarness;
let member: string;

beforeAll(async () => {
  h = await startRuns({ quietMs: 50 });
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  member = `user:${createUser(h.db, { email: "owed-run@example.test", displayName: "Mel", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id}`;
  upsertGrant(h.db, { userId: member.slice("user:".length), department: "platform", role: "collaborator", grantedBy: "@operator" });
}, 60_000);
afterAll(() => stopRuns(h));

beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  gate.verdict = { ok: false, waits: true, message: BEING_CHECKED };
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  h.db.prepare("DELETE FROM member_employee_allowance").run();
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
const owed = () => (h.db.prepare("SELECT run_requested_at FROM calendar_owners WHERE owner = ?").pluck().get(member) as string | null) !== null;
const WAITING = "the engine it runs on is being checked, and the run starts by itself when that is done";

describe("a run held back by the check of its engine's version", () => {
  it("is owed, and says in words that it waits, once however often it is asked", async () => {
    const first = await h.runs.fire(member, "manual");
    expect(first).toEqual({ skipped: "engine_unavailable", why: WAITING });
    expect(owed()).toBe(true);
    expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "engine_unavailable", why: WAITING });
    expect(rows()).toEqual([{ status: "skipped", reason: "engine_unavailable", summary: WAITING }]);
    expect(h.spawned).toHaveLength(0);
  });

  it("starts by itself when the check passes, asked again then about what the member's allowance and settings say", async () => {
    await h.runs.fire(member, "manual");
    gate.verdict = { ok: true };
    const { announceGateSettled } = await import("../../sessions/held/version-gate.js");
    announceGateSettled("claude", "2.1.348", "passed");
    await pause(300);
    expect(h.spawned).toHaveLength(1);
    expect(owed()).toBe(false);
  });

  it("is not started when the member's runs were turned off while it waited", async () => {
    await h.runs.fire(member, "manual");
    const { updateOwnerSettings } = await import("../store.js");
    updateOwnerSettings(h.db, member, { enabled: false }, h.context.getConfig());
    gate.verdict = { ok: true };
    const { announceGateSettled } = await import("../../sessions/held/version-gate.js");
    announceGateSettled("claude", "2.1.348", "passed");
    await pause(300);
    expect(h.spawned).toHaveLength(0);
  });

  it("is asked again once the wait after an unfinished check is over, and not before", async () => {
    await h.runs.fire(member, "manual");
    const { announceGateSettled } = await import("../../sessions/held/version-gate.js");
    announceGateSettled("claude", "2.1.348", "unfinished", 1);
    await pause(200);
    expect(h.spawned).toHaveLength(0);
    gate.verdict = { ok: true };
    await pause(600);
    expect(h.spawned).toHaveLength(1);
  });

  it("is given up on when the version fails, and the row says that it is not available on this version", async () => {
    await h.runs.fire(member, "manual");
    gate.verdict = { ok: false, waits: false, message: NOT_AVAILABLE };
    const { announceGateSettled } = await import("../../sessions/held/version-gate.js");
    announceGateSettled("claude", "2.1.348", "failed");
    expect(owed()).toBe(false);
    expect(rows().at(-1)).toEqual({ status: "skipped", reason: "engine_unavailable", summary: "the engine it runs on is not available on this version of it" });
    await pause(600);
    expect(h.spawned).toHaveLength(0);
  });

  it("is still owed after a restart of the gateway, and is taken up again", async () => {
    await h.runs.fire(member, "manual");
    h.runs.stop();
    expect(owed()).toBe(true);
    gate.verdict = { ok: true };
    h.runs.start();
    await pause(300);
    expect(h.spawned).toHaveLength(1);
  });
});
