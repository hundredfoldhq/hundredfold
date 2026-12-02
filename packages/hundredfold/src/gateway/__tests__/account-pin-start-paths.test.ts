import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { claudeProfileFromDir } from "../../shared/claude-profile.js";
import type { HundredfoldConfig, Session } from "../../shared/types.js";
import { baseConfig, call, delegate, home, loadApi, registry, resetFallbackFixture, setConfig, spawn, unloadApi } from "./session-fallback-api-harness.js";

/**
 * Every way a session starts picks its account (docs/design/fallback-account-groups.md, "Every way a session starts"):
 * two accounts with 60 and 40 headroom share ten starts six to four on each path, a session that names a profile
 * is not balanced, and a start that is refused, only validated, or all-exhausted leaves the rotation where it was.
 */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));

const DIR_A = "/srv/operator/.claude-a";
const KEY_A = `claude:${claudeProfileFromDir(DIR_A).key}`;
const LIMITS_DIR = path.join(home, "tmp", "engine-limits");
const HEALTH_PATH = path.join(home, "tmp", "engine-health.json");
const GROUP = { group: [{ engine: "claude" }, { engine: "claude", profile: "A" }] };

let wakeEmployeeOnTodo: typeof import("../todo-employee-session.js").wakeEmployeeOnTodo;
let workItems: typeof import("../../work-items/store.js");
let resetAccountCredits: typeof import("../../shared/fallback-account-pick.js").resetAccountCredits;
let setTodoDispatchConfig: typeof import("../../work-items/dispatch-config.js").setTodoDispatchConfig;

beforeAll(async () => {
  await loadApi();
  ({ wakeEmployeeOnTodo } = await import("../todo-employee-session.js"));
  workItems = await import("../../work-items/store.js");
  ({ resetAccountCredits } = await import("../../shared/fallback-account-pick.js"));
  ({ setTodoDispatchConfig } = await import("../../work-items/dispatch-config.js"));
}, 60_000);
afterAll(unloadApi);

function groupConfig(): HundredfoldConfig {
  return {
    ...baseConfig,
    engines: { ...baseConfig.engines, claude: { bin: "claude", model: "opus", accounts: { A: { configDir: DIR_A } }, fallback: [GROUP, "codex"] } },
  } as unknown as HundredfoldConfig;
}

/** One fresh reading per account: `used` percent in its 5h window. */
function writeUsage(used: Record<string, number>): void {
  fs.rmSync(LIMITS_DIR, { recursive: true, force: true });
  fs.mkdirSync(LIMITS_DIR, { recursive: true });
  const later = Math.floor(Date.now() / 1000) + 3 * 3600;
  for (const [account, percent] of Object.entries(used)) {
    const file = account === "claude" ? "claude-usage-history.json" : `claude-usage-history.${encodeURIComponent(account)}.json`;
    fs.writeFileSync(path.join(LIMITS_DIR, file), JSON.stringify([{ at: Date.now(), windows: [{ name: "5h", usedPercent: percent, resetsAt: later }] }]));
  }
}

beforeEach(() => {
  resetFallbackFixture();
  resetAccountCredits();
  setConfig(groupConfig());
  writeUsage({ claude: 40, [KEY_A]: 60 });
});

/** The account a session runs on: its pinned profile's key, else its employee's own login. */
const accountOf = (session: Session): string => (session.claudeConfigDir ? KEY_A : "claude");
const markerOf = (session: Session) => (session.transportMeta as { ownLogin?: unknown } | null)?.ownLogin;
const pickOf = (session: Session) => (session.transportMeta as { accountPick?: { picked: string; reason: string; candidates: Array<{ account: string }> } } | null)?.accountPick;

/** Ten starts through one path, tallied by the account each session was pinned to. */
async function tally(start: (n: number) => Promise<Session>): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (let n = 0; n < 10; n++) {
    const session = await start(n);
    expect(pickOf(session)).toMatchObject({ reason: "weighted" });
    expect(pickOf(session)!.picked).toBe(accountOf(session));
    counts[accountOf(session)] = (counts[accountOf(session)] ?? 0) + 1;
  }
  return counts;
}

