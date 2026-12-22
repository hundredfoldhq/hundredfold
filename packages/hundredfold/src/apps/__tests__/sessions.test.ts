import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ApiContext } from "../../gateway/api.js";
import { resumePendingWebQueueItems } from "../../gateway/callback-queue-recovery.js";
import { interruptSessionTurn, killSessionEngines } from "../../gateway/session-interrupt.js";
import { armHeartbeat } from "../../heartbeats/store.js";
import { runtimeActivity } from "../../sessions/background-work.js";
import { notifyParentOfExternalTurn } from "../../sessions/callbacks.js";
import { runLink } from "../../sessions/fallback-link-run.js";
import { USER_MESSAGE_INTERRUPTION_REASON, USER_STOP_INTERRUPTION_REASON } from "../../sessions/interruption-reasons.js";
import { QUICK_SYSTEM_PROMPT } from "../../sessions/quick-preset.js";
import { SessionQueue } from "../../sessions/queue.js";
import { claimSessionDelivery, createSession, duplicateSession, enqueueQueueItem, getSession, RESTART_ACK_META_KEY, RESTART_RESUME_META_KEY, updateSession } from "../../sessions/registry.js";
import { acknowledgeRestartRequesters } from "../../sessions/restart-resume.js";
import { markSessionStopped } from "../../sessions/stopped-marker.js";
import { initDb } from "../../shared/db.js";
import { ENGINE_SWITCHED_REASON } from "../../shared/engine-switch.js";
import type { EngineResult, EngineRunOpts, HundredfoldConfig } from "../../shared/types.js";
import { decidedAppLists } from "../config.js";
import { hostGatewayFor } from "../host/context-gateway.js";
import { appStorage } from "../storage.js";
import { cancelTimer, insertCallback, insertTimer, listTimers, MAX_ARMED_TIMERS } from "../timer-store.js";
import { runtimeHarness, until } from "./runtime-harness.js";

/** `ctx.sessions`: side sessions through the gateway's own spawn and turn path, on an engine that is made up. */

const config = {
  gateway: {},
  engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
  sessions: {},
  mcp: { browser: { enabled: false }, gateway: { enabled: false } },
  portal: { portalName: "COO" },
} as unknown as HundredfoldConfig;

const runs: EngineRunOpts[] = [];
let answer: (opts: EngineRunOpts) => Promise<Partial<EngineResult>>;
const engine = {
  name: "claude",
  supportsQuick: true,
  async run(opts: EngineRunOpts): Promise<EngineResult> {
    runs.push(opts);
    return { sessionId: `native-${runs.length}`, result: "", ...(await answer(opts)) };
  },
  isAlive: () => false,
  kill: () => {},
  killAll: () => {},
  killIdle: () => {},
};
const queue = new SessionQueue();
const context = {
  getConfig: () => config,
  connectors: new Map(),
  startTime: Date.now(),
  emit: () => {},
  sessionManager: { getEngine: () => engine, getEngines: () => new Map(), getQueue: () => queue },
} as unknown as ApiContext;

const APP = `
import { internal } from "@hundredfold/app"
export const server = {
  async ask(input, ctx) { return ctx.sessions.start({ callback: "answered", ...input }) },
  async tell({ sessionId, text }, ctx) { return ctx.sessions.message(sessionId, text) },
  long: internal(async (result, ctx) => { await ctx.storage.set("answer", result.answer) }),
  answered: internal(async (result, ctx) => { await ctx.storage.set("result:" + result.sessionId, { result, caller: ctx.caller }) }),
  slow: internal(async (result, ctx) => {
    const tries = (await ctx.storage.get("tries")) ?? 0
    await ctx.storage.set("tries", tries + 1)
    if (tries === 0) await new Promise(() => {})
    await ctx.storage.set("result:" + result.sessionId, { result, caller: ctx.caller })
  }),
  dies: internal(async (result, ctx) => { await ctx.storage.set("tries", ((await ctx.storage.get("tries")) ?? 0) + 1); process.exit(3) }),
  bad: internal(async () => { throw new Error("no such pot") }),
  async peek({ cancel }, ctx) { return { listed: await ctx.timers.list(), cancelled: await ctx.timers.cancel(cancel) } },
}
`;

let h: ReturnType<typeof runtimeHarness>;

beforeAll(async () => {
  h = runtimeHarness({ hostGateway: hostGatewayFor(context, () => {}) });
  h.put("pot", { "app.ts": APP });
  await h.runtime.start();
});

