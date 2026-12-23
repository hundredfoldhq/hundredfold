import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * opencode server mode against an OpenCode 2 server, end to end on this machine.
 *
 * Real processes throughout: a fake `opencode` (fixtures/fake-opencode-v2.mjs)
 * that speaks the `/api/*` surface of a real 2.0.29 server (shapes taken from
 * its captured event streams and message store). So what is asserted is the
 * process the engine really spawns, the HTTP the pool and the v2 turn really
 * send, and the order they send it in. The real-binary version of the main
 * paths is opencode-v2-e2e.test.ts (gated).
 */

vi.mock("../../shared/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// Whether the host's opencode has a model-fallback plugin: the real detection reads the machine running the tests.
const pluginOnHost = vi.hoisted(() => ({ value: false }));
vi.mock("../opencode-internal-fallback.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../opencode-internal-fallback.js")>()),
  hostHasInternalFallback: () => pluginOnHost.value,
  fallbackPluginAbortsTurns: (api?: number) => api !== 2 && pluginOnHost.value,
}));

import { OpencodeEngine } from "../opencode.js";
import { OpencodeServerPool, basicAuthHeader } from "../opencode-server.js";
import { cancelledRequestsNotice, SERVER_TURN_TIMING } from "../opencode-server-turn.js";
import { RESEED_PREAMBLE } from "../opencode-server-compaction.js";
import { ownStoredReplies } from "../opencode-v2-turn.js";
import { buildOpencodeViewArgs } from "../opencode-protocol.js";
import { clearOpencodeVersionCache } from "../../shared/opencode-bin-version.js";
import { isDeadSessionError } from "../../shared/rateLimit.js";
import { logger } from "../../shared/logger.js";
import { USER_STOP_INTERRUPTION_REASON } from "../../sessions/interruption-reasons.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import type { EngineResult, EngineRunOpts, ResolvedMcpConfig, StreamDelta } from "../../shared/types.js";
import { isSoftInterruptibleEngine } from "../../shared/types.js";

const FAKE_V2 = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-opencode-v2.mjs");
const TIMING_DEFAULTS = { ...SERVER_TURN_TIMING };
const MODEL = "opencode-go/deepseek-v4.1-flash";
const STOPPED_NOTICE_START = "[Hundredfold] Before this message, the user stopped the request(s) below before they were finished:";

const TOOLSET_MCP: ResolvedMcpConfig = {
  mcpServers: { hundredfold: { command: "node", args: ["/opt/hundredfold/mcp.js", "--hundredfold-toolset", "board-walk"], env: { HUNDREDFOLD_SESSION_ID: "sess-1" } } },
} as ResolvedMcpConfig;
const COMPANY_MCP: ResolvedMcpConfig = {
  mcpServers: { hundredfold: { command: "node", args: ["/opt/hundredfold/mcp.js"], env: { HUNDREDFOLD_SESSION_ID: "sess-1" } } },
} as ResolvedMcpConfig;

interface Harness {
  lifecycle: PtyLifecycleManager;
  pool: OpencodeServerPool;
  engine: OpencodeEngine;
}

let harnesses: Harness[] = [];

function harness(): Harness {
  const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
  const pool = new OpencodeServerPool(lifecycle, { limits: () => ({}), bin: () => FAKE_V2 });
  const engine = new OpencodeEngine({ mode: () => "server", servers: pool });
  const h = { lifecycle, pool, engine };
  harnesses.push(h);
  return h;
}

function runOpts(over: Partial<EngineRunOpts> = {}): EngineRunOpts {
  return { prompt: "build it", cwd: HUNDREDFOLD_HOME, sessionId: "sess-1", bin: FAKE_V2, model: MODEL, ...over };
}

interface LogEntry { at: number; method: string; path: string; body?: Record<string, any>; answered?: string[] }