const SIX_FOUR = { claude: 6, [KEY_A]: 4 };

describe("ten starts at 60/40 headroom through each path", () => {
  it("a Todo wake of an employee", async () => {
    expect(await tally(async (n) => {
      const item = workItems.createWorkItem({ title: `Todo ${n}`, source: "human" });
      const woken = wakeEmployeeOnTodo(context(), {
        workItemId: item.id, employee: { name: "a-worker", engine: "claude", model: "opus", persona: "fixture" } as never,
        role: "execute", actor: "test", title: `Todo ${n}`, sourceAttempt: `wake-${n}`, deliveryKind: "todo_wake", message: "brief", displayMessage: "brief",
      });
      expect(woken.ok).toBe(true);
      return registry.getSession((woken as { session: Session }).session.id)!;
    })).toEqual(SIX_FOUR);
  });

  it("a new chat with no engine named", async () => {
    expect(await tally(async () => {
      const created = await spawn({ employee: "a-worker" });
      expect(created.status).toBe(201);
      return registry.getSession(created.body.id)!;
    })).toEqual(SIX_FOUR);
  });

  it("a new chat naming the claude engine, and one naming nothing but a model", async () => {
    expect(await tally(async (n) => {
      const created = await spawn(n % 2 === 0 ? { employee: "a-worker", engine: "claude" } : { employee: "a-worker", model: "opus" });
      expect(created.status).toBe(201);
      return registry.getSession(created.body.id)!;
    })).toEqual(SIX_FOUR);
  });

  it("a new chat of the instance default (no employee)", async () => {
    expect(await tally(async () => {
      const created = await spawn({});
      expect(created.status).toBe(201);
      return registry.getSession(created.body.id)!;
    })).toEqual(SIX_FOUR);
  });

  it("a delegation", async () => {
    expect(await tally(async (n) => {
      const delegated = await delegate({ task: `Delegated brief ${n} with acceptance.` });
      expect(delegated.status).toBe(201);
      return registry.getSession(delegated.body.sessionId)!;
    })).toEqual(SIX_FOUR);
  });

  it("a spawn by another session", async () => {
    const parent = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:parent", model: "opus" });
    const { toolHeaders } = await import("./session-fallback-api-harness.js");
    expect(await tally(async () => {
      const created = await spawn({ employee: "a-worker" }, toolHeaders(parent.id));
      expect(created.status).toBe(201);
      return registry.getSession(created.body.id)!;
    })).toEqual(SIX_FOUR);
  });
});

describe("the system employees' sessions", () => {
  it("a Todo Dispatcher session is pinned and charged like any other start", async () => {
    const counts: Record<string, number> = {};
    for (let n = 0; n < 10; n++) {
      const item = workItems.createWorkItem({ title: `Dispatch ${n}`, source: "human", assignee: "a-worker" });
      const started = await call("POST", `/api/work-items/${item.id}/dispatch`, {});
      expect(started.status).toBeLessThan(300);
      const session = registry.getSession(started.body.sessionId)!;
      expect(pickOf(session)).toMatchObject({ reason: "weighted" });
      counts[accountOf(session)] = (counts[accountOf(session)] ?? 0) + 1;
    }
    expect(counts).toEqual(SIX_FOUR);
  });

  it("a Todo Shaper capture is pinned and charged like any other start", async () => {
    const counts: Record<string, number> = {};
    for (let n = 0; n < 10; n++) {
      const started = await call("POST", "/api/todo-captures", { text: `capture ${n}` });
      expect(started.status).toBe(201);
      const session = registry.getSession(started.body.sessionId)!;
      expect(pickOf(session)).toMatchObject({ reason: "weighted" });
      counts[accountOf(session)] = (counts[accountOf(session)] ?? 0) + 1;
    }
    expect(counts).toEqual(SIX_FOUR);
  });
});

