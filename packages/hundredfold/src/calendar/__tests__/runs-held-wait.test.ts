import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "../../accounts/users.js";
import { initDb } from "../../shared/db.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { HundredfoldConfig } from "../../shared/types.js";
import { writeGate } from "../../sessions/held/version-gate.js";

const version = vi.hoisted(() => ({ value: "2.1.348" }));
const list = vi.hoisted(() => ({ complete: true }));
vi.mock("../../engines/engine-version.js", () => ({ readEngineVersion: () => version.value }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), get ATTEMPTS_COMPLETE() { return list.complete; } }));

const { heldEngineMayRun, setHoldCheckStarter } = await import("../../sessions/held/turn-gate.js");
const { standingOf } = await import("../../sessions/held/standing.js");
const config = { engines: { claude: {}, opencode: { mode: "server" } } } as unknown as HundredfoldConfig;

describe("a scheduler run on a member's calendar", () => {
  beforeEach(() => { initDb().exec("DELETE FROM held_engine_checks"); setHoldCheckStarter(undefined); list.complete = true; });

  it("waits while the engine's version is being tried, which starts the check, and runs once it has passed", () => {
    const started = vi.fn();
    setHoldCheckStarter(started);
    expect(heldEngineMayRun("claude", config)).toBe(false);
    expect(started).toHaveBeenCalledWith("claude", "2.1.348");
    writeGate("claude", "2.1.348", "passed");
    expect(heldEngineMayRun("claude", config)).toBe(true);
  });

  it("does not run on a version that failed, or on an engine that cannot be held", () => {
    writeGate("claude", "2.1.348", "failed");
    expect(heldEngineMayRun("claude", config)).toBe(false);
    expect(heldEngineMayRun("codex", config)).toBe(false);
  });

  it("does not wait for a version to pass while the list of attempts is not finished, and still does not run on one that failed", () => {
    list.complete = false;
    const started = vi.fn();
    setHoldCheckStarter(started);
    expect(heldEngineMayRun("claude", config)).toBe(true);
    expect(started).not.toHaveBeenCalled();
    writeGate("claude", "2.1.348", "failed", "the hold failed");
    expect(heldEngineMayRun("claude", config)).toBe(false);
    expect(heldEngineMayRun("codex", config)).toBe(false);
  });

  it("is told apart from the operator's, which never waits for it", () => {
    const member = memberIdentity(createUser(initDb(), { email: "runs-wait@example.test", displayName: "m", passwordHash: null, createdBy: "test" }).id);
    expect(standingOf(initDb(), member)).toBe("member");
    expect(standingOf(initDb(), OPERATOR_ASSIGNEE)).toBe("owner");
  });
});