/** One call to the fake's HTTP API, as the pool would make it. */
async function call<T = any>(h: Harness, route: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const server = h.pool.get("sess-1")!;
  const res = await fetch(`${server.apiUrl}${route}`, {
    method: init.method ?? "GET",
    headers: { authorization: basicAuthHeader(server.password), ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await res.text();
  let body: unknown = text;
  try { body = text ? JSON.parse(text) : undefined; } catch { /* html */ }
  return { status: res.status, body: body as T };
}

const logOf = async (h: Harness): Promise<LogEntry[]> => (await call<LogEntry[]>(h, "/test/log")).body;
const sessionMetadata = async (h: Harness, id: string): Promise<Record<string, any> | undefined> =>
  (await call(h, `/api/session/${id}`)).body.data.metadata;
const promptsOf = (log: LogEntry[]) => log.filter((e) => e.method === "POST" && /\/prompt$/.test(e.path));
const running = async (h: Harness): Promise<string[]> => Object.keys((await call(h, "/api/session/active")).body.data);

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let ok = false;
    try { ok = await check(); } catch { ok = false; }
    if (ok) return;
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function streamed(h: Harness, over: Partial<EngineRunOpts> = {}): Promise<{ result: EngineResult; deltas: StreamDelta[] }> {
  const deltas: StreamDelta[] = [];
  const result = await h.engine.run(runOpts({ ...over, onStream: (d) => deltas.push(d) }));
  return { result, deltas };
}

/** The turn is running on the server and the prompt has been delivered to it. */
async function waitDelivered(h: Harness): Promise<void> {
  await waitFor(async () => (await running(h)).length === 1);
  // The engine reads the delivery from the event stream a moment after the server sends it.
  await new Promise((r) => setTimeout(r, 200));
}

const ENV_HOOKS = ["FAKE_V2_OPERATOR_BUSY_MS", "FAKE_V2_LOG", "FAKE_V2_VERSION", "FAKE_V2_CLI_VERSION", "FAKE_V2_SERVE_FAIL", "FAKE_V2_HEARTBEAT_MS", "FAKE_V2_API_INFO_FAIL", "FAKE_V2_MCP_FAIL", "FAKE_V2_EVENT_STALL"];

beforeEach(() => {
  pluginOnHost.value = false;
  for (const name of ENV_HOOKS) delete process.env[name];
  clearOpencodeVersionCache();
  Object.assign(SERVER_TURN_TIMING, TIMING_DEFAULTS, { statusPollMs: 30_000, closeWaitMs: 2_000 });
});

afterEach(async () => {
  for (const h of harnesses) {
    h.engine.killAll();
    void h.pool.stopAll();
  }
  for (const h of harnesses) await waitFor(() => h.pool.size() === 0).catch(() => {});
  harnesses = [];
});

describe("an OpenCode 2 server in the pool", { timeout: 30_000 }, () => {
  it("keeps asking /api/info while it fails, and does not mark the host unsupported", async () => {
    process.env.FAKE_V2_API_INFO_FAIL = "4";
    const h = harness();
    const server = await h.pool.acquire("sess-1", { cwd: HUNDREDFOLD_HOME, bin: FAKE_V2, resolvedMcp: COMPANY_MCP });
    expect(server.api).toBe(2);
    expect(h.pool.unsupportedReason("local")).toBeUndefined();
    const probes = (await logOf(h)).filter((e) => e.path === "/api/info");
    expect(probes).toHaveLength(5);
  });

  it("refuses a server whose /api/info route is not there, once it has answered", async () => {
    process.env.FAKE_V2_API_INFO_FAIL = "1000:404";
    const h = harness();
    await expect(h.pool.acquire("sess-1", { cwd: HUNDREDFOLD_HOME, bin: FAKE_V2, resolvedMcp: COMPANY_MCP })).rejects.toThrow(/refused.*did not report its version on \/api\/info/);
    expect(h.pool.unsupportedReason("local")).toMatch(/did not report its version/);
  });

  it("is recognised by its web-page health answer and /api/info, and answers a turn", async () => {
    const logFile = path.join(os.tmpdir(), `fake-opencode-v2-${process.pid}-${Date.now()}.log`);
    process.env.FAKE_V2_LOG = logFile;
    try {
      const h = harness();
      const { result, deltas } = await streamed(h, { systemPrompt: "You are Ada." });
      expect(result.error).toBeUndefined();
      // The system prompt is part of the first prompt; the fake answers with what follows its last `---`.
      expect(result.result).toBe("fake:build it");
      expect(result.sessionId).toMatch(/^ses_test/);
      expect(result.numTurns).toBe(1);
      expect(result.cost).toBeCloseTo(0.01);
      expect(result.contextTokens).toBe(1200);
      expect(deltas.filter((d) => d.type === "text").map((d) => d.content)).toEqual(["fake:build it"]);

      const server = h.pool.get("sess-1")!;
      expect(server.api).toBe(2);
      // The binary was asked its version before it started, and started on the pool's port.
      const verbs = fs.readFileSync(logFile, "utf8").trim().split("\n");
      expect(verbs[0]).toBe("--version");
      expect(verbs.some((l) => l === `serve --port ${server.apiUrl.split(":").pop()} --hostname 127.0.0.1`)).toBe(true);

      const health = await call(h, "/global/health");
      expect(health.status).toBe(200);
      expect(String(health.body)).toContain("<html");
      expect((await call(h, "/api/info")).body.version).toBe("2.0.29");
      const log = await logOf(h);
      // The pool's own probes come first: health (HTML), the version on /api/info, the event stream.
      expect(log.slice(0, 3).map((e) => `${e.method} ${e.path}`)).toEqual(["GET /global/health", "GET /api/info", "GET /api/event"]);
    } finally {
      fs.rmSync(logFile, { force: true });
    }
  });

  it("refuses requests without the server's password", async () => {
    const h = harness();
    await h.pool.acquire("sess-1", { cwd: HUNDREDFOLD_HOME, bin: FAKE_V2 });
    const server = h.pool.get("sess-1")!;
    expect((await fetch(`${server.apiUrl}/api/info`)).status).toBe(401);
    h.pool.release("sess-1");
  });

  it("starts nothing for a server that exits at once", async () => {
    process.env.FAKE_V2_SERVE_FAIL = "1";
    const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
    const pool = new OpencodeServerPool(lifecycle, { limits: () => ({ startTimeoutMs: 3000 }), bin: () => FAKE_V2 });
    await expect(pool.acquire("sess-1", { cwd: HUNDREDFOLD_HOME, bin: FAKE_V2 })).rejects.toThrow(/did not start/);
    expect(pool.size()).toBe(0);
  });

  it("tolerates the event stream's heartbeat comments mid-turn", async () => {
    process.env.FAKE_V2_HEARTBEAT_MS = "100";
    const h = harness();
    const { result } = await streamed(h, { prompt: "SLOW heartbeat" });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("fake:slow");
  });
});

describe("OpencodeEngine turns on an OpenCode 2 server", { timeout: 30_000 }, () => {
  it("creates the session without the question tool and posts the prompt as a queued, Hundredfold-marked input", async () => {
    const h = harness();
    const { result } = await streamed(h);
    const log = await logOf(h);
    const create = log.find((e) => e.method === "POST" && e.path === "/api/session")!;
    expect(create.body).toEqual({
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
      permissions: [{ action: "question", resource: "*", effect: "deny" }],
    });
    const [prompt] = promptsOf(log);
    expect(prompt!.path).toBe(`/api/session/${result.sessionId}/prompt`);
    expect(prompt!.body).toEqual({
      id: expect.stringMatching(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/),
      text: "build it",
      metadata: { hundredfold: "prompt" },
      delivery: "queue",
    });
    // The server saw the event stream open before the prompt was posted.
    const order = log.map((e) => `${e.method} ${e.path}`);
    expect(order.lastIndexOf("GET /api/event")).toBeLessThan(order.indexOf(`POST /api/session/${result.sessionId}/prompt`));
  });

  it("resumes the session on the same server; the same model is not selected again, another one is", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts());
    const server = h.pool.get("sess-1")!;

    const second = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "again" }));
    expect(second.result).toBe("fake:again");
    expect(second.sessionId).toBe(first.sessionId);
    expect(h.pool.get("sess-1")).toBe(server);
    let log = await logOf(h);
    expect(log.filter((e) => e.path === "/api/session" && e.method === "POST")).toHaveLength(1);
    expect(log.filter((e) => e.path.endsWith("/model"))).toEqual([]);
    expect(h.pool.holdCount("sess-1")).toBe(0);

    const third = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "other model", model: "mock/m2" }));
    expect(third.error).toBeUndefined();
    log = await logOf(h);
    const switched = log.filter((e) => e.path === `/api/session/${first.sessionId}/model`);
    expect(switched.map((e) => e.body)).toEqual([{ model: { providerID: "mock", id: "m2" } }]);
    // Selected before the prompt that needs it.
    const order = log.map((e) => `${e.method} ${e.path}`);
    expect(order.lastIndexOf(`POST /api/session/${first.sessionId}/model`)).toBeLessThan(order.lastIndexOf(`POST /api/session/${first.sessionId}/prompt`));
    // The step ran on the new model.
    const stored = (await call(h, `/api/session/${first.sessionId}/message?limit=5&order=desc`)).body.data;
    expect(stored.find((m: any) => m.type === "assistant").model).toMatchObject({ providerID: "mock", id: "m2" });
  });

  it("reads a resumed session's history before it posts, and with nothing cancelled posts the prompt alone", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts());
    await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "again" }));
    const log = await logOf(h);
    const tail = log.slice(-4).map((e) => `${e.method} ${e.path}`);
    expect(tail.slice(0, 3).sort()).toEqual([
      "GET /api/session/active",
      `GET /api/session/${first.sessionId}`,
      `GET /api/session/${first.sessionId}/message?limit=100&order=desc`,
    ].sort());
    expect(tail[3]).toBe(`POST /api/session/${first.sessionId}/prompt`);
    expect(log.at(-1)!.body!.text).toBe("again");
    expect(log.at(-1)!.body!.metadata).toEqual({ hundredfold: "prompt" });
  });

  it("selects the agent a resumed turn names in its cliFlags", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts());
    const second = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, cliFlags: ["--agent", "x"] }));
    expect(second.error).toBeUndefined();
    const log = await logOf(h);
    expect(log.filter((e) => e.path === `/api/session/${first.sessionId}/agent`).map((e) => e.body)).toEqual([{ agent: "x" }]);
    // The session now has it, so the next turn naming it does not select it again.
    await h.engine.run(runOpts({ resumeSessionId: first.sessionId, cliFlags: ["--agent", "x"] }));
    expect((await logOf(h)).filter((e) => e.path.endsWith("/agent"))).toHaveLength(1);
  });

  it("creates a session on the agent the first turn names", async () => {
    const h = harness();
    await h.engine.run(runOpts({ cliFlags: ["--agent", "walker"] }));
    const create = (await logOf(h)).find((e) => e.method === "POST" && e.path === "/api/session")!;
    expect(create.body!.agent).toBe("walker");
  });

  it("streams a tool call and its result, and answers with the text after it", async () => {
    const h = harness();
    const { result, deltas } = await streamed(h, { prompt: "TOOL please" });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("tool done");
    expect(result.numTurns).toBe(2);
    expect(result.cost).toBeCloseTo(0.02);
    // Each step also reports how full the context window is, for the chat to follow the turn.
    expect(deltas.map((d) => d.type)).toEqual(["tool_use", "tool_result", "context", "text", "text_snapshot", "context"]);
    // The text is shown as the server writes it, then the complete text replaces it: the answer is stored once.
    expect(deltas.filter((d) => d.type === "text" || d.type === "text_snapshot").map((d) => d.content).at(-1)).toBe("tool done");
    expect(deltas.filter((d) => d.type === "context").map((d) => Number(d.content) > 0)).toEqual([true, true]);
    expect(deltas[0]).toMatchObject({ toolName: "shell", content: "shell: echo hi-from-tool" });
    expect(deltas[1]).toMatchObject({ toolName: "shell", content: "hi-from-tool\n" });
    expect(deltas[0]!.toolId).toMatch(/^call_/);
  });

  it("reads directives only from the text after the prompt's last `---`", async () => {
    const h = harness();
    const { result } = await streamed(h, { prompt: "plain", systemPrompt: "You may HANG and TOOL and FAIL at will." });
    expect(result.result).toBe("fake:plain");
  });
});

