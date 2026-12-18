import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "../../accounts/users.js";
import { initDb } from "../../shared/db.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { HundredfoldConfig } from "../../shared/types.js";
import { writeGate } from "../../sessions/held/version-gate.js";

const version = vi.hoisted(() => ({ value: "2.1.348" as string | undefined }));
const list = vi.hoisted(() => ({ complete: true }));
vi.mock("../../engines/engine-version.js", () => ({ readEngineVersion: () => version.value }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), get ATTEMPTS_COMPLETE() { return list.complete; } }));

const { heldEngineMayRun, heldEngineRefusal, heldRunVerdict, heldRunWaitMs, setHoldCheckStarter } = await import("../../sessions/held/turn-gate.js");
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

  it("is refused outright, and no check is started, on an engine that can never hold a chat: opencode out of server mode or too old, and any other engine", () => {
    const started = vi.fn();
    setHoldCheckStarter(started);
    const noMode = { engines: { claude: {}, opencode: {} } } as unknown as HundredfoldConfig;
    expect(heldRunVerdict("opencode", noMode)).toEqual({ ok: false, waits: false, message: "this assistant needs opencode in server mode" });
    expect(heldRunVerdict("codex", config)).toMatchObject({ ok: false, waits: false });
    version.value = "1.19.0";
    expect(heldRunVerdict("opencode", config)).toMatchObject({ ok: false, waits: false, message: expect.stringMatching(/not available on opencode 1\.19\.0/) });
    version.value = "2.1.348";
    expect(started).not.toHaveBeenCalled();
  });

  it("waits ten minutes, with no check, when the engine's version cannot be read, and gives the words a Start gets", () => {
    const started = vi.fn();
    setHoldCheckStarter(started);
    version.value = undefined;
    expect(heldRunVerdict("claude", config)).toEqual({ ok: false, waits: true, message: "the engine's version could not be read" });
    expect(heldRunWaitMs("claude", config)).toBe(10 * 60_000);
    expect(started).not.toHaveBeenCalled();
    expect(heldEngineRefusal("claude", undefined, config)).toBe("the engine's version could not be read");
    version.value = "2.1.348";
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