describe("a balanced session", () => {
  it("keeps its account through a reset, a restart and further messages while the readings turn", async () => {
    const created = await spawn({ employee: "a-worker" });
    const session = registry.getSession(created.body.id)!;
    const before = { dir: session.claudeConfigDir, pick: pickOf(session) };
    writeUsage({ claude: 99, [KEY_A]: 1 });
    expect((await call("POST", `/api/sessions/${session.id}/reset`, {})).status).toBe(200);
    registry.updateSession(session.id, { status: "running" });
    registry.recoverStaleSessions();
    for (let n = 0; n < 3; n++) await call("POST", `/api/sessions/${session.id}/message`, { message: `again ${n}` });
    const after = registry.getSession(session.id)!;
    expect({ dir: after.claudeConfigDir, pick: pickOf(after) }).toEqual(before);
  });

  it("is copied with its pin and pick by a duplicate, which is no start and charges nothing", async () => {
    const created = await spawn({ employee: "a-worker" });
    const session = registry.getSession(created.body.id)!;
    registry.recordEngineSessionId(session.id, "claude", "thread-to-fork");
    const next = async () => pickOf(registry.getSession((await spawn({ employee: "a-worker" })).body.id)!)!.picked;
    resetAccountCredits();
    const first = await next(); // the rotation's first start
    resetAccountCredits();
    const copy = registry.duplicateSession(session.id).session;
    expect(copy.claudeConfigDir).toBe(session.claudeConfigDir);
    expect(pickOf(copy)).toEqual(pickOf(session));
    expect(await next()).toBe(first);
  });

  it("carries no usage number in the session body any caller reads: the get, the list and the spawn response", async () => {
    const created = await spawn({ employee: "a-worker" });
    const numbers = /"(weight|sharePercent|headroomPercent|usedPercent|readingAt|tightest)"/;
    expect(JSON.stringify(created.body.transportMeta?.accountPick)).not.toMatch(numbers);
    expect(created.body.transportMeta.accountPick).toMatchObject({ picked: expect.any(String), reason: "weighted" });
    const got = await call("GET", `/api/sessions/${created.body.id}`);
    expect(JSON.stringify(got.body.transportMeta.accountPick)).not.toMatch(numbers);
    // The fallback view is where a caller allowed to see the numbers reads them.
    expect(got.body.fallback.chain.pick.candidates[0]).toHaveProperty("headroomPercent");
    const list = await call("GET", "/api/sessions");
    const listed = (list.body.sessions ?? list.body).find((row: { id: string }) => row.id === created.body.id);
    expect(JSON.stringify(listed.transportMeta.accountPick)).not.toMatch(numbers);
    // The stored row keeps the full record the view is built from.
    expect(pickOf(registry.getSession(created.body.id)!)!.candidates[0]).toHaveProperty("weight");
  });

  it("is shown a department-scoped caller's own pick without any usage number, weight or share", async () => {
    const created = await spawn({ employee: "a-worker" });
    const session = registry.getSession(created.body.id)!;
    const { fallbackViewFor } = await import("../session-fallback-api.js");
    const fullContext = context();
    const full = fallbackViewFor(session, fullContext).chain.pick!;
    expect(full.candidates.every((candidate) => typeof candidate.weight === "number" && typeof candidate.sharePercent === "number")).toBe(true);
    const scoped = fallbackViewFor(session, fullContext, true).chain;
    expect(scoped.pick).toMatchObject({ picked: full.picked, reason: full.reason });
    for (const candidate of scoped.pick!.candidates) expect(Object.keys(candidate).sort()).toEqual(["account", "label", "state"]);
    expect(JSON.stringify(scoped)).not.toMatch(/"(weight|sharePercent|headroomPercent|usedPercent|readingAt|tightest)"/);
  });
});