afterAll(async () => {
  await h.close();
});

afterEach(() => {
  runs.length = 0;
  engine.supportsQuick = true;
  vi.unstubAllGlobals();
  initDb().exec("DELETE FROM app_kv; DELETE FROM app_timers");
});

const resultFor = (sessionId: string) => appStorage("pot").get(`result:${sessionId}`) as { result: unknown; caller: unknown } | undefined;
const ask = (input: object): Promise<{ sessionId: string }> => h.call("pot", "ask", input, { kind: "cli", sessionId: "asker" });
const warnings = async () => (await h.runtime.list())[0]!.warnings;
const quiet = () => new Promise((resolve) => setTimeout(resolve, 300));
const enable = async (on: boolean) => {
  h.config.apps = decidedAppLists(h.config.apps, "pot", on);
  await h.runtime.decided("pot", on);
};

/** A quick side session that is still running; `finish` answers it. */
async function running(): Promise<{ sessionId: string; finish: () => Promise<void> }> {
  let answered = () => {};
  answer = () => new Promise((resolve) => (answered = () => resolve({ result: "late" })));
  const { sessionId } = await ask({ preset: "quick", prompt: "q" });
  await until(() => runs.length === 1);
  return {
    sessionId,
    finish: async () => {
      answered();
      await until(() => getSession(sessionId)!.status === "idle");
      await quiet();
    },
  };
}

describe("a quick side session", () => {
  it("runs with no tools on the small model, hands its answer to the callback and is archived", async () => {
    answer = async () => ({ result: "use lime" });
    const { sessionId } = await ask({ preset: "quick", prompt: "Suggest a swap for lemon", payload: { item: "lemon" }, employee: "somebody", model: "opus" });
    await until(() => getSession(sessionId)?.archivedAt !== null);
    expect(runs[0]).toMatchObject({ quick: true, systemPrompt: QUICK_SYSTEM_PROMPT, model: "haiku" });
    expect(runs[0]!.resolvedMcp).toBeUndefined();
    expect(runs[0]!.mcpConfigPath).toBeUndefined();
    expect(runs[0]!.prompt).toBe("Suggest a swap for lemon");
    expect(getSession(sessionId)).toMatchObject({ source: "app", sourceRef: "pot", employee: null });
    expect(resultFor(sessionId)).toEqual({
      result: { sessionId, ok: true, answer: "use lime", payload: { item: "lemon" } },
      caller: { kind: "session-callback", sessionId, origin: { kind: "cli", sessionId: "asker" } },
    });
    await expect(warnings()).resolves.toEqual([]);
  });

  it("hands the callback the failure of one that fails", async () => {
    answer = async () => ({ error: "the model is away" });
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => resultFor(sessionId) !== undefined);
    expect(resultFor(sessionId)!.result).toMatchObject({ ok: false, error: "the model is away" });
    expect(resultFor(sessionId)!.result).not.toHaveProperty("answer");
  });

  it("cuts an answer past the cap, to a size the callback can store", async () => {
    answer = async () => ({ result: "a".repeat(300 * 1024) });
    await ask({ preset: "quick", prompt: "q", callback: "long" });
    await until(() => appStorage("pot").get("answer") !== undefined);
    const kept = appStorage("pot").get("answer") as string;
    expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThanOrEqual(256 * 1024);
    expect(kept.endsWith("[cut here: an app is given at most 256 KB of an answer]")).toBe(true);
  });

  it("is a plain session on an engine that cannot drop its tools, and the app's row says so", async () => {
    engine.supportsQuick = false;
    answer = async () => ({ result: "ok" });
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => getSession(sessionId)?.archivedAt !== null);
    expect(runs[0]!.quick).toBeUndefined();
    expect(runs[0]!.systemPrompt).not.toBe(QUICK_SYSTEM_PROMPT);
    await expect(warnings()).resolves.toEqual(["quick preset not supported on claude; ran a plain session"]);
  });

  it("has no tools on the retry after a usage limit either", async () => {
    let limited = false;
    answer = async () => {
      if (limited) return { result: "after the limit" };
      limited = true;
      return { error: "usage limit reached", rateLimit: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) } };
    };
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => resultFor(sessionId) !== undefined, 25_000);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ quick: true, systemPrompt: QUICK_SYSTEM_PROMPT });
    expect(resultFor(sessionId)!.result).toMatchObject({ ok: true, answer: "after the limit" });
  }, 40_000);

  it("that somebody stops has failed", async () => {
    answer = () => new Promise(() => {});
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => runs.length === 1);
    interruptSessionTurn(context, getSession(sessionId)!, USER_STOP_INTERRUPTION_REASON, USER_STOP_INTERRUPTION_REASON);
    await until(() => resultFor(sessionId) !== undefined);
    expect(resultFor(sessionId)!.result).toMatchObject({ ok: false, error: "the session was stopped" });
  });
});

