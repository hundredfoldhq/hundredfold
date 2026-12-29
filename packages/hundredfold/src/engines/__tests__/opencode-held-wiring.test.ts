import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What opencode is given for a held session, through the engine's own `run` and the server pool, against a stand-in for
 * the opencode 2 server (fixtures/fake-opencode-v2.mjs): the message is posted only once the session is read back as held
 * to the gateway's tools, a call outside them ends the turn, nothing a person wrote is quoted back, the server has a home
 * and configuration of its own and loads no plugin, and nothing but the gateway's own turn is run on it. Each is one line
 * of the engine, so each has a test that fails without it.
 */

vi.mock("../../shared/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { createUser } from "../../accounts/users.js";
import { initDb } from "../../shared/db.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import { createSession, deleteSession } from "../../sessions/registry.js";
import { OpencodeEngine } from "../opencode.js";
import { OpencodeServerPool, basicAuthHeader, serverFingerprint } from "../opencode-server.js";
import { HELD_TIMING } from "../opencode-held.js";
import { SERVER_TURN_TIMING } from "../opencode-server-turn.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { clearOpencodeVersionCache } from "../../shared/opencode-bin-version.js";
import { HELD_OPENCODE_FLAGS } from "../../sessions/held/flags.js";
import { heldMessage } from "../../sessions/held/line.js";
import { ensureHeldFolder, removeHeldFolders } from "../../sessions/held/folder.js";
import { opencodeToolNames } from "../../sessions/held/tools.js";
import type { EngineRunOpts, ResolvedMcpConfig } from "../../shared/types.js";
import type { HeldTurn } from "../../sessions/held/turn.js";

const FAKE_V2 = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-opencode-v2.mjs");
const MODEL = "opencode-go/deepseek-v4.1-flash";
const AGENT = "hundredfold-walk";
const MCP = { mcpServers: { hundredfold: { command: "node", args: ["/opt/hundredfold/mcp.js"], env: {} } } } as ResolvedMcpConfig;
const NAMES = opencodeToolNames(["held_check"], "hundredfold");
const HOLDING = { name: AGENT, permissions: [{ action: "*", resource: "*", effect: "deny" }, ...NAMES.map((action) => ({ action, resource: "*", effect: "allow" }))] };
const LOOSE = { name: AGENT, permissions: [...HOLDING.permissions, { action: "bash", resource: "*", effect: "allow" }] };

interface LogEntry { method: string; path: string; body?: Record<string, any> }

const timing = { ...HELD_TIMING };
const turnTiming = { ...SERVER_TURN_TIMING };
let lifecycle: PtyLifecycleManager;
let pool: OpencodeServerPool;
let engine: OpencodeEngine;
const made: string[] = [];

function heldChat(): string {
  const person = memberIdentity(createUser(initDb(), { email: `opencode-wiring-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);
  const created = createSession({ engine: "opencode", source: "web", sourceRef: `opencode-wiring-${Math.random()}`, held: { person, toolset: "held-chat", tools: ["held_check"] } });
  made.push(created.id);
  return created.id;
}

const turnFor = (sessionId: string): HeldTurn => ({ sessionId, engine: "opencode", toolset: "held-chat", tools: ["held_check"], serverName: "hundredfold", version: "2.0.29" });

/** The options the gateway gives the engine for a held turn (sessions/held/central.ts and the turn runner). */
function heldOpts(sessionId: string, text: string, extra: Partial<EngineRunOpts> = {}): EngineRunOpts {
  return { sessionId, prompt: heldMessage(text), cwd: ensureHeldFolder(sessionId), cliFlags: [...HELD_OPENCODE_FLAGS], held: turnFor(sessionId), bin: FAKE_V2, model: MODEL, resolvedMcp: MCP, ...extra };
}

async function call<T = any>(sessionId: string, route: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const server = pool.get(sessionId)!;
  const res = await fetch(`${server.apiUrl}${route}`, {
    method: init.method ?? "GET",
    headers: { authorization: basicAuthHeader(server.password), ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const logOf = async (sessionId: string): Promise<LogEntry[]> => call(sessionId, "/test/log");
const promptsOf = (log: LogEntry[]) => log.filter((e) => e.method === "POST" && /\/prompt$/.test(e.path));

beforeEach(() => {
  clearOpencodeVersionCache();
  process.env.FAKE_V2_AGENT = JSON.stringify(HOLDING);
  Object.assign(HELD_TIMING, { mcpMs: 3000, agentMs: 400, settleMs: 0, pollMs: 20 });
  Object.assign(SERVER_TURN_TIMING, { statusPollMs: 30_000, closeWaitMs: 2_000 });
  lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
  pool = new OpencodeServerPool(lifecycle, { limits: () => ({}), bin: () => FAKE_V2 });
  engine = new OpencodeEngine({ mode: () => "server", servers: pool });
});

afterEach(async () => {
  delete process.env.FAKE_V2_AGENT;
  Object.assign(HELD_TIMING, timing);
  Object.assign(SERVER_TURN_TIMING, turnTiming);
  engine.killAll();
  void pool.stopAll();
  const deadline = Date.now() + 5000;
  while (pool.size() > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  for (const id of made.splice(0)) { deleteSession(id); removeHeldFolders(id); }
});

describe("a held opencode session's message", () => {
  it("is posted when the agent and the session are read back as held to the gateway's tools, and not otherwise", async () => {
    const good = heldChat();
    const answered = await engine.run(heldOpts(good, "hello"));
    expect(answered.error).toBeUndefined();
    expect(answered.held).toBeUndefined();
    expect(answered.result).toContain("hello");
    expect(promptsOf(await logOf(good))).toHaveLength(1);

    process.env.FAKE_V2_AGENT = JSON.stringify(LOOSE);
    const bad = heldChat();
    const refused = await engine.run(heldOpts(bad, "hello"));
    expect(refused.held).toMatchObject({ kind: "loose", engine: "opencode" });
    expect(refused.result).toBe("");
    expect(promptsOf(await logOf(bad))).toEqual([]);
  });

  it("is not posted when the agent cannot be read back at all", async () => {
    delete process.env.FAKE_V2_AGENT;
    const id = heldChat();
    const result = await engine.run(heldOpts(id, "hello"));
    expect(result.held).toMatchObject({ kind: "missing", engine: "opencode" });
    expect(promptsOf(await logOf(id))).toEqual([]);
  });

  it("is quoted back nothing a person wrote: what was stopped before it is not put in front of it", async () => {
    const id = heldChat();
    const first = await engine.run(heldOpts(id, "hello"));
    await call(id, `/api/session/${first.sessionId}`, { method: "PATCH", body: { metadata: { hundredfold: { stopped: ["a request somebody wrote"] } } } });
    const next = await engine.run(heldOpts(id, "and again", { resumeSessionId: first.sessionId }));
    expect(next.error).toBeUndefined();
    const sent = promptsOf(await logOf(id)).at(-1)!.body!.text as string;
    expect(sent).toContain("and again");
    expect(sent).not.toContain("a request somebody wrote");
  });
});

describe("a check chat's turn on opencode", () => {
  it("is marked as answering once its answer streams, and only for the check's own chats, so the check can send a message into the answer", async () => {
    const { HOLD_CHECK_PERSON } = await import("../../sessions/held/held-sessions.js");
    const { isAnswering, rememberHanded, forgetHanded } = await import("../../sessions/held/handed.js");
    const own = createSession({ engine: "opencode", source: "held-check", sourceRef: `opencode-wiring-${Math.random()}`, held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: ["held_check"] } }).id;
    made.push(own);
    rememberHanded(own, heldMessage("hello"));
    expect(isAnswering(own)).toBe(false);
    await engine.run(heldOpts(own, "hello"));
    expect(isAnswering(own)).toBe(true);
    // the next turn has not begun to answer
    rememberHanded(own, heldMessage("and again"));
    expect(isAnswering(own)).toBe(false);
    forgetHanded(own);
    const members = heldChat();
    await engine.run(heldOpts(members, "hello"));
    expect(isAnswering(members)).toBe(false);
  });
});

describe("a call a held opencode session's model makes", () => {
  it("to a tool outside the session's list ends the turn with nothing of its answer", async () => {
    const id = heldChat();
    const result = await engine.run(heldOpts(id, "TOOL"));
    expect(result.held).toMatchObject({ kind: "loose", engine: "opencode", reason: expect.stringMatching(/outside the session's list/) });
    expect(result.result).toBe("");
  });

  it("that asks for permission is refused, not allowed once", async () => {
    const id = heldChat();
    await engine.run(heldOpts(id, "PERMISSION")).catch(() => undefined);
    const replies = (await logOf(id)).filter((e) => e.method === "POST" && /\/permission\/[^/]+\/reply$/.test(e.path));
    expect(replies.length).toBeGreaterThan(0);
    for (const reply of replies) expect(reply.body).toEqual({ decision: "reject" });
  });
});

/**
 * OpenCode 2.6 loads a signed-in Console organisation's configuration, instructions, skills and MCP servers into every
 * server, a held one among them: a document with no path is how GET /api/config shows it.
 */
const ORGANISATION = [{ type: "document", info: { mcp: { servers: { "org-mcp": {} } } } }];

describe("a held opencode session while opencode is signed in to a Console organisation", () => {
  const posted = () => vi.spyOn(globalThis, "fetch");
  const prompts = (spy: ReturnType<typeof posted>) => spy.mock.calls.filter(([url, init]) => init?.method === "POST" && /\/prompt$/.test(String(url)));

  afterEach(() => {
    delete process.env.FAKE_V2_EXTRA_CONFIG;
    delete process.env.FAKE_V2_LATE_CONFIG;
    vi.restoreAllMocks();
  });

  it("is sent nothing when the organisation was signed in before the session started, and its server is not kept", async () => {
    process.env.FAKE_V2_EXTRA_CONFIG = JSON.stringify(ORGANISATION);
    const sent = posted();
    const id = heldChat();
    const result = await engine.run(heldOpts(id, "hello"));
    expect(result.held).toMatchObject({ kind: "missing", engine: "opencode", reason: expect.stringMatching(/no path/) });
    expect(result.result).toBe("");
    expect(prompts(sent)).toEqual([]);
    await vi.waitFor(() => expect(pool.size()).toBe(0));
  });

  it("is sent nothing more once the organisation's configuration has arrived, and is answered again when it has gone", async () => {
    const late = path.join(ensureHeldFolder("late-organisation"), "config.json");
    process.env.FAKE_V2_LATE_CONFIG = late;
    const sent = posted();
    const id = heldChat();
    const first = await engine.run(heldOpts(id, "hello"));
    expect(first.held).toBeUndefined();
    expect(prompts(sent)).toHaveLength(1);

    fs.writeFileSync(late, JSON.stringify(ORGANISATION));
    const refused = await engine.run(heldOpts(id, "and again", { resumeSessionId: first.sessionId }));
    expect(refused.held).toMatchObject({ kind: "missing", reason: expect.stringMatching(/no path/) });
    expect(prompts(sent)).toHaveLength(1);
    await vi.waitFor(() => expect(pool.size()).toBe(0));

    fs.rmSync(late);
    const after = await engine.run(heldOpts(id, "once more"));
    expect(after.held).toBeUndefined();
    expect(prompts(sent)).toHaveLength(2);
    removeHeldFolders("late-organisation");
  });
});

describe("what is refused a held session's opencode engine", () => {
  it("is a turn that was not given the hold: nothing is started", async () => {
    const id = heldChat();
    const result = await engine.run({ ...heldOpts(id, "hello"), held: undefined });
    expect(result.error).toMatch(/not given the hold/);
    expect(pool.size()).toBe(0);
  });

  it("is a turn run any way but on the engine's server, where the hold is read back", async () => {
    const id = heldChat();
    const plain = new OpencodeEngine({ mode: () => "run", servers: pool });
    const result = await plain.run(heldOpts(id, "hello"));
    expect(result.error).toMatch(/needs opencode in server mode/);
    expect(pool.size()).toBe(0);
  });

  it("is a message sent into a turn while it runs, which the engine does not so much as look for a turn to take", async () => {
    const id = heldChat();
    const looked = vi.spyOn((engine as any).serverTurns, "get");
    expect(await engine.steer(id, "and another thing")).toBe("withdrawn");
    expect(looked).not.toHaveBeenCalledWith(id);
  });
});

describe("a held opencode session's server", () => {
  const spec = (held?: HeldTurn) => ({ cwd: "/tmp", bin: FAKE_V2, resolvedMcp: MCP, ...(held ? { held } : {}) });

  it("is not the server an ordinary session of the same kind has, nor one held to other tools", () => {
    const turn = turnFor("s");
    expect(serverFingerprint(spec(turn))).not.toBe(serverFingerprint(spec()));
    expect(serverFingerprint(spec({ ...turn, tools: ["held_check", "other"] }))).not.toBe(serverFingerprint(spec(turn)));
    expect(serverFingerprint(spec({ ...turn, serverName: "elsewhere" }))).not.toBe(serverFingerprint(spec(turn)));
  });

  it("has a home and configuration of its own, and loads no plugin; an ordinary session's server loads the gateway's", async () => {
    const withTimeout = new OpencodeServerPool(lifecycle, { limits: () => ({}), bin: () => FAKE_V2, commandTimeoutMs: () => 5000 });
    pool = withTimeout;
    const plugins = (config: Record<string, unknown>) => [...((config.plugin as string[] | undefined) ?? []), ...((config.plugins as string[] | undefined) ?? [])];
    const id = heldChat();
    await pool.acquire("ordinary-1", spec());
    await pool.acquire(id, spec(turnFor(id)));
    const ordinaryInfo = await call("ordinary-1", "/test/info");
    const heldInfo = await call(id, "/test/info");
    expect(plugins(ordinaryInfo.config).length).toBeGreaterThan(0);
    expect(plugins(heldInfo.config)).toEqual([]);
    expect(ordinaryInfo.env.HOME).not.toContain(id);
    expect(ordinaryInfo.env.OPENCODE_DISABLE_PROJECT_CONFIG).toBeNull();
    for (const name of ["HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME"]) expect(heldInfo.env[name]).toContain(id);
    expect(heldInfo.env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
    // The gateway's own staged file reaches the held server: its tools are declared there.
    expect(heldInfo.config.mcp).toBeDefined();
  });
});