describe("a session that names a profile", () => {
  it("is pinned there with no pick, and leaves the rotation alone", async () => {
    const created = await spawn({ employee: "a-worker", engine: "claude:A" });
    expect(created.status).toBe(201);
    const session = registry.getSession(created.body.id)!;
    expect(session.claudeConfigDir).toBe(DIR_A);
    expect(pickOf(session)).toBeUndefined();
    const next = await spawn({ employee: "a-worker" });
    expect(pickOf(registry.getSession(next.body.id)!)!.picked).toBe("claude"); // the first start of a fresh rotation
  });

  it("is not balanced when delegated either", async () => {
    const delegated = await delegate({ engine: "claude:A" });
    expect(delegated.status).toBe(201);
    const session = registry.getSession(delegated.body.sessionId)!;
    expect(session.claudeConfigDir).toBe(DIR_A);
    expect(pickOf(session)).toBeUndefined();
  });
});

describe("sessions that did not name the own login carry no marker", () => {
  it("a balanced start, a declared profile and a session of an older kind (no pick, no marker) read as plain", async () => {
    const balanced = registry.getSession((await spawn({ employee: "a-worker" })).body.id)!;
    expect([pickOf(balanced) !== undefined, markerOf(balanced)]).toEqual([true, undefined]);
    const named = registry.getSession((await spawn({ employee: "a-worker", engine: "claude:A" })).body.id)!;
    expect([pickOf(named), markerOf(named)]).toEqual([undefined, undefined]);
    // A session from before balancing has neither: the same as no choice at all.
    const old = registry.getSession(registry.createSession({ engine: "claude", source: "web", sourceRef: "web:old", model: "opus" }).id)!;
    expect([pickOf(old), markerOf(old)]).toEqual([undefined, undefined]);
  });
});