describe("stopping a turn", { timeout: 30_000 }, () => {
  it("interrupts the running execution, reports the reason, and notes the stopped prompt on the session", async () => {
    const h = harness();
    const turn = h.engine.run(runOpts({ prompt: "HANG now" }));
    await waitDelivered(h);
    h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
    const result = await turn;
    expect(result.error).toBe(USER_STOP_INTERRUPTION_REASON);
    expect(result.result).toBe("");
    expect(h.engine.isAlive("sess-1")).toBe(false);

    const log = await logOf(h);
    const id = result.sessionId!;
    expect(log.some((e) => e.method === "POST" && e.path === `/api/session/${id}/interrupt`)).toBe(true);
    // run() returned only after the note was written.
    expect(await sessionMetadata(h, id)).toEqual({ hundredfold: { stopped: ["HANG now"] } });
    expect(await running(h)).toEqual([]);
    const idle = (await call(h, `/api/session/${id}/message?limit=1&order=desc`)).body.data[0];
    expect(idle).toMatchObject({ type: "idle", outcome: "interrupted" });
  });

  it("tells the next turn what the user stopped, marks that prompt as carrying a notice, and clears the note", async () => {
    const h = harness();
    const turn = h.engine.run(runOpts({ prompt: "HANG now" }));
    await waitDelivered(h);
    h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
    const stopped = await turn;

    const next = await h.engine.run(runOpts({ resumeSessionId: stopped.sessionId, prompt: "carry on" }));
    expect(next.error).toBeUndefined();
    expect(next.result).toBe("fake:carry on");
    const log = await logOf(h);
    const prompt = promptsOf(log).at(-1)!.body!;
    expect(prompt.text.startsWith(STOPPED_NOTICE_START)).toBe(true);
    expect(prompt.text).toContain("> HANG now");
    expect(prompt.text.endsWith("\n\n---\n\ncarry on")).toBe(true);
    expect(prompt.metadata).toEqual({ hundredfold: "prompt", notice: true });
    // The notes were put in the prompt, and then removed from the session.
    expect(await sessionMetadata(h, stopped.sessionId!)).toBeUndefined();
    const patches = log.filter((e) => e.method === "PATCH");
    expect(patches.map((e) => e.body)).toEqual([{ metadata: { hundredfold: { stopped: ["HANG now"] } } }, { metadata: {} }]);

    // And the turn after that says nothing about it.
    await h.engine.run(runOpts({ resumeSessionId: stopped.sessionId, prompt: "and again" }));
    const last = promptsOf(await logOf(h)).at(-1)!.body!;
    expect(last.text).toBe("and again");
    expect(last.metadata).toEqual({ hundredfold: "prompt" });
  });

  it("does not note a stop for another reason than the user's", async () => {
    const h = harness();
    const turn = h.engine.run(runOpts({ prompt: "HANG now" }));
    await waitDelivered(h);
    h.engine.kill("sess-1", "Interrupted: gateway shutting down");
    const result = await turn;
    expect(result.error).toBe("Interrupted: gateway shutting down");
    expect(await sessionMetadata(h, result.sessionId!)).toBeUndefined();
  });

  it("takes a prompt still waiting in the inbox back out instead of interrupting the operator's execution", async () => {
    process.env.FAKE_V2_OPERATOR_BUSY_MS = "3000";
    const h = harness();
    const turn = h.engine.run(runOpts({ prompt: "queued behind the operator" }));
    await waitFor(async () => promptsOf(await logOf(h)).length === 1);
    // Posted, and the server is busy with the operator's input.
    await waitFor(async () => (await running(h)).length === 1);
    await new Promise((r) => setTimeout(r, 100));
    const promptId = promptsOf(await logOf(h))[0]!.body!.id as string;
    h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
    const result = await turn;
    expect(result.error).toBe(USER_STOP_INTERRUPTION_REASON);

    const log = await logOf(h);
    const id = result.sessionId!;
    expect(log.some((e) => e.method === "DELETE" && e.path === `/api/session/${id}/inbox/${promptId}`)).toBe(true);
    expect(log.some((e) => e.path.endsWith("/interrupt"))).toBe(false);
    // The operator's execution is still running, and nothing was noted: the prompt never started.
    expect(await running(h)).toEqual([id]);
    expect(log.some((e) => e.method === "PATCH")).toBe(false);
    expect((await call(h, `/api/session/${id}/inbox`)).body.data).toEqual([]);
  });

  it("interrupts a turn already delivered, when the operator is no longer ahead of it", async () => {
    process.env.FAKE_V2_OPERATOR_BUSY_MS = "300";
    const h = harness();
    const turn = h.engine.run(runOpts({ prompt: "HANG after the operator" }));
    // Wait until the operator's input is done and the turn's own prompt is the one running.
    await waitFor(async () => {
      const id = promptsOf(await logOf(h))[0]?.path.split("/")[3];
      if (!id) return false;
      const items = (await call(h, `/api/session/${id}/message?limit=20&order=desc`)).body.data as any[];
      return items.some((m) => m.type === "user" && m.metadata?.hundredfold === "prompt");
    });
    await new Promise((r) => setTimeout(r, 200));
    h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
    const result = await turn;
    expect(result.error).toBe(USER_STOP_INTERRUPTION_REASON);
    const log = await logOf(h);
    expect(log.some((e) => e.path.endsWith("/interrupt"))).toBe(true);
    expect(await sessionMetadata(h, result.sessionId!)).toEqual({ hundredfold: { stopped: ["HANG after the operator"] } });
  });
});

describe("a prompt queued behind the operator's own input", { timeout: 30_000 }, () => {
  it("answers with its own reply, not the operator's", async () => {
    process.env.FAKE_V2_OPERATOR_BUSY_MS = "400";
    const h = harness();
    const { result, deltas } = await streamed(h, { prompt: "my request" });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("fake:my request");
    expect(deltas.filter((d) => d.type === "text").map((d) => d.content)).toEqual(["fake:my request"]);
    expect(result.numTurns).toBe(1);

    // The operator's input did run first, in the same execution.
    const items = ((await call(h, `/api/session/${result.sessionId}/message?limit=20&order=asc`)).body.data as any[])
      .filter((m) => m.type === "user" || m.type === "assistant")
      .map((m) => (m.type === "user" ? `user:${m.text}` : `assistant:${m.content[0].text}`));
    expect(items).toEqual([
      "user:operator request",
      "assistant:operator reply",
      "user:my request",
      "assistant:fake:my request",
    ]);
    expect(await running(h)).toEqual([]);
  });
});

describe("an operator input that arrives while the turn runs", { timeout: 30_000 }, () => {
  /** A first turn, so the session and its server exist for the operator to post into. */
  async function sessionWithServer(h: Harness): Promise<string> {
    const first = await h.engine.run(runOpts({ prompt: "hello" }));
    expect(first.error).toBeUndefined();
    return first.sessionId!;
  }

  it("steered in mid-turn (the default delivery) leaves the turn its own answer", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = streamed(h, { resumeSessionId: id, prompt: "run it SLOWTOOL" });
    await waitDelivered(h);
    // As the terminal does: no delivery, which the server stores as a steer.
    await call(h, `/api/session/${id}/prompt`, { method: "POST", body: { text: "operator aside" } });
    const { result, deltas } = await turn;
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("tool done");
    expect(result.numTurns).toBe(2);
    expect(deltas.some((d) => d.type === "tool_result")).toBe(true);
    // The operator's input was delivered inside the turn's execution, between its steps.
    const items = (await call(h, `/api/session/${id}/message?limit=10&order=desc`)).body.data as any[];
    const order = [...items].reverse().map((m) => (m.type === "user" ? `user:${m.text}` : m.type));
    expect(order.slice(-5)).toEqual(["user:run it SLOWTOOL", "assistant", "user:operator aside", "assistant", "idle"]);
  });

  it("queued behind the turn is not taken for the turn's answer", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "run it SLOWTOOL" }));
    await waitDelivered(h);
    await call(h, `/api/session/${id}/prompt`, { method: "POST", body: { text: "operator next", delivery: "queue" } });
    const result = await turn;
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("tool done");
  });

  it("queued, then switched to steer while it waits, leaves the turn its own answer", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "run it SLOWTOOL" }));
    await waitDelivered(h);
    const posted = await call(h, `/api/session/${id}/prompt`, { method: "POST", body: { text: "operator aside", delivery: "queue" } });
    await call(h, `/api/session/${id}/inbox/${posted.body.data.id}`, { method: "PATCH", body: { delivery: "steer" } });
    const result = await turn;
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("tool done");
  });

  it("steered, then switched to queue while it waits, is not taken for the turn's answer", async () => {
    SERVER_TURN_TIMING.closeWaitMs = 1_000;
    const h = harness();
    const id = await sessionWithServer(h);
    // The turn's reply ends with no text, so it waits a moment for more.
    const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "NOTEXT" }));
    await waitDelivered(h);
    const posted = await call(h, `/api/session/${id}/prompt`, { method: "POST", body: { text: "operator next" } });
    await call(h, `/api/session/${id}/inbox/${posted.body.data.id}`, { method: "PATCH", body: { delivery: "queue" } });
    const result = await turn;
    expect(result.result).toBe("");
    expect(result.error).toMatch(/without a final assistant response/);
  });

  it("takes no part in the operator's own provider retries while the turn's prompt waits behind them", async () => {
    SERVER_TURN_TIMING.retryGraceMs = 200;
    const h = harness();
    const id = await sessionWithServer(h);
    // The operator's input is retrying its provider, far off, before the turn subscribes.
    await call(h, `/api/session/${id}/prompt`, { method: "POST", body: { text: "RETRYLOOP" } });
    await waitFor(async () => (await running(h)).length === 1);
    const result = await h.engine.run(runOpts({ resumeSessionId: id, prompt: "after the operator" }));
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("fake:after the operator");
    expect(result.rateLimit).toBeUndefined();
  });
});