describe("an agent side session", () => {
  it("is a normal session with the model given, left in the list, and calls back once", async () => {
    answer = async () => ({ result: "done" });
    const { sessionId } = await ask({ prompt: "q", model: "opus" });
    await until(() => resultFor(sessionId) !== undefined);
    expect(runs[0]).toMatchObject({ model: "opus" });
    expect(runs[0]!.quick).toBeUndefined();
    expect(runs[0]!.systemPrompt).not.toBe(QUICK_SYSTEM_PROMPT);
    expect(getSession(sessionId)!.archivedAt).toBeNull();
    expect(getSession(sessionId)!.transportMeta).not.toHaveProperty("quickPreset");
  });

  it("is refused for a callback that is no server function, or a preset there is none of", async () => {
    await expect(ask({ prompt: "q", callback: "nope" })).rejects.toThrow('there is no server function "nope"');
    await expect(ask({ prompt: "q", preset: "slow" })).rejects.toThrow('`preset` is "quick" or "agent"');
    await expect(ask({})).rejects.toThrow("needs a `prompt`");
    expect(runs).toEqual([]);
  });
});

describe("a result on its way to the callback", () => {
  it("is handed over again, under the same session id, when a restart cut the callback short", async () => {
    answer = async () => ({ result: "done" });
    const { sessionId } = await ask({ preset: "quick", prompt: "q", callback: "slow" });
    await until(() => appStorage("pot").get("tries") === 1);
    await h.restart();
    await until(() => resultFor(sessionId) !== undefined);
    expect(resultFor(sessionId)).toMatchObject({ result: { sessionId, ok: true, answer: "done" }, caller: { kind: "session-callback", sessionId } });
    expect(appStorage("pot").get("tries")).toBe(2);
    await until(() => getSession(sessionId)!.archivedAt !== null);
  });

  it("is kept when it comes while the gateway is restarting", async () => {
    const side = await running();
    await h.runtime.stop();
    await side.finish();
    await h.restart();
    await until(() => resultFor(side.sessionId) !== undefined);
    expect(resultFor(side.sessionId)!.result).toMatchObject({ ok: true, answer: "late" });
  });

  it("is kept while the app does not load, and handed over once it does", async () => {
    const side = await running();
    h.put("pot", { "app.ts": "export const server = {" });
    await h.runtime.refresh(["pot"]);
    await side.finish();
    expect(resultFor(side.sessionId)).toBeUndefined();
    h.put("pot", { "app.ts": `${APP}\n// fixed` });
    await h.runtime.refresh(["pot"]);
    await until(() => resultFor(side.sessionId) !== undefined);
    await until(() => getSession(side.sessionId)!.archivedAt !== null);
  });

  it("is dropped for an app that has been turned off, and stays dropped when it is on again", async () => {
    const side = await running();
    await enable(false);
    await side.finish();
    await until(() => getSession(side.sessionId)!.archivedAt !== null);
    await enable(true);
    await quiet();
    expect(resultFor(side.sessionId)).toBeUndefined();
  });

  it("is dropped when the app was turned off while the result waited", async () => {
    const side = await running();
    await h.runtime.stop();
    await side.finish();
    h.config.apps = decidedAppLists(h.config.apps, "pot", false);
    await h.restart();
    await enable(true);
    await quiet();
    expect(resultFor(side.sessionId)).toBeUndefined();
  });
});