describe("a session that names the own login (claude:@own)", () => {
  it("is copied with its marker by a duplicate, the one server path that starts a session from an existing one", async () => {
    const created = await spawn({ employee: "a-worker", engine: "claude:@own" });
    const session = registry.getSession(created.body.id)!;
    registry.recordEngineSessionId(session.id, "claude", "thread-to-fork");
    const copy = registry.duplicateSession(session.id).session;
    expect([copy.claudeConfigDir, pickOf(copy), markerOf(copy)]).toEqual([null, undefined, true]);
  });

  const firstPick = async (): Promise<string> => pickOf(registry.getSession((await spawn({ employee: "a-worker" })).body.id)!)!.picked;

  it("is the claude engine on no profile, with no pick, and charges no start", async () => {
    // Starts naming the own login: none is balanced, none spends a turn of the rotation.
    for (let n = 0; n < 3; n++) {
      const created = await spawn({ employee: "a-worker", engine: "claude:@own" });
      expect(created.status).toBe(201);
      const session = registry.getSession(created.body.id)!;
      expect(session.engine).toBe("claude"); // never the sentinel
      expect(session.claudeConfigDir).toBeNull();
      expect(pickOf(session)).toBeUndefined();
      expect(markerOf(session)).toBe(true); // the choice is recorded, not inferred from the missing pick
      expect(accountOf(session)).toBe("claude");
    }
    // The rotation is where a fresh one starts (60/40: the own login first, then A): a charged start would have moved it on.
    expect(await firstPick()).toBe("claude");
    expect(await firstPick()).toBe(KEY_A);
  });

  it("is not balanced for the instance default (no employee) either, and a delegation names it the same way", async () => {
    const bare = await spawn({ engine: "claude:@own" });
    expect(bare.status).toBe(201);
    const bareSession = registry.getSession(bare.body.id)!;
    expect([bareSession.engine, bareSession.claudeConfigDir, pickOf(bareSession), markerOf(bareSession)]).toEqual(["claude", null, undefined, true]);

    const delegated = await delegate({ engine: "claude:@own" });
    expect(delegated.status).toBe(201);
    const delegatedSession = registry.getSession(delegated.body.sessionId)!;
    expect([delegatedSession.engine, delegatedSession.claudeConfigDir, pickOf(delegatedSession), markerOf(delegatedSession)]).toEqual(["claude", null, undefined, true]);
  });

  it("is allowed a department-scoped caller's spawn and a remote employee, where a declared profile is refused", async () => {
    // The scoped caller and remote refusals are in resolvePrimaryEngine's own tests; here the route accepts the sentinel and still refuses an unknown name.
    expect((await spawn({ employee: "a-worker", engine: "claude:@own" })).status).toBe(201);
    expect((await spawn({ employee: "a-worker", engine: "claude:nobody" })).status).toBe(400);
  });

  it("keeps the chain with its group: a limit can still move it on as the operator's chain says", async () => {
    const created = await spawn({ employee: "a-worker", engine: "claude:@own" });
    const got = await call("GET", `/api/sessions/${created.body.id}`);
    expect(got.body.fallback.chain.pick).toBeUndefined();
    expect(got.body.fallback.chain.source).toBe("engine");
    const accounts = got.body.fallback.chain.links.map((link: { account: string }) => link.account);
    expect(accounts[0]).toBe("claude"); // its own target: the default login
    expect(accounts).toContain(KEY_A); // the group's other member is still in the chain
    // A balanced session of the same config reads its pick; this one reads none.
    const balanced = await spawn({ employee: "a-worker", engine: "claude" });
    expect(pickOf(registry.getSession(balanced.body.id)!)).toBeDefined();
  });

  it("is refused on a session that already exists with a message that says what to send instead", async () => {
    const created = await spawn({ employee: "a-worker" });
    const refused = await call("PATCH", `/api/sessions/${created.body.id}`, { engine: "claude:@own" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/"profile": null/);
  });
});

describe("an existing balanced session switched to its own login (profile: null)", () => {
  it("loses its pick and its pin: pinned to another account, it moves to the own login", async () => {
    writeUsage({ claude: 95, [KEY_A]: 5 }); // A has the headroom: the balanced start pins there
    const created = await spawn({ employee: "a-worker" });
    const before = registry.getSession(created.body.id)!;
    expect(before.claudeConfigDir).toBe(DIR_A);
    expect(pickOf(before)!.picked).toBe(KEY_A);
    registry.updateSession(before.id, { status: "idle" }); // no turn in flight: a move waits for one

    const switched = await call("PATCH", `/api/sessions/${before.id}`, { profile: null });
    expect(switched.status).toBe(200);
    const after = registry.getSession(before.id)!;
    expect(after.claudeConfigDir).toBeNull();
    expect(pickOf(after)).toBeUndefined();
  });

  it("loses its pick when the balancer had pinned it onto the own login, though nothing else moves", async () => {
    writeUsage({ claude: 5, [KEY_A]: 95 }); // the own login has the headroom: the balanced start is the own login, stored as no profile
    const created = await spawn({ employee: "a-worker" });
    const before = registry.getSession(created.body.id)!;
    expect(before.claudeConfigDir).toBeNull();
    expect(pickOf(before)!.picked).toBe("claude");

    const switched = await call("PATCH", `/api/sessions/${before.id}`, { profile: null });
    expect(switched.status).toBe(200);
    const after = registry.getSession(before.id)!;
    expect(after.claudeConfigDir).toBeNull();
    expect(after.engine).toBe("claude");
    expect(pickOf(after)).toBeUndefined();
    expect(markerOf(after)).toBe(true); // the choice is now recorded
    // It is a Claude session with no pick and no profile: the same as one started on claude:@own.
    const own = registry.getSession((await spawn({ employee: "a-worker", engine: "claude:@own" })).body.id)!;
    expect([after.claudeConfigDir, pickOf(after)]).toEqual([own.claudeConfigDir, pickOf(own)]);
  });

  it("keeps a model and effort sent with the profile: they apply in the same request that drops the pick", async () => {
    writeUsage({ claude: 5, [KEY_A]: 95 });
    const before = registry.getSession((await spawn({ employee: "a-worker" })).body.id)!;
    expect(pickOf(before)!.picked).toBe("claude");
    const target = before.model === "opus" ? "sonnet" : "opus";
    const res = await call("PATCH", `/api/sessions/${before.id}`, { profile: null, model: target, effortLevel: "high" });
    expect(res.status).toBe(200);
    const after = registry.getSession(before.id)!;
    expect(after.model).toBe(target);
    expect(after.effortLevel).toBe("high");
    expect(pickOf(after)).toBeUndefined();
    // The same request without the profile changes the model and leaves the pick, as before.
    const kept = registry.getSession((await spawn({ employee: "a-worker" })).body.id)!;
    expect(pickOf(kept)).toBeDefined();
    await call("PATCH", `/api/sessions/${kept.id}`, { model: target, effortLevel: "high" });
    expect(registry.getSession(kept.id)!.model).toBe(target);
    expect(pickOf(registry.getSession(kept.id)!)).toBeDefined();
  });

  it("a session with no pick is left untouched by the same request", async () => {
    const own = registry.getSession((await spawn({ employee: "a-worker", engine: "claude:@own" })).body.id)!;
    const again = await call("PATCH", `/api/sessions/${own.id}`, { profile: null });
    expect(again.status).toBe(400); // nothing to change
    expect(registry.getSession(own.id)!.transportMeta).toEqual(own.transportMeta);
  });
});

describe("starts that are not charged", () => {
  const firstPick = async (): Promise<string> => pickOf(registry.getSession((await spawn({ employee: "a-worker" })).body.id)!)!.picked;

  it("a refused start", async () => {
    const refused = await spawn({ employee: "a-worker", model: "no-such-model" });
    expect(refused.status).toBe(400);
    expect((await call("POST", "/api/sessions", { prompt: "" })).status).toBe(400);
    expect(await firstPick()).toBe("claude");
  });

  it("a validation that starts nothing", async () => {
    const item = workItems.createWorkItem({ title: "Override", source: "human" });
    expect(setTodoDispatchConfig(item.id, { engine: "claude", model: "opus" }, groupConfig())).toMatchObject({ ok: true });
    expect(await firstPick()).toBe("claude");
  });

  it("a session that was not created: a delegation into a live session", async () => {
    const item = workItems.createWorkItem({ title: "Reuse", source: "human" });
    const first = await delegate({ workItemId: item.id });
    expect(first.status).toBe(201);
    const picked = pickOf(registry.getSession(first.body.sessionId)!)!.picked;
    // The employee already has a live session on the Todo: the brief lands there and no start is charged.
    const again = await delegate({ workItemId: item.id, task: "A second brief with acceptance." });
    expect(again.body.sessionId).toBe(first.body.sessionId);
    const other = picked === "claude" ? KEY_A : "claude";
    expect(await firstPick()).toBe(other);
  });

  it("an all-exhausted pick", async () => {
    const until = new Date(Date.now() + 3600_000).toISOString();
    fs.mkdirSync(path.dirname(HEALTH_PATH), { recursive: true });
    fs.writeFileSync(HEALTH_PATH, JSON.stringify({
      claude: { state: "exhausted", until, recheckAt: until }, [KEY_A]: { state: "exhausted", until: new Date(Date.now() + 7200_000).toISOString(), recheckAt: until },
    }));
    const created = await spawn({ employee: "a-worker", engine: "claude" });
    expect(pickOf(registry.getSession(created.body.id)!)).toMatchObject({ reason: "all-exhausted", picked: "claude" });
    fs.rmSync(HEALTH_PATH, { force: true });
    expect(await firstPick()).toBe("claude");
    expect(await firstPick()).toBe(KEY_A);
  });
});

/** The context the Todo wake needs: the harness's, through a request-free call. */
function context() {
  return {
    getConfig: () => groupConfig(),
    connectors: new Map(),
    startTime: Date.now(),
    gatewayAuthToken: "test-token",
    emit: () => undefined,
    reloadOrg: () => {},
    sessionManager: {
      getEngine: () => ({ name: "stub", run: () => new Promise(() => {}), isAlive: () => false, kill: () => {}, killAll: () => {} }),
      getEngines: () => new Map(),
      getQueue: () => ({
        enqueue: async () => {}, clearCancelled: () => {}, clearQueue: () => {}, holdForCallbackDrain: () => {}, releaseCallbackDrain: () => {},
        hasInFlightItem: () => false, getPendingCount: () => 0, getRowlessWaitingCount: () => 0, getTransportState: (_key: string, status: string) => status,
      }),
    },
  } as unknown as import("../api.js").ApiContext;
}