describe("steering an input into a running turn", { timeout: 30_000 }, () => {
  const STEER = "please also look at the failing test";

  async function sessionWithServer(h: Harness): Promise<string> {
    const first = await h.engine.run(runOpts({ prompt: "hello" }));
    expect(first.error).toBeUndefined();
    return first.sessionId!;
  }

  const steerPosts = async (h: Harness) => promptsOf(await logOf(h)).filter((e) => e.body?.delivery === "steer");
  const inboxOf = async (h: Harness, id: string) => (await call(h, `/api/session/${id}/inbox`)).body.data as Array<{ id: string }>;

  it("is steered at the next step of the same execution, and the turn answers with what followed", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = streamed(h, { resumeSessionId: id, prompt: "run it SLOWTOOL" });
    await waitDelivered(h);
    expect(h.engine.canSteer("sess-1")).toBe(true);
    expect(await h.engine.steer("sess-1", STEER)).toBe("steered");
    const { result, deltas } = await turn;
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("tool done");
    expect(deltas.some((d) => d.type === "tool_result")).toBe(true);

    const posts = await steerPosts(h);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({ text: STEER, metadata: { hundredfold: "prompt" }, delivery: "steer" });
    const turnPrompt = promptsOf(await logOf(h)).find((e) => /SLOWTOOL/.test(String(e.body?.text)) && e.body?.delivery === "queue");
    expect(posts[0]!.body!.id).toMatch(/^msg_/);
    expect(posts[0]!.body!.id).not.toBe(turnPrompt!.body!.id);
    // One execution: the steered input sits between the turn's steps, and one idle closes both.
    const items = (await call(h, `/api/session/${id}/message?limit=10&order=desc`)).body.data as any[];
    const order = [...items].reverse().map((m) => (m.type === "user" ? `user:${m.text}` : m.type));
    expect(order.slice(-5)).toEqual(["user:run it SLOWTOOL", "assistant", `user:${STEER}`, "assistant", "idle"]);
    expect(h.engine.canSteer("sess-1")).toBe(false);
  });

  it("keeps the turn open for an input that arrives during its last step, and answers with the reply to it", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = streamed(h, { resumeSessionId: id, prompt: "SLOW answer" });
    await waitDelivered(h);
    // The input's own step takes a moment too, so the turn is still running when it is delivered.
    const outcome = h.engine.steer("sess-1", "late aside SLOW").then((o) => ({ o, turnStillRunning: h.engine.isAlive("sess-1") }));
    const { result } = await turn;
    // The server takes the input in right after the step it arrived in, and answers it.
    expect(await outcome).toEqual({ o: "steered", turnStillRunning: true });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("fake:slow");
    expect(result.numTurns).toBe(2);
  });

  it("does not take a steered input for someone else's queued one, even when the terminal toggles it to queue", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = streamed(h, { resumeSessionId: id, prompt: "run it SLOWTOOL" });
    await waitDelivered(h);
    const outcome = h.engine.steer("sess-1", STEER);
    await waitFor(async () => (await inboxOf(h, id)).length === 1);
    const steerId = (await inboxOf(h, id))[0]!.id;
    await call(h, `/api/session/${id}/inbox/${steerId}`, { method: "PATCH", body: { delivery: "queue" } });
    const { result } = await turn;
    expect(await outcome).toBe("steered");
    // Its delivery did not end the turn's input: the step that answered it is the turn's reply.
    expect(result.error).toBeUndefined();
    expect(result.result).toBe(`fake:${STEER}`);
  });

  it("takes an input back out of the inbox when the turn is stopped before it was delivered", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "HANG until stopped" }));
    await waitDelivered(h);
    const outcome = h.engine.steer("sess-1", STEER);
    await waitFor(async () => (await inboxOf(h, id)).length === 1);
    const steerId = (await inboxOf(h, id))[0]!.id;
    h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
    // The turn no longer takes inputs the moment it is being stopped.
    expect(h.engine.canSteer("sess-1")).toBe(false);
    expect(await h.engine.steer("sess-1", "too late")).toBe("withdrawn");
    expect((await turn).error).toBe(USER_STOP_INTERRUPTION_REASON);
    expect(await outcome).toBe("withdrawn");
    const log = await logOf(h);
    expect(log.some((e) => e.method === "DELETE" && e.path === `/api/session/${id}/inbox/${steerId}`)).toBe(true);
    expect(await inboxOf(h, id)).toEqual([]);
    // Nothing was posted for the refused one.
    expect(await steerPosts(h)).toHaveLength(1);
  });

  it("is next-turn, not withdrawn, when the turn ends and the input is no longer in the inbox", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "HANG until stopped" }));
    await waitDelivered(h);
    const outcome = h.engine.steer("sess-1", STEER);
    await waitFor(async () => (await inboxOf(h, id)).length === 1);
    const steerId = (await inboxOf(h, id))[0]!.id;
    // Taken by the server (as if delivered to something else) without the turn hearing of it.
    await call(h, `/api/session/${id}/inbox/${steerId}`, { method: "DELETE" });
    h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
    await turn;
    expect(await outcome).toBe("next-turn");
    // The engine did not try to cancel what was already gone.
    expect((await logOf(h)).filter((e) => e.method === "DELETE" && e.path.endsWith(`/inbox/${steerId}`))).toHaveLength(1);
  });

  it("is withdrawn when the server cannot be reached to take the input back, and takes no more meanwhile", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const real = globalThis.fetch;
    let armed = false;
    let reading!: () => void;
    const readingInbox = new Promise<void>((resolve) => { reading = resolve; });
    // Once the server is gone the turn's end reads the inbox; hold that read so the
    // turn is settled (its stream dead, no execution end ever seen) but has not returned.
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (armed && (init?.method ?? "GET") === "GET" && String(input).endsWith("/inbox")) {
        reading();
        await new Promise((r) => setTimeout(r, 600));
      }
      return real(input, init);
    });
    try {
      const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "HANG until stopped" }));
      await waitDelivered(h);
      const outcome = h.engine.steer("sess-1", STEER);
      await waitFor(async () => (await inboxOf(h, id)).length === 1);
      armed = true;
      process.kill(h.pool.get("sess-1")!.proc.pid!, "SIGKILL");
      await readingInbox;
      expect(h.engine.isAlive("sess-1")).toBe(false);
      expect(h.engine.canSteer("sess-1")).toBe(false);
      expect(await h.engine.steer("sess-1", "too late")).toBe("withdrawn");
      const result = await turn;
      expect(result.error).toBeTruthy();
      expect(await outcome).toBe("withdrawn");
    } finally {
      spy.mockRestore();
    }
  });

  // `holdMs` is how long the client holds the post: shorter than the stop takes (the turn is
  // stopping when it is released) or longer (the turn has ended, and the bound gave up on it).
  describe.each([
    ["is held past the turn's end after the server took it", true, 4000, "stop"],
    ["is held past the turn's end and never reaches the server", false, 4000, "stop"],
    ["is released while the turn is being stopped", false, 1500, "stop"],
    ["is held past the turn's own end (nothing stops it) and never reaches the server", false, 4000, "end"],
  ] as const)("a steer post that %s", (_name, reachesServer, holdMs, ending) => {
    it("is abandoned at the bound and taken back out: withdrawn, and nothing runs it unattended", async () => {
      SERVER_TURN_TIMING.steerWithdrawMs = 300;
      SERVER_TURN_TIMING.steerWaitMs = 200;
      const HOLD_MS = holdMs;
      const h = harness();
      const id = await sessionWithServer(h);
      const real = globalThis.fetch;
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        if (init?.method === "POST" && String(input).endsWith("/prompt") && String(init.body).includes('"steer"')) {
          // The post is held on the client: either after the server has it, or before it is sent.
          if (reachesServer) {
            const res = await real(input, init);
            await new Promise((r) => setTimeout(r, HOLD_MS));
            return res;
          }
          await new Promise((r) => setTimeout(r, HOLD_MS));
        }
        return real(input, init);
      });
      try {
        const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: ending === "stop" ? "HANG until stopped" : "SLOW answer" }));
        await waitDelivered(h);
        const outcome = h.engine.steer("sess-1", STEER);
        if (ending === "stop") {
          await new Promise((r) => setTimeout(r, 200));
          h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
          expect((await turn).error).toBe(USER_STOP_INTERRUPTION_REASON);
        } else {
          // The reply ends with the post still unanswered; the turn waits a moment, then ends.
          expect((await turn).result).toBe("fake:slow");
        }
        expect(await outcome).toBe("withdrawn");
        // Past the point the held post is released: the server never runs the input.
        await new Promise((r) => setTimeout(r, HOLD_MS));
        expect(await inboxOf(h, id)).toEqual([]);
        const items = (await call(h, `/api/session/${id}/message?limit=10&order=desc`)).body.data as any[];
        expect(items.some((m) => m.type === "user" && m.text === STEER)).toBe(false);
        expect(await running(h)).toEqual([]);
        const log = await logOf(h);
        expect((await steerPosts(h)).length).toBe(reachesServer ? 1 : 0);
        expect(log.filter((e) => e.method === "DELETE").length).toBe(reachesServer ? 1 : 0);
      } finally {
        spy.mockRestore();
      }
    });
  });

  // A delete the server answers with an error tells nothing about whether it took the input:
  // only an input found gone from the inbox was taken, anything else must still run.
  describe.each([
    ["the input is still listed", "listed", "withdrawn"],
    ["the server took the input after all", "taken", "next-turn"],
    ["the inbox cannot be read afterwards either", "unreadable", "withdrawn"],
  ] as const)("a failed delete of an undelivered steer when %s", (_name, mode, expected) => {
    it(`is ${expected}`, async () => {
      const h = harness();
      const id = await sessionWithServer(h);
      const real = globalThis.fetch;
      let deleteAnswered = false;
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const method = init?.method ?? "GET";
        if (method === "DELETE" && /\/inbox\/[^/]+$/.test(String(input))) {
          if (mode === "taken") await real(input, init);
          deleteAnswered = true;
          return new Response("boom", { status: 500 });
        }
        if (mode === "unreadable" && deleteAnswered && method === "GET" && String(input).endsWith("/inbox")) return new Response("boom", { status: 500 });
        return real(input, init);
      });
      try {
        const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "HANG until stopped" }));
        await waitDelivered(h);
        const outcome = h.engine.steer("sess-1", STEER);
        await waitFor(async () => (await inboxOf(h, id)).length === 1);
        const steerId = (await inboxOf(h, id))[0]!.id;
        h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
        expect((await turn).error).toBe(USER_STOP_INTERRUPTION_REASON);
        expect(await outcome).toBe(expected);
        expect(deleteAnswered).toBe(true);
        // The input the server still holds is left for the caller to run; nothing is replayed twice.
        spy.mockRestore();
        expect((await inboxOf(h, id)).map((item) => item.id)).toEqual(mode === "taken" ? [] : [steerId]);
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("catches a steer whose post lands after the turn's execution ended: delivered, and answered within the turn", async () => {
    SERVER_TURN_TIMING.steerWaitMs = 1500;
    const h = harness();
    const id = await sessionWithServer(h);
    const real = globalThis.fetch;
    // The post is held on the client until the turn's own execution has ended (its step takes 2 s).
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/prompt") && String(init.body).includes('"steer"')) {
        await new Promise((r) => setTimeout(r, 2400));
      }
      return real(input, init);
    });
    try {
      const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "SLOW answer" }));
      await waitDelivered(h);
      const outcome = h.engine.steer("sess-1", STEER);
      const result = await turn;
      expect(result.error).toBeUndefined();
      expect(await outcome).toBe("steered");
      // The steer's own reply is the turn's, and the server has nothing left running unwatched.
      expect(result.result).toBe(`fake:${STEER}`);
      expect(await running(h)).toEqual([]);
      expect((await steerPosts(h))).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("stays open for a last-step steer's answer when its step starts only after the wait for the steer would have expired", async () => {
    SERVER_TURN_TIMING.steerWaitMs = 300;
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "SLOW answer" }));
    await waitDelivered(h);
    // Delivered right after the first step (2 s); its own step starts 1.2 s later, well past the 300 ms wait.
    const outcome = h.engine.steer("sess-1", "late aside LATESTART");
    const result = await turn;
    expect(await outcome).toBe("steered");
    // The turn did not end with the wait for delivery: nothing is still running when it returns.
    expect(await running(h)).toEqual([]);
    expect(result.result).toBe("fake:latestart");
    expect(result.numTurns).toBe(2);
  });

  it("does not hold a finished turn open for a steer whose post failed and is being taken back", async () => {
    SERVER_TURN_TIMING.steerWaitMs = 2500;
    const h = harness();
    const id = await sessionWithServer(h);
    const real = globalThis.fetch;
    let held = false;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/prompt") && String(init.body).includes('"steer"')) {
        return new Response("boom", { status: 500 });
      }
      // The take-back's read of the inbox is slow, so the entry is still there when the reply ends (2 s in).
      if (!held && (init?.method ?? "GET") === "GET" && String(input).endsWith("/inbox")) {
        held = true;
        await new Promise((r) => setTimeout(r, 2300));
      }
      return real(input, init);
    });
    try {
      const startedAt = Date.now();
      const turn = h.engine.run(runOpts({ resumeSessionId: id, prompt: "SLOW answer" }));
      await waitDelivered(h);
      const outcome = h.engine.steer("sess-1", STEER);
      const result = await turn;
      // Nothing was coming for it: the turn ended with its reply, not after the 2.5 s wait for a steer.
      expect(Date.now() - startedAt).toBeLessThan(3300);
      expect(result.result).toBe("fake:slow");
      expect(await outcome).toBe("withdrawn");
    } finally {
      spy.mockRestore();
    }
  });

  it("is withdrawn when the post fails, and the turn goes on unaffected", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const real = globalThis.fetch;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/prompt") && String(init.body).includes('"steer"')) {
        return new Response("boom", { status: 500 });
      }
      return real(input, init);
    });
    try {
      const turn = streamed(h, { resumeSessionId: id, prompt: "run it SLOWTOOL" });
      await waitDelivered(h);
      expect(await h.engine.steer("sess-1", STEER)).toBe("withdrawn");
      const { result } = await turn;
      expect(result.error).toBeUndefined();
      expect(result.result).toBe("tool done");
      expect(await inboxOf(h, id)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("cannot be steered with no turn, before its own prompt is delivered, once it ended or while it is stopped", async () => {
    process.env.FAKE_V2_OPERATOR_BUSY_MS = "1200";
    const h = harness();
    expect(h.engine.canSteer("sess-1")).toBe(false);
    expect(await h.engine.steer("sess-1", STEER)).toBe("withdrawn");

    const turn = h.engine.run(runOpts({ prompt: "HANG after the operator" }));
    await waitFor(async () => promptsOf(await logOf(h)).length === 1);
    // Posted, and waiting behind the operator's own input: nothing of the turn runs yet.
    await waitFor(async () => (await running(h)).length === 1);
    expect(h.engine.canSteer("sess-1")).toBe(false);
    expect(await h.engine.steer("sess-1", STEER)).toBe("withdrawn");
    expect(await steerPosts(h)).toHaveLength(0);
    // Once the operator's input is done and the prompt delivered, it can.
    await waitFor(() => h.engine.canSteer("sess-1"));
    h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
    await turn;
    expect(h.engine.canSteer("sess-1")).toBe(false);
    expect(await h.engine.steer("sess-1", STEER)).toBe("withdrawn");
  });
});