describe("a callback that fails", () => {
  it("is run again when its worker dies under it, three times at most", async () => {
    answer = async () => ({ result: "done" });
    const { sessionId } = await ask({ preset: "quick", prompt: "q", callback: "dies" });
    await until(() => getSession(sessionId)?.archivedAt !== null, 20_000);
    expect(appStorage("pot").get("tries")).toBe(4);
    await expect(warnings()).resolves.toContain('callback "dies" failed: worker-stopped');
  }, 30_000);

  it("by throwing is not run again, and the app's row says so", async () => {
    answer = async () => ({ result: "done" });
    const { sessionId } = await ask({ preset: "quick", prompt: "q", callback: "bad" });
    await until(() => getSession(sessionId)?.archivedAt !== null);
    await expect(warnings()).resolves.toContain('callback "bad" failed: no such pot');
  });

  it("is no timer of the app's: it is not listed, and no key cancels it", async () => {
    answer = async () => ({ result: "done" });
    const { sessionId } = await ask({ preset: "quick", prompt: "q", callback: "slow" });
    await until(() => appStorage("pot").get("tries") === 1);
    await expect(h.call("pot", "peek", { cancel: "x" })).resolves.toEqual({ listed: [], cancelled: false });
    expect(h.runtime.listTimers("pot")).toEqual([]);
    await h.restart();
    await until(() => resultFor(sessionId) !== undefined);
  });
});

describe("results waiting for a callback, beside the app's timers", () => {
  const later = () => Date.now() + 3_600_000;
  const fill = (count: number) => {
    for (let i = 0; i < count; i++) insertTimer("pot", { key: `k${i}`, fn: "answered", dueAt: later() }, Date.now());
  };
  const unfinished = () => initDb().prepare("SELECT COUNT(*) FROM app_timers WHERE session_id IS NOT NULL AND status IN ('armed', 'firing')").pluck().get();

  it("do not count towards the cap on armed timers", () => {
    fill(MAX_ARMED_TIMERS - 1);
    insertCallback("pot", { fn: "answered", sessionId: "s-waiting", result: {} }, later());
    expect(() => insertTimer("pot", { key: "last", fn: "answered", dueAt: later() }, Date.now())).not.toThrow();
    expect(() => insertTimer("pot", { key: "over", fn: "answered", dueAt: later() }, Date.now())).toThrow("armed timers");
    expect(listTimers("pot")).toHaveLength(MAX_ARMED_TIMERS);
    // Nor can a key reach one: it has none.
    expect(cancelTimer("pot", "", Date.now())).toBe(false);
    expect(unfinished()).toBe(1);
  });

  it("still reach an app that is at the cap", async () => {
    fill(MAX_ARMED_TIMERS);
    answer = async () => ({ result: "done" });
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => resultFor(sessionId) !== undefined);
  });

  it("are removed when the app's data is, and the quick session is put away", async () => {
    const side = await running();
    h.put("pot", { "app.ts": "export const server = {" });
    await h.runtime.refresh(["pot"]);
    await side.finish();
    expect(unfinished()).toBe(1);
    await h.runtime.deleteData("pot");
    expect(initDb().prepare("SELECT COUNT(*) FROM app_timers").pluck().get()).toBe(0);
    expect(getSession(side.sessionId)!.archivedAt).not.toBeNull();
    h.put("pot", { "app.ts": APP });
    await h.runtime.refresh(["pot"]);
    await quiet();
    expect(resultFor(side.sessionId)).toBeUndefined();
  });

  it("are never made for a session still running when the app's data is removed", async () => {
    let answered = () => {};
    answer = () => new Promise((resolve) => (answered = () => resolve({ result: "late" })));
    const { sessionId } = await ask({ preset: "quick", prompt: "q", payload: { item: "lemon" } });
    await until(() => runs.length === 1);
    await h.runtime.deleteData("pot");
    expect(getSession(sessionId)!.transportMeta?.appPayload ?? null).toBeNull();
    answered();
    await until(() => getSession(sessionId)!.archivedAt !== null);
    await quiet();
    expect(unfinished()).toBe(0);
    expect(resultFor(sessionId)).toBeUndefined();
  });
});

describe("a side session whose turn is cut off", () => {
  const died = "Interrupted: claude process exited (code 1, signal unknown)";

  it("has failed when nothing will carry it on", async () => {
    answer = async () => ({ error: died });
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => resultFor(sessionId) !== undefined);
    expect(resultFor(sessionId)!.result).toMatchObject({ ok: false, error: died });
    await until(() => getSession(sessionId)!.archivedAt !== null);
  });

  it.each([USER_MESSAGE_INTERRUPTION_REASON, ENGINE_SWITCHED_REASON, "Interrupted: gateway shutting down"])("has not finished after '%s'", async (reason) => {
    answer = async () => ({ error: reason });
    const { sessionId } = await ask({ prompt: "q" });
    await until(() => getSession(sessionId)!.status === "interrupted");
    await quiet();
    expect(resultFor(sessionId)).toBeUndefined();
  });

  it("has failed when it is reset", async () => {
    answer = () => new Promise(() => {});
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => runs.length === 1);
    killSessionEngines(context, getSession(sessionId)!, "Interrupted: session reset");
    await until(() => resultFor(sessionId) !== undefined);
    expect(resultFor(sessionId)!.result).toMatchObject({ ok: false, error: "Interrupted: session reset" });
  });
});

