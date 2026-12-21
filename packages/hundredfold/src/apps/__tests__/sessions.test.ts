import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ApiContext } from "../../gateway/api.js";
import { interruptSessionTurn } from "../../gateway/session-interrupt.js";
import { USER_STOP_INTERRUPTION_REASON } from "../../sessions/interruption-reasons.js";
import { QUICK_SYSTEM_PROMPT } from "../../sessions/quick-preset.js";
import { SessionQueue } from "../../sessions/queue.js";
import { createSession, getSession } from "../../sessions/registry.js";
import { markSessionStopped } from "../../sessions/stopped-marker.js";
import { initDb } from "../../shared/db.js";
import type { EngineResult, EngineRunOpts, HundredfoldConfig } from "../../shared/types.js";
import { decidedAppLists } from "../config.js";
import { hostGatewayFor } from "../host/context-gateway.js";
import { appStorage } from "../storage.js";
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
  answered: internal(async (result, ctx) => { await ctx.storage.set("result:" + result.sessionId, { result, caller: ctx.caller }) }),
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
  initDb().exec("DELETE FROM app_kv");
});

const resultFor = (sessionId: string) => appStorage("pot").get(`result:${sessionId}`) as { result: unknown; caller: unknown } | undefined;
const ask = (input: object): Promise<{ sessionId: string }> => h.call("pot", "ask", input, { kind: "cli", sessionId: "asker" });
const warnings = async () => (await h.runtime.list())[0]!.warnings;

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

  it("is a plain session on an engine that cannot drop its tools, and the app's row says so", async () => {
    engine.supportsQuick = false;
    answer = async () => ({ result: "ok" });
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => getSession(sessionId)?.archivedAt !== null);
    expect(runs[0]!.quick).toBeUndefined();
    expect(runs[0]!.systemPrompt).not.toBe(QUICK_SYSTEM_PROMPT);
    await expect(warnings()).resolves.toEqual(["quick preset not supported on claude; ran a plain session"]);
  });

  it("calls nothing once the app has been turned off", async () => {
    let finish = () => {};
    answer = () => new Promise((resolve) => (finish = () => resolve({ result: "late" })));
    const { sessionId } = await ask({ preset: "quick", prompt: "q" });
    await until(() => runs.length === 1);
    h.config.apps = decidedAppLists(h.config.apps, "pot", false);
    await h.runtime.decided("pot", false);
    finish();
    await until(() => getSession(sessionId)?.archivedAt !== null);
    expect(resultFor(sessionId)).toBeUndefined();
    h.config.apps = decidedAppLists(h.config.apps, "pot", true);
    await h.runtime.decided("pot", true);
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