describe("what a turn answers to the server's questions", { timeout: 30_000 }, () => {
  it("grants a permission its own step asks for, once", async () => {
    const h = harness();
    const { result } = await streamed(h, { prompt: "PERMISSION please" });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("permission:once");
    const reply = (await logOf(h)).find((e) => /\/permission\/per_[^/]+\/reply$/.test(e.path))!;
    expect(reply.method).toBe("POST");
    expect(reply.body).toEqual({ decision: "once" });
  });

  it("dismisses a question form its own step raised", async () => {
    const h = harness();
    const { result } = await streamed(h, { prompt: "QUESTION please" });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("question:dismissed");
    const dismissed = (await logOf(h)).find((e) => e.method === "DELETE" && /\/form\/frm_/.test(e.path));
    expect(dismissed).toBeDefined();
  });
});

describe("a turn that goes wrong", { timeout: 40_000 }, () => {
  it("names the provider error of a failed execution, and is not mistaken for a dead session", async () => {
    const h = harness();
    const { result } = await streamed(h, { prompt: "FAIL please" });
    expect(result.result).toBe("");
    expect(result.error).toContain("provider.invalid-request");
    expect(result.error).toContain("malformed request body (HTTP 400)");
    expect(result.rateLimit).toBeUndefined();
    // The conversation exists: one turn, so a resume id is kept.
    expect(result.numTurns).toBe(1);
    expect(isDeadSessionError(result)).toBe(false);
    expect(result.sessionId).toMatch(/^ses_test/);
  });

  it("waits out a provider retry that is due soon, and answers", async () => {
    const h = harness();
    const { result } = await streamed(h, { prompt: "RETRY please" });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("fake:retried");
    expect(result.numTurns).toBe(1);
  });

  describe("a host whose opencode has a model-fallback plugin", () => {
    const NOTICE = "Answered by mock/other through the host's opencode fallback plugin, not the gateway's chain. Run `hundredfold doctor` to remove it.";

    it("says so when a step ran on another model than the turn asked for, and does not treat it as a limit or a hop", async () => {
      pluginOnHost.value = true;
      vi.mocked(logger.warn).mockClear();
      const h = harness();
      const { result } = await streamed(h, { prompt: "OTHERMODEL please" });
      expect(result.error).toBeUndefined();
      expect(result.result).toBe("fake:othermodel");
      expect(result.rateLimit).toBeUndefined();
      expect(result.notices).toEqual([NOTICE]);
      const warned = vi.mocked(logger.warn).mock.calls.map((c) => String(c[0])).filter((m) => m.includes("fallback plugin switched models"));
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain(`ran on mock/other, not the requested ${MODEL}`);
    });

    it("does not read a blank answer as the plugin on 2.x, which never aborts a turn: a plain error, no usage limit", async () => {
      pluginOnHost.value = true;
      const h = harness();
      const { result } = await streamed(h, { prompt: "NOTEXT" });
      expect(result.error).toMatch(/without a final assistant response/);
      expect(result.error).not.toContain("model-fallback plugin");
      expect(result.rateLimit).toBeUndefined();
    });

    it("says nothing when the turn ran on the model it asked for", async () => {
      pluginOnHost.value = true;
      const h = harness();
      const { result } = await streamed(h, { prompt: "build it" });
      expect(result.result).toContain("fake:");
      expect(result.notices).toBeUndefined();
    });

    it("says nothing on a host without the plugin", async () => {
      const h = harness();
      const { result } = await streamed(h, { prompt: "OTHERMODEL please" });
      expect(result.result).toBe("fake:othermodel");
      expect(result.notices).toBeUndefined();
    });
  });

  it("ends a turn whose provider retry is far off after the grace window, with the reset time", async () => {
    SERVER_TURN_TIMING.retryGraceMs = 300;
    const h = harness();
    const before = Date.now();
    const { result } = await streamed(h, { prompt: "RETRYFAR please" });
    expect(result.result).toBe("");
    expect(result.error).toMatch(/mock 429; opencode would not retry it for 60 min/);
    expect(result.rateLimit?.status).toBe("rejected");
    const resetsAt = result.rateLimit!.resetsAt!;
    expect(resetsAt * 1000).toBeGreaterThan(before + 3_500_000);
    expect(resetsAt * 1000).toBeLessThan(Date.now() + 3_700_000);
    // The conversation exists; the abandoned turn is stopped on the server.
    expect(result.numTurns).toBe(1);
    expect((await logOf(h)).some((e) => e.path.endsWith("/interrupt"))).toBe(true);
    await waitFor(async () => (await running(h)).length === 0);
  });

  it("lets a new attempt after a far-off retry run past the retry grace, and answers", async () => {
    SERVER_TURN_TIMING.retryGraceMs = 300;
    const h = harness();
    const result = await h.engine.run(runOpts({ prompt: "RETRYSLOW" }));
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("fake:retryslow");
    expect(result.rateLimit).toBeUndefined();
  });

  it("reports a prompt the session never ran, and takes it back out of the inbox", async () => {
    SERVER_TURN_TIMING.closeWaitMs = 300;
    process.env.FAKE_V2_OPERATOR_BUSY_MS = "5000";
    const h = harness();
    const turn = h.engine.run(runOpts({ prompt: "never runs" }));
    await waitFor(async () => promptsOf(await logOf(h)).length === 1);
    await waitFor(async () => (await running(h)).length === 1);
    const id = promptsOf(await logOf(h))[0]!.path.split("/")[3]!;
    const promptId = promptsOf(await logOf(h))[0]!.body!.id as string;
    // The operator stops their own input: the execution ends interrupted, and
    // the turn's prompt is left in the inbox with nothing running.
    await call(h, `/api/session/${id}/interrupt`, { method: "POST" });
    const result = await turn;
    expect(result.error).toMatch(/without running this turn's prompt/);
    const log = await logOf(h);
    expect(log.some((e) => e.method === "DELETE" && e.path === `/api/session/${id}/inbox/${promptId}`)).toBe(true);
    expect((await call(h, `/api/session/${id}/inbox`)).body.data).toEqual([]);
  });

  it("recovers a turn the stream never ended through the status poll, and reports the drift", async () => {
    SERVER_TURN_TIMING.statusPollMs = 100;
    const h = harness();
    const { result, deltas } = await streamed(h, { prompt: "NOIDLE please" });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("fake:noidle");
    // The stored reply's step accounting arrives with the recovery.
    expect(result.numTurns).toBe(1);
    // Streamed once, not again from the store.
    expect(deltas.filter((d) => d.type === "text")).toHaveLength(1);
    expect(h.pool.unsupportedReason("local")).toMatch(/API drift: the turn ended without the stream saying so/);
  });

  it("fails a turn whose event stream closes mid-turn, keeping the conversation", async () => {
    const h = harness();
    const { result } = await streamed(h, { prompt: "DROPSTREAM please" });
    expect(result.result).toBe("");
    expect(result.error).toContain("closed the event stream mid-turn");
    expect(result.numTurns).toBe(1);
    expect(isDeadSessionError(result)).toBe(false);
  });

  it("fails a resume of a session the server does not have, with zero turns (a dead session)", async () => {
    const h = harness();
    const result = await h.engine.run(runOpts({ resumeSessionId: "ses_test_missing" }));
    expect(result.error).toMatch(/404.*SessionNotFoundError/);
    expect(result.result).toBe("");
    expect(result.numTurns ?? 0).toBe(0);
    expect(isDeadSessionError(result)).toBe(true);
    expect(promptsOf(await logOf(h))).toEqual([]);
  });
});

describe("requests the operator cancelled in the session", { timeout: 30_000 }, () => {
  /** An operator prompt posted straight to the server and interrupted: what a
   *  Stop in opencode's own terminal leaves behind. */
  async function operatorCancelled(h: Harness, text: string): Promise<string> {
    const server = await h.pool.acquire("sess-1", { cwd: HUNDREDFOLD_HOME, bin: FAKE_V2 });
    h.pool.release("sess-1");
    expect(server.api).toBe(2);
    const created = await call(h, "/api/session", { method: "POST", body: { model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } } });
    const id = created.body.data.id as string;
    await call(h, `/api/session/${id}/prompt`, { method: "POST", body: { text, delivery: "steer" } });
    await waitFor(async () => (await running(h)).includes(id));
    await call(h, `/api/session/${id}/interrupt`, { method: "POST" });
    await waitFor(async () => (await running(h)).length === 0);
    return id;
  }

  it("is told to the model in the next Hundredfold turn's prompt, which then carries a notice", async () => {
    const h = harness();
    const id = await operatorCancelled(h, "HANG while I think");
    const { result } = await streamed(h, { resumeSessionId: id, prompt: "what next" });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("fake:what next");
    const prompt = promptsOf(await logOf(h)).at(-1)!.body!;
    expect(prompt.text).toBe(`${cancelledRequestsNotice(["HANG while I think"])}\n\n---\n\nwhat next`);
    expect(prompt.metadata).toEqual({ hundredfold: "prompt", notice: true });
  });

  it("is told once: the next turn finds the history ended by an answered execution", async () => {
    const h = harness();
    const id = await operatorCancelled(h, "HANG while I think");
    await h.engine.run(runOpts({ resumeSessionId: id, prompt: "what next" }));
    await h.engine.run(runOpts({ resumeSessionId: id, prompt: "and then" }));
    const prompt = promptsOf(await logOf(h)).at(-1)!.body!;
    expect(prompt.text).toBe("and then");
    expect(prompt.metadata).toEqual({ hundredfold: "prompt" });
  });
});