describe("a side session that waits on its own background work", () => {
  it("hands over the reply that work wakes, not the one before it", async () => {
    answer = async (opts) => {
      runtimeActivity.set(opts.sessionId!, { activeStreams: 0, activeMonitors: 1, lastActivityAt: Date.now() });
      return { result: "started, waiting" };
    };
    const { sessionId } = await ask({ prompt: "q" });
    await until(() => getSession(sessionId)!.status === "idle");
    await quiet();
    expect(resultFor(sessionId)).toBeUndefined();
    runtimeActivity.delete(sessionId);
    await notifyParentOfExternalTurn(getSession(sessionId)!, "all done", "turn-2");
    await until(() => resultFor(sessionId) !== undefined);
    expect(resultFor(sessionId)!.result).toMatchObject({ ok: true, answer: "all done" });
  });
});

describe("a side session a restart finds waiting on its own background work", () => {
  /** Left idle and unsettled: its engine process is gone, and so is the work that would have woken it. */
  async function waiting(): Promise<string> {
    answer = async (opts) => {
      runtimeActivity.set(opts.sessionId!, { activeStreams: 0, activeMonitors: 1, lastActivityAt: Date.now() });
      return { result: "started, waiting" };
    };
    const { sessionId } = await ask({ prompt: "q", payload: { item: "lemon" } });
    await until(() => getSession(sessionId)!.status === "idle");
    await quiet();
    runtimeActivity.delete(sessionId);
    return sessionId;
  }

  /** A restart, up to the boot step that looks for side sessions left behind. */
  const reboot = async () => {
    await h.restart();
    h.runtime.failAbandonedSideSessions();
  };

  it("has failed when nothing will wake it", async () => {
    const sessionId = await waiting();
    await reboot();
    await until(() => resultFor(sessionId) !== undefined);
    expect(resultFor(sessionId)!.result).toEqual({ sessionId, ok: false, error: "the gateway restarted and did not resume the session", payload: { item: "lemon" } });
  });

  it.each<[string, (id: string) => void]>([
    ["the restart is to resume it", (id) => void updateSession(id, { transportMeta: { ...getSession(id)!.transportMeta, [RESTART_RESUME_META_KEY]: new Date().toISOString() } })],
    ["a heartbeat is armed for it", (id) => void armHeartbeat({ ownerSessionId: id, message: "look again", everySeconds: 3600 })],
    ["a delivery is on its way to it", (id) => void claimSessionDelivery({ targetSessionId: id, sourceKind: "session", sourceId: "child", sourceAttempt: "1", sourceOutcome: "done", sourceVersion: 1, deliveryKind: "parent-completion", payload: { message: "m", displayMessage: "m" } })],
  ])("has not finished when %s", async (_why, wake) => {
    const sessionId = await waiting();
    wake(sessionId);
    await reboot();
    await quiet();
    expect(resultFor(sessionId)).toBeUndefined();
  });

  it("has not finished when it asked for the restart, which marks it for its resume", async () => {
    const sessionId = await waiting();
    updateSession(sessionId, { transportMeta: { ...getSession(sessionId)!.transportMeta, [RESTART_ACK_META_KEY]: new Date().toISOString() } });
    await h.restart();
    expect(acknowledgeRestartRequesters({ bootId: "boot", gatewayVersion: "1.0.0" })).toBe(1);
    h.runtime.failAbandonedSideSessions();
    await quiet();
    expect(resultFor(sessionId)).toBeUndefined();
  });

  it("is left alone when this gateway started it", async () => {
    await h.restart();
    const sessionId = await waiting();
    h.runtime.failAbandonedSideSessions();
    await quiet();
    expect(resultFor(sessionId)).toBeUndefined();
  });

  it("does not keep another's app from being told when it cannot be settled", async () => {
    const [stuck, other] = [await waiting(), await waiting()];
    initDb().exec(`CREATE TRIGGER no_settle BEFORE UPDATE OF transport_meta ON sessions WHEN new.id = '${stuck}' BEGIN SELECT RAISE(ABORT, 'no'); END`);
    try {
      await reboot();
      await until(() => resultFor(other) !== undefined);
      expect(resultFor(stuck)).toBeUndefined();
    } finally {
      initDb().exec("DROP TRIGGER no_settle");
    }
  });

  it("runs its turn again when it was cut off in the middle of it, and calls back once", async () => {
    // As a kill leaves it: the row running, its turn still in the queue. The boot marks the one and re-queues the other.
    answer = async () => ({ result: "second try" });
    const session = createSession({ engine: "claude", source: "app", sourceRef: "pot", prompt: "q" });
    updateSession(session.id, { status: "interrupted", transportMeta: { appPreset: "agent", appCallback: "answered", [RESTART_RESUME_META_KEY]: new Date().toISOString() } });
    enqueueQueueItem(session.id, session.sessionKey, "q");
    await h.restart();
    resumePendingWebQueueItems(context);
    h.runtime.failAbandonedSideSessions();
    await until(() => resultFor(session.id) !== undefined);
    await quiet();
    expect(runs.map((run) => run.prompt)).toEqual([expect.stringContaining("q")]);
    expect(resultFor(session.id)!.result).toMatchObject({ ok: true, answer: "second try" });
  });
});

