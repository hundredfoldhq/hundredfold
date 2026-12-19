import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRuns, resetSettings, settings, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { BEING_CHECKED, NOT_AVAILABLE } from "../../sessions/held/version-gate.js";

// The quiet moment before a run, and the wait after an unfinished check, are real timers here: short ones.
vi.mock("../../sessions/held/version-gate.js", async (original) => ({ ...await original<object>(), retryDelayMs: () => 400 }));
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
/** What the check of the engine's version says now: it is being checked, not available on this version, or passed. */
const gate = vi.hoisted(() => ({ until: 0, wait: undefined as number | undefined, verdict: { ok: false, waits: true, message: "This assistant is being checked and cannot answer yet. Try again in a few minutes." } as { ok: true } | { ok: false; waits: boolean; message: string } }));
// (The clock's Date is faked in this harness; the wait is measured on the real one.) While `gate.until` is in the future no check is running and the version may not be tried yet: what is left of the wait is asked for.
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({
  ...await original<object>(),
  heldRunVerdict: () => (gate.until > performance.now()
    ? { ok: false, waits: true, message: "waiting", waitMs: gate.until - performance.now() }
    : { ...gate.verdict, ...(gate.wait !== undefined && !gate.verdict.ok ? { waitMs: gate.wait } : {}) }),
  heldEngineMayRun: () => gate.until <= performance.now() && gate.verdict.ok,
}));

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
  resetSettings();
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  gate.until = 0;
  gate.wait = undefined;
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

/** The member's calendar file names another engine now: that alone asks for no run. */
async function movedToOpencode(): Promise<void> {
  const { configPathOf } = await import("../config-path.js");
  settings.calendar = { ...settings.calendar, runs: { ...settings.calendar.runs, allowed: { engines: ["claude", "opencode"], models: ["sonnet"] } } };
  fs.writeFileSync(path.join(home, configPathOf(member)), "---\nengine: opencode\n---\nKeep the mornings free\n");
}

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

  it("starts when the check that held it back passes though its calendar was put on another engine while it waited", async () => {
    await h.runs.fire(member, "manual");
    await movedToOpencode();
    gate.verdict = { ok: true };
    const { announceGateSettled } = await import("../../sessions/held/version-gate.js");
    announceGateSettled("claude", "2.1.348", "passed");
    await pause(300);
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]).toMatchObject({ input: { engine: "opencode" } });
  });

  it("is asked again at once, and not after the wait, when the check that ended unfinished is of an engine it no longer runs on", async () => {
    await h.runs.fire(member, "manual");
    await movedToOpencode();
    gate.verdict = { ok: true };
    const { announceGateSettled } = await import("../../sessions/held/version-gate.js");
    announceGateSettled("claude", "2.1.348", "unfinished", 1);
    await pause(250);
    expect(h.spawned).toHaveLength(1);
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

  describe("when the version of the engine cannot be read", () => {
    const UNREADABLE = "the version of the engine it runs on could not be read, and the run is tried again by itself";
    const unreadable = async (): Promise<void> => {
      await pause(120);
      emptyRuns(h);
      gate.verdict = { ok: false, waits: true, message: "the engine's version could not be read" };
      gate.wait = 300;
    };

    it("is owed, says so once in its own words, starts no check, and is asked again when the wait is over", async () => {
      await unreadable();
      expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "engine_unavailable", why: UNREADABLE });
      expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "engine_unavailable", why: UNREADABLE });
      expect(rows()).toEqual([{ status: "skipped", reason: "engine_unavailable", summary: UNREADABLE }]);
      expect(owed()).toBe(true);
      await pause(150);
      expect(h.spawned).toHaveLength(0);
      gate.verdict = { ok: true };
      await pause(500);
      expect(h.spawned).toHaveLength(1);
    });

    it("is still owed after a calendar edit and after a restart", async () => {
      await unreadable();
      await h.runs.fire(member, "manual");
      h.runs.request(member, "edit");
      h.runs.stop();
      h.runs.start();
      expect(owed()).toBe(true);
      gate.verdict = { ok: true };
      await pause(700);
      expect(h.spawned).toHaveLength(1);
    });
  });

  describe("after an unfinished check, when something asks again during the wait", () => {
    /** The version may not be tried for 400 ms: no check is running, and when the wait is over it passes. */
    const waitingOut = async (): Promise<void> => {
      await h.runs.fire(member, "manual");
      gate.until = performance.now() + 400;
      gate.verdict = { ok: true };
    };

    it("is armed again for what is left of the wait after a calendar edit, and starts once the wait is over", async () => {
      await waitingOut();
      h.runs.request(member, "edit");
      await pause(200);
      expect(h.spawned).toHaveLength(0);
      await pause(500);
      expect(h.spawned).toHaveLength(1);
    });

    it("is armed again after a restart of the gateway during the wait", async () => {
      await waitingOut();
      h.runs.stop();
      h.runs.start();
      await pause(200);
      expect(h.spawned).toHaveLength(0);
      await pause(500);
      expect(h.spawned).toHaveLength(1);
    });

    it("is not pushed back by edits made during the wait", async () => {
      await waitingOut();
      const started = performance.now();
      for (let i = 0; i < 4; i += 1) { h.runs.request(member, "edit"); await pause(60); }
      await pause(400);
      expect(h.spawned).toHaveLength(1);
      expect(performance.now() - started).toBeLessThan(1_200);
    });
  });

  it("is given up on when the installed version fails, and the row says so", async () => {
    await h.runs.fire(member, "manual");
    gate.verdict = { ok: false, waits: false, message: NOT_AVAILABLE };
    const { announceGateSettled } = await import("../../sessions/held/version-gate.js");
    announceGateSettled("claude", "2.1.348", "failed");
    await pause(300);
    expect(owed()).toBe(false);
    expect(rows().at(-1)).toEqual({ status: "skipped", reason: "engine_unavailable", summary: "this version of the engine it runs on is not available" });
    await pause(600);
    expect(h.spawned).toHaveLength(0);
  });

  it("is not given up on when the check that failed was of another version than the installed one, which has passed", async () => {
    await h.runs.fire(member, "manual");
    gate.verdict = { ok: true };
    const { announceGateSettled } = await import("../../sessions/held/version-gate.js");
    announceGateSettled("claude", "2.1.348", "failed");
    await pause(300);
    expect(h.spawned).toHaveLength(1);
    expect(rows().map((row) => row.summary)).not.toContain("this version of the engine it runs on is not available");
  });

  it("is not owed, and no check is waited for, on an engine that can never hold a chat: the row says why, in a Start's words", async () => {
    gate.verdict = { ok: false, waits: false, message: "this assistant needs opencode in server mode" };
    expect(await h.runs.fire(member, "manual")).toEqual({ skipped: "engine_unavailable", why: "this assistant needs opencode in server mode" });
    expect(owed()).toBe(false);
    expect(rows().at(-1)).toEqual({ status: "skipped", reason: "engine_unavailable", summary: "this assistant needs opencode in server mode" });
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