describe("opencode's own compaction during a turn on an OpenCode 2 server", { timeout: 30_000 }, () => {
  it("notes the system-prompt re-seed once the turn ends, and has the next prompt send it once", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts({ systemPrompt: "You are Ada." }));
    expect(await sessionMetadata(h, first.sessionId!)).toBeUndefined();

    const compacting = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "NATIVECOMPACT now", systemPrompt: "You are Ada." }));
    expect(compacting.error).toBeUndefined();
    expect(compacting.result).toBe("fake:nativecompact");
    expect(compacting.notices).toBeUndefined();
    // The prompt in flight was delivered before the compaction, so it cannot carry the system prompt: the next one does.
    expect(promptsOf(await logOf(h)).at(-1)!.body!.text).not.toContain("You are Ada.");
    expect(await sessionMetadata(h, first.sessionId!)).toEqual({ hundredfold: { reseed: true } });

    const next = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "after the compaction", systemPrompt: "You are Ada." }));
    expect(next.result).toBe("fake:after the compaction");
    const prompt = promptsOf(await logOf(h)).at(-1)!.body!;
    expect(prompt.text).toBe(`${RESEED_PREAMBLE}\n\nYou are Ada.\n\n---\n\nafter the compaction`);
    expect(await sessionMetadata(h, first.sessionId!)).toBeUndefined();

    // Not again: a turn that did not compact sends the prompt as it is.
    await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "and once more", systemPrompt: "You are Ada." }));
    expect(promptsOf(await logOf(h)).at(-1)!.body!.text).toBe("and once more");
    expect(await sessionMetadata(h, first.sessionId!)).toBeUndefined();
  });

  it("notes nothing for a turn that did not compact, or for a session with no system prompt", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts({ systemPrompt: "You are Ada." }));
    await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "a plain turn", systemPrompt: "You are Ada." }));
    expect(await sessionMetadata(h, first.sessionId!)).toBeUndefined();

    const bare = await h.engine.run(runOpts({ sessionId: "sess-bare" }));
    const result = await h.engine.run(runOpts({ sessionId: "sess-bare", resumeSessionId: bare.sessionId, prompt: "NATIVECOMPACT now" }));
    expect(result.error).toBeUndefined();
    expect(await sessionMetadata(h, bare.sessionId!)).toBeUndefined();
  });

  it("tries the note again when the server refuses it once, and tells the session when it cannot be written", async () => {
    for (const [refused, notices] of [["1", undefined], ["100", [expect.stringContaining("operating instructions could not be put back")]]] as const) {
      process.env.FAKE_V2_METADATA_FAIL = refused;
      try {
        const h = harness();
        const first = await h.engine.run(runOpts({ systemPrompt: "You are Ada." }));
        const result = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "NATIVECOMPACT now", systemPrompt: "You are Ada." }));
        expect(result.error).toBeUndefined();
        expect(result.result).toBe("fake:nativecompact");
        expect(result.notices).toEqual(notices);
        if (!notices) expect(await sessionMetadata(h, first.sessionId!)).toEqual({ hundredfold: { reseed: true } });
      } finally {
        delete process.env.FAKE_V2_METADATA_FAIL;
      }
    }
  });
});