describe("a copy of a side session", () => {
  it("never answers the app that waits on the original", async () => {
    const side = await running();
    updateSession(side.sessionId, { engineSessionId: "native" });
    const { session: copy } = duplicateSession(side.sessionId);
    for (const key of ["appPreset", "appCallback", "appPayload", "appSettled"]) expect(copy.transportMeta ?? {}).not.toHaveProperty(key);
    await notifyParentOfExternalTurn(copy, "typed by the operator", "turn-copy");
    await quiet();
    expect(resultFor(copy.id)).toBeUndefined();
    await side.finish();
    await until(() => resultFor(side.sessionId) !== undefined);
  });
});

describe("a quick session moved to another engine", () => {
  const moveTo = async (supportsQuick: boolean) => {
    answer = async () => ({ result: "ok" });
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => resultFor(sessionId) !== undefined);
    const other = { ...engine, name: "codex", supportsQuick };
    await runLink({
      walk: { opts: { session: getSession(sessionId)!, config, systemPrompt: "the platform context", hooks: {}, prompt: "q" }, remoteTarget: {} },
      choice: { engine: "codex" }, engine: other, substitution: { engineConfig: { bin: "codex", model: "m" } }, prompt: "q", cwd: h.root,
    } as unknown as Parameters<typeof runLink>[0]);
    return runs.at(-1)!;
  };

  it("keeps no tools where the engine can do without them", async () => {
    await expect(moveTo(true)).resolves.toMatchObject({ quick: true, systemPrompt: QUICK_SYSTEM_PROMPT });
    await expect(warnings()).resolves.toEqual([]);
  });

  it("says on the app's row when it becomes a plain session", async () => {
    expect((await moveTo(false)).quick).toBeUndefined();
    await expect(warnings()).resolves.toEqual(["quick preset not supported on codex; ran a plain session"]);
  });
});

describe("a message to a session", () => {
  const tell = (sessionId: string) => h.call("pot", "tell", { sessionId, text: "Timer finished" });
  const session = () => createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}` });

  it("goes through the delivery ledger, naming the app", async () => {
    const fetched: unknown[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      fetched.push([url, JSON.parse(init.body)]);
      return new Response("{}");
    });
    const { id } = session();
    await expect(tell(id)).resolves.toEqual({ delivered: true });
    const [[url, body]] = fetched as [[string, Record<string, unknown>]];
    expect(url).toContain(`/api/sessions/${id}/message`);
    expect(body).toMatchObject({
      message: '📦 Message from the app "pot" (sent by the app, not typed by the operator):\n\nTimer finished',
      displayMessage: "📦 pot: Timer finished",
      role: "notification",
      meta: { kind: "app-message", fromLabel: "pot", fullMessage: "Timer finished" },
    });
    expect(initDb().prepare("SELECT source_id FROM callback_deliveries WHERE target_session_id = ?").pluck().get(id)).toBe("pot");
  });

  it("says when there is no such session, and when it has been stopped", async () => {
    await expect(tell("nobody")).resolves.toEqual({ delivered: false, reason: "not-found" });
    const { id } = session();
    markSessionStopped(id);
    await expect(tell(id)).resolves.toEqual({ delivered: false, reason: "ended" });
  });
});