describe("/compact on an OpenCode 2 server", { timeout: 30_000 }, () => {
  it("compacts through the server, notes the system-prompt re-seed, and has the next turn send it", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts({ systemPrompt: "You are Ada." }));
    const result = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "/compact", systemPrompt: "You are Ada." }));
    expect(result.error).toBeUndefined();
    expect(result.sessionId).toBe(first.sessionId);
    expect(result.numTurns).toBe(1);
    expect(result.compaction?.preTokens).toBe(1200);
    expect(result.cost).toBeCloseTo(0.01);
    expect(await sessionMetadata(h, first.sessionId!)).toEqual({ hundredfold: { reseed: true } });

    // The compaction was queued, and its outcome awaited, over the event stream.
    const log = await logOf(h);
    const queued = log.find((e) => e.path === `/api/session/${first.sessionId}/compact`)!;
    expect(queued).toMatchObject({ method: "POST", body: { delivery: "queue" } });
    const stored = (await call(h, `/api/session/${first.sessionId}/message?limit=5&order=desc`)).body.data as any[];
    expect(stored.find((m) => m.type === "compaction")).toMatchObject({ status: "completed" });

    const next = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "after compaction", systemPrompt: "You are Ada." }));
    expect(next.result).toBe("fake:after compaction");
    const prompt = promptsOf(await logOf(h)).at(-1)!.body!;
    expect(prompt.text).toBe(`${RESEED_PREAMBLE}\n\nYou are Ada.\n\n---\n\nafter compaction`);
    expect(prompt.metadata).toEqual({ hundredfold: "prompt", notice: true });
    expect(await sessionMetadata(h, first.sessionId!)).toBeUndefined();
  });

  it("tries the re-seed note again when the server refuses it once", async () => {
    process.env.FAKE_V2_METADATA_FAIL = "1";
    try {
      const h = harness();
      const first = await h.engine.run(runOpts({ systemPrompt: "You are Ada." }));
      const result = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "/compact", systemPrompt: "You are Ada." }));
      expect(result.error).toBeUndefined();
      expect(result.notices).toBeUndefined();
      expect(await sessionMetadata(h, first.sessionId!)).toEqual({ hundredfold: { reseed: true } });
    } finally {
      delete process.env.FAKE_V2_METADATA_FAIL;
    }
  });

  it("keeps the compaction and tells the session when the re-seed note cannot be written", async () => {
    process.env.FAKE_V2_METADATA_FAIL = "100";
    try {
      const h = harness();
      const first = await h.engine.run(runOpts({ systemPrompt: "You are Ada." }));
      const result = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "/compact", systemPrompt: "You are Ada." }));
      expect(result.error).toBeUndefined();
      expect(result.compaction?.preTokens).toBe(1200);
      expect(result.notices).toEqual([expect.stringContaining("operating instructions could not be put back")]);
    } finally {
      delete process.env.FAKE_V2_METADATA_FAIL;
    }
  });

  it("keeps a re-seed a turn without a system prompt could not send, for the next turn that can", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts({ systemPrompt: "You are Ada." }));
    await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "/compact", systemPrompt: "You are Ada." }));
    const bare = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "no system prompt" }));
    expect(bare.result).toBe("fake:no system prompt");
    expect(promptsOf(await logOf(h)).at(-1)!.body!.text).toBe("no system prompt");
    expect(await sessionMetadata(h, first.sessionId!)).toEqual({ hundredfold: { reseed: true } });

    await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "with it", systemPrompt: "You are Ada." }));
    expect(promptsOf(await logOf(h)).at(-1)!.body!.text).toBe(`${RESEED_PREAMBLE}\n\nYou are Ada.\n\n---\n\nwith it`);
    expect(await sessionMetadata(h, first.sessionId!)).toBeUndefined();
  });

  it("notes no re-seed when the turn has no system prompt", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts());
    const result = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "/compact" }));
    expect(result.error).toBeUndefined();
    expect(await sessionMetadata(h, first.sessionId!)).toBeUndefined();
  });

  it("switches to the turn's model before compacting, as a turn does", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts());
    await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "/compact", model: "mock/m2" }));
    const log = await logOf(h);
    const order = log.map((e) => `${e.method} ${e.path}`);
    expect(order.lastIndexOf(`POST /api/session/${first.sessionId}/model`)).toBeLessThan(order.lastIndexOf(`POST /api/session/${first.sessionId}/compact`));
  });

  it("fails with the server's reason when the compaction fails, keeping the conversation", async () => {
    const h = harness();
    const first = await h.engine.run(runOpts({ prompt: "hello FAILCOMPACT" }));
    expect(first.result).toBe("fake:hello FAILCOMPACT");
    const result = await h.engine.run(runOpts({ resumeSessionId: first.sessionId, prompt: "/compact", systemPrompt: "You are Ada." }));
    expect(result.error).toBe("opencode compaction failed: Compaction summary did not match the required template");
    expect(result.numTurns).toBe(1);
    expect(result.compaction).toBeUndefined();
    expect(isDeadSessionError(result)).toBe(false);
    // A failed compaction summarized nothing away: no re-seed is due.
    expect(await sessionMetadata(h, first.sessionId!)).toBeUndefined();
    const stored = (await call(h, `/api/session/${first.sessionId}/message?limit=5&order=desc`)).body.data as any[];
    expect(stored.find((m) => m.type === "compaction")).toMatchObject({ status: "failed" });
  });

  it("fails a compaction of a session the server does not have, with no turns", async () => {
    const h = harness();
    await h.pool.acquire("sess-1", { cwd: HUNDREDFOLD_HOME, bin: FAKE_V2 });
    h.pool.release("sess-1");
    const result = await h.engine.run(runOpts({ resumeSessionId: "ses_test_missing", prompt: "/compact" }));
    expect(result.error).toMatch(/opencode compaction failed:.*404/);
    expect(result.numTurns ?? 0).toBe(0);
  });
});

describe("the config staged for an OpenCode 2 server", { timeout: 30_000 }, () => {
  it("is in OpenCode 2's own shape, with the confined agent as permission rules", async () => {
    const h = harness();
    const { result } = await streamed(h, { resolvedMcp: TOOLSET_MCP });
    expect(result.error).toBeUndefined();
    const server = h.pool.get("sess-1")!;
    expect(server.stagedApi).toBe(2);

    const info = (await call(h, "/test/info")).body;
    // What the fake itself read at start, from the file the pool pointed OPENCODE_CONFIG at.
    const config = info.config;
    expect(config.mcp.servers.hundredfold).toMatchObject({ type: "local", command: ["node", "/opt/hundredfold/mcp.js", "--hundredfold-toolset", "board-walk"], codemode: false });
    expect(config.mcp.servers.hundredfold).not.toHaveProperty("enabled");
    expect(config.mcp).not.toHaveProperty("hundredfold");
    const rules = config.agents["hundredfold-walk"].permissions as Array<{ action: string; resource: string; effect: string }>;
    expect(Array.isArray(rules)).toBe(true);
    expect(rules[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
    expect(rules.some((r) => r.effect === "allow" && r.action.startsWith("hundredfold_"))).toBe(true);
    expect(config).not.toHaveProperty("agent");

    // And it is the file the handle names.
    const handle = server.configHandle!;
    expect(handle.staged).toBe(true);
    if (handle.staged) expect(JSON.parse(fs.readFileSync(handle.configPath, "utf8"))).toEqual(config);
  });

  it("has no confined agent for a company toolset session", async () => {
    const h = harness();
    await streamed(h, { resolvedMcp: COMPANY_MCP });
    const config = (await call(h, "/test/info")).body.config;
    expect(config.mcp.servers.hundredfold.codemode).toBe(false);
    expect(config).not.toHaveProperty("agents");
  });

  it("waits for the MCP servers to connect before the first prompt is posted", async () => {
    const h = harness();
    const { result } = await streamed(h, { resolvedMcp: COMPANY_MCP });
    expect(result.error).toBeUndefined();
    const log = await logOf(h);
    const mcp = log.filter((e) => e.path === "/api/mcp");
    // Nothing listed the first time (opencode connects lazily), connected after.
    expect(mcp.length).toBeGreaterThanOrEqual(2);
    expect(mcp[0]!.answered).toEqual([]);
    expect(mcp.at(-1)!.answered).toEqual(["hundredfold:connected"]);
    const order = log.map((e) => e.path);
    const lastMcp = order.lastIndexOf("/api/mcp");
    const create = order.indexOf("/api/session");
    expect(lastMcp).toBeLessThan(create);
    const promptAt = log.findIndex((e) => /\/prompt$/.test(e.path));
    expect(lastMcp).toBeLessThan(promptAt);
    // And it let them settle: the server is not used the moment they report connected.
    expect(log[promptAt]!.at - log[lastMcp]!.at).toBeGreaterThanOrEqual(900);
    expect(h.pool.get("sess-1")!.ready).toBe(true);
  });

  it("refuses a server none of whose MCP servers connected, rather than handing it a turn", async () => {
    process.env.FAKE_V2_MCP_FAIL = "1";
    const h = harness();
    await expect(h.pool.acquire("sess-1", { cwd: HUNDREDFOLD_HOME, bin: FAKE_V2, resolvedMcp: COMPANY_MCP })).rejects.toThrow(
      /did not start: none of its MCP servers connected \(hundredfold\)/,
    );
    expect(h.pool.size()).toBe(0);
  });

  // The fake has no `run` verb, so the plain-run fallback shows as its refusal.
  it("falls back to a plain run, posting nothing, when the server's event stream does not connect", async () => {
    process.env.FAKE_V2_EVENT_STALL = "1";
    SERVER_TURN_TIMING.connectMs = 300;
    const h = harness();
    const result = await h.engine.run(runOpts());
    expect(result.error).toMatch(/unsupported verb run/);
    expect(h.pool.size()).toBe(0);
  });

  it("does not ask about MCP servers when none are staged", async () => {
    const h = harness();
    await streamed(h);
    expect((await logOf(h)).some((e) => e.path === "/api/mcp")).toBe(false);
    expect((await call(h, "/test/info")).body.config).toMatchObject({ mcp: { servers: {} }, plugins: [expect.stringMatching(/\/assets\/opencode\/command-policy\/v2$/)] });
  });
});

describe("the command ceiling on an OpenCode 2 server", { timeout: 30_000 }, () => {
  it("is passed to the server, with the plugin that enforces it listed in its config", async () => {
    const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
    const pool = new OpencodeServerPool(lifecycle, { limits: () => ({}), bin: () => FAKE_V2, commandTimeoutMs: () => 5000 });
    const h = { lifecycle, pool, engine: new OpencodeEngine({ mode: () => "server", servers: pool }) };
    harnesses.push(h);
    const { result } = await streamed(h);
    expect(result.error).toBeUndefined();
    const info = (await call(h, "/test/info")).body;
    expect(info.commandTimeoutMs).toBe("5000");
    expect(info.config.plugins).toEqual([
      expect.stringMatching(/^file:\/.*\/assets\/opencode\/command-timeout\/v2$/),
      expect.stringMatching(/^file:\/.*\/assets\/opencode\/command-policy\/v2$/),
    ]);
  });

  it("is off when not configured: no timeout plugin, nothing in the environment", async () => {
    const h = harness();
    await streamed(h);
    const info = (await call(h, "/test/info")).body;
    expect(info.commandTimeoutMs).toBeNull();
    expect(info.config.plugins).toEqual([expect.stringMatching(/\/assets\/opencode\/command-policy\/v2$/)]);
  });
});

describe("a server whose API is not the one its config was staged for", { timeout: 30_000 }, () => {
  it("is stopped and started again with the config in the shape of the API it speaks", async () => {
    // `--version` cannot be read, so the binary counts as 1.x, but its server speaks 2.x.
    process.env.FAKE_V2_CLI_VERSION = "none";
    const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fake-v2-log-")), "verbs.log");
    process.env.FAKE_V2_LOG = log;
    const h = harness();
    const { result } = await streamed(h, { resolvedMcp: COMPANY_MCP });
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("fake:build it");
    const serves = fs.readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("serve"));
    expect(serves).toHaveLength(2);
    const server = h.pool.get("sess-1")!;
    expect(server.api).toBe(2);
    expect(server.stagedApi).toBe(2);
    expect((await call(h, "/test/info")).body.config.mcp.servers.hundredfold).toMatchObject({ codemode: false });
  });
});

describe("the terminal view of an OpenCode 2 session", () => {
  it("attaches with --server, naming the session; 1.x keeps attach", () => {
    expect(buildOpencodeViewArgs("http://127.0.0.1:4321", "ses_test0001", 2)).toEqual(["--server", "http://127.0.0.1:4321", "-s", "ses_test0001"]);
    expect(buildOpencodeViewArgs("http://127.0.0.1:4321", undefined, 2)).toEqual(["--server", "http://127.0.0.1:4321"]);
    expect(buildOpencodeViewArgs("http://127.0.0.1:4321", "ses_test0001", 1)).toEqual(["attach", "http://127.0.0.1:4321", "-s", "ses_test0001"]);
    expect(buildOpencodeViewArgs("http://127.0.0.1:4321", "ses_test0001")).toEqual(["attach", "http://127.0.0.1:4321", "-s", "ses_test0001"]);
  });

  it("is given the argv for the API the pool found the server to speak", async () => {
    const h = harness();
    await streamed(h);
    const server = h.pool.get("sess-1")!;
    expect(buildOpencodeViewArgs(server.hostUrl, "ses_test0001", server.api)).toEqual(["--server", server.hostUrl, "-s", "ses_test0001"]);
  });
});

describe("the tool call a running turn is waiting on (foregroundWork)", { timeout: 30_000 }, () => {
  async function sessionWithServer(h: Harness): Promise<string> {
    const first = await h.engine.run(runOpts({ prompt: "hello" }));
    expect(first.error).toBeUndefined();
    return first.sessionId!;
  }

  it("is null with no turn, and for a session the engine does not know", async () => {
    const h = harness();
    expect(h.engine.foregroundWork("sess-none")).toBeNull();
    await sessionWithServer(h);
    expect(h.engine.foregroundWork("sess-1")).toBeNull();
  });

  it("names the tool from when it starts executing until its result, with its start time and description", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const before = Date.now();
    const turn = streamed(h, { resumeSessionId: id, prompt: "run it SLOWTOOL" });
    await waitDelivered(h);
    let work = h.engine.foregroundWork("sess-1");
    await waitFor(() => (work = h.engine.foregroundWork("sess-1")) !== null);
    // Nothing is ever backgrounded on this engine: the hub steers.
    expect(work).toMatchObject({ tool: "shell", description: "echo", backgroundable: false });
    expect(work!.startedAt).toBeGreaterThanOrEqual(before);
    expect(work!.startedAt).toBeLessThanOrEqual(Date.now());
    // The tool takes 1.5 s: it is still the same call a moment later, with the same start.
    await new Promise((r) => setTimeout(r, 300));
    expect(h.engine.foregroundWork("sess-1")).toEqual(work);
    // Its result ends it, while the turn goes on to its answer.
    await waitFor(() => h.engine.foregroundWork("sess-1") === null);
    const { result } = await turn;
    expect(result.result).toBe("tool done");
    expect(h.engine.foregroundWork("sess-1")).toBeNull();
  });

  it("is null for a turn that only writes text, however long its step takes", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = streamed(h, { resumeSessionId: id, prompt: "SLOW answer" });
    await waitDelivered(h);
    const seen: Array<unknown> = [];
    const poll = setInterval(() => seen.push(h.engine.foregroundWork("sess-1")), 50);
    await turn;
    clearInterval(poll);
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.every((w) => w === null)).toBe(true);
  });

  it("is null as soon as the turn is being stopped, with its tool still unfinished", async () => {
    const h = harness();
    const id = await sessionWithServer(h);
    const turn = streamed(h, { resumeSessionId: id, prompt: "run it SLOWTOOL" });
    await waitDelivered(h);
    await waitFor(() => h.engine.foregroundWork("sess-1") !== null);
    h.engine.kill("sess-1", USER_STOP_INTERRUPTION_REASON);
    expect(h.engine.foregroundWork("sess-1")).toBeNull();
    await turn;
    expect(h.engine.foregroundWork("sess-1")).toBeNull();
  });

  it("is not a soft-interruptible engine: it offers foregroundWork as a plain method", () => {
    const h = harness();
    expect(isSoftInterruptibleEngine(h.engine)).toBe(false);
    expect(typeof h.engine.foregroundWork).toBe("function");
  });
});

describe("the replies of a turn that had an input steered into it", () => {
  const assistant = (id: string) => ({ id, type: "assistant" });
  const user = (id: string) => ({ id, type: "user" });

  it("run on past the steered input, and stop at someone else's", () => {
    const newestFirst = [assistant("a4"), user("operator"), assistant("a3"), user("steered"), assistant("a2"), assistant("a1"), user("prompt")];
    expect(ownStoredReplies(newestFirst, "prompt").map((m) => m.id)).toEqual(["a1", "a2"]);
    expect(ownStoredReplies(newestFirst, "prompt", new Set(["steered"])).map((m) => m.id)).toEqual(["a1", "a2", "a3"]);
  });
});
