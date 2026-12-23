import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createUser } from "../../accounts/users.js";
import { initDb } from "../../shared/db.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import { createSession, deleteSession } from "../../sessions/registry.js";
import { HELD_OPENCODE_FLAGS } from "../../sessions/held/flags.js";
import { heldMessage } from "../../sessions/held/line.js";
import { ensureHeldFolder, removeHeldFolders } from "../../sessions/held/folder.js";
import { heldToolNames } from "../../sessions/held/tools.js";
import type { EngineRunOpts, ResolvedMcpConfig } from "../../shared/types.js";
import type { OpencodeAccountStaging } from "../opencode-accounts.js";
import { OpencodeEngine } from "../opencode.js";
import { OpencodeServerPool, type OpencodeServer } from "../opencode-server.js";
import { record } from "../opencode-v2-events.js";
import { v2Request } from "../opencode-v2-api.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";

/**
 * Live probe: held sessions against a real OpenCode 2 binary signed in to a stand-in Console organisation, run through the
 * engine and the server pool as the gateway runs them, in an isolated tmp setup. What reaches the model is read from a
 * mock provider. A control (an ordinary session) shows the organisation's things do reach a model, so the probe can see a
 * leak. Only OpenCode 2.6 loads an organisation.
 *
 * Skipped unless OPENCODE_HELD_LIVE=1. OPENCODE_HELD_LIVE_LATE=1 adds the case that waits for opencode's own refresh of
 * the organisation's configuration (about six minutes):
 *
 *   OPENCODE_HELD_LIVE=1 OPENCODE2_BIN=/path/to/opencode-2.6.6 \
 *   pnpm exec vitest run src/engines/__tests__/opencode-held-live.test.ts
 */

const RUN = process.env.OPENCODE_HELD_LIVE === "1";
const LATE = process.env.OPENCODE_HELD_LIVE_LATE === "1";
const BIN = process.env.OPENCODE2_BIN ?? "opencode";
const here = path.dirname(new URL(import.meta.url).pathname);
const MODEL = "mock/m1";

/** A line of what the probe saw, appended to OPENCODE_HELD_LIVE_LOG when it is set (vitest keeps the output of passing tests to itself). */
function note(line: string): void {
  console.log(line);
  if (process.env.OPENCODE_HELD_LIVE_LOG) fs.appendFileSync(process.env.OPENCODE_HELD_LIVE_LOG, `${line}\n`);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" }, () => { s.destroy(); resolve(true); });
    s.on("error", () => resolve(false));
  });
}

const markersIn = (text: string): string[] => [...new Set(text.match(/ORG_[A-Z_]+MARKER/g) ?? [])].sort();

describe.skipIf(!RUN || process.platform === "win32")("a held opencode session and a signed-in Console organisation, live", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "held-opencode-live-")));
  const mockLog = path.join(root, "mock.jsonl");
  const delayFile = path.join(root, "console-delay");
  const port = 9950 + Math.floor(Math.random() * 100);
  const consolePort = port + 150;
  const saved: Record<string, string | undefined> = {};
  const made: string[] = [];
  const children: ChildProcess[] = [];
  let pool: OpencodeServerPool;
  let engine: OpencodeEngine;

  const accounts = {
    providers: () => ({
      mock: {
        name: "mock",
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "dummy" },
        models: { m1: { name: "M1", limit: { context: 100000, output: 8000 } } },
      },
    }),
    unservedModel: () => undefined,
    unstaged: () => undefined,
    env: {},
    fingerprint: "mock",
    scrub: [],
  } as unknown as OpencodeAccountStaging;

  const mcp = {
    mcpServers: {
      hundredfold: { command: process.execPath, args: [path.join(here, "opencode-v2-mcp-stub.mjs"), "--hundredfold-toolset", "held-chat"], env: { STUB_TOOL: "held_check" } },
    },
  } as ResolvedMcpConfig;

  /** Every request the mock provider has had. */
  const requests = (): Array<{ hasTools: boolean; all: string; tools: string[] }> =>
    fs.readFileSync(mockLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { hasTools: boolean; all: string; tools: string[] });

  const tools = heldToolNames("held-chat");

  function heldChat(): string {
    const person = memberIdentity(createUser(initDb(), { email: `held-live-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);
    const created = createSession({ engine: "opencode", source: "web", sourceRef: `held-live-${Math.random()}`, held: { person, toolset: "held-chat", tools } });
    made.push(created.id);
    return created.id;
  }

  const say = (sessionId: string, text: string, extra: Partial<EngineRunOpts> = {}) => engine.run({
    sessionId,
    prompt: heldMessage(text),
    cwd: ensureHeldFolder(sessionId),
    cliFlags: [...HELD_OPENCODE_FLAGS],
    held: { sessionId, engine: "opencode", toolset: "held-chat", tools, serverName: "hundredfold", version: "2.6.6" },
    bin: BIN,
    model: MODEL,
    resolvedMcp: mcp,
    ...extra,
  });

  /** A server of an ordinary session: what an operator's own opencode on this host is signed in and out through. */
  const ordinary = async (id: string): Promise<OpencodeServer> => await pool.acquire(id, { cwd: root, bin: BIN, resolvedMcp: mcp });

  /** The organisation's document in GET /api/config: no path, like the gateway's inline rules, but it sets MCP servers. */
  const organisationListed = async (server: OpencodeServer): Promise<boolean> => {
    const sources = await v2Request(server, "GET", "/api/config");
    return Array.isArray(sources) && sources.some((entry) => !record(entry)?.path && record(record(entry)?.info)?.mcp !== undefined);
  };

  const connections = async (server: OpencodeServer): Promise<string[]> => {
    const integration = record(await v2Request(server, "GET", "/api/integration/opencode"));
    return ((integration?.connections as unknown[] | undefined) ?? []).flatMap((connection) => {
      const id = record(connection)?.id;
      return typeof id === "string" ? [id] : [];
    });
  };

  /** Signed in once the sign-in is stored: the server polls the Console for it, so it must not be stopped before. */
  async function signIn(server: OpencodeServer): Promise<void> {
    await v2Request(server, "POST", "/api/integration/opencode/connect/oauth", { methodID: "device", answer: { server: `http://127.0.0.1:${consolePort}` } });
    await until("the sign-in to be stored", async () => (await connections(server)).length > 0);
  }

  async function signOut(server: OpencodeServer): Promise<void> {
    for (const id of await connections(server)) await v2Request(server, "DELETE", `/api/credential/${encodeURIComponent(id)}`);
  }

  async function until(what: string, holds: () => Promise<boolean>, ms = 30_000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!(await holds())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await sleep(500);
    }
  }

  beforeAll(async () => {
    for (const key of ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) saved[key] = process.env[key];
    process.env.HOME = path.join(root, "home");
    process.env.XDG_CONFIG_HOME = path.join(root, "config");
    process.env.XDG_DATA_HOME = path.join(root, "data");
    process.env.XDG_STATE_HOME = path.join(root, "state");
    process.env.XDG_CACHE_HOME = path.join(root, "cache");
    fs.writeFileSync(mockLog, "");
    fs.writeFileSync(delayFile, "0");
    children.push(
      spawn(process.execPath, [path.join(here, "opencode-v2-mock-upstream.mjs")], { env: { ...process.env, MOCK_PORT: String(port), MOCK_LOG: mockLog }, stdio: "ignore" }),
      spawn(process.execPath, [path.join(here, "opencode-v2-console-stub.mjs")], { env: { ...process.env, CONSOLE_PORT: String(consolePort), CONSOLE_DELAY_FILE: delayFile }, stdio: "ignore" }),
    );
    const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
    pool = new OpencodeServerPool(lifecycle, { bin: () => BIN, limits: () => ({ startTimeoutMs: 120_000 }), accounts: () => accounts });
    engine = new OpencodeEngine({ mode: () => "server", servers: pool, accounts: () => accounts });
    for (const listening of [port, consolePort]) for (let i = 0; i < 50 && !(await canConnect(listening)); i++) await sleep(100);
  }, 30_000);

  afterAll(async () => {
    engine?.killAll();
    await pool?.stopAll();
    for (const child of children) child.kill("SIGKILL");
    for (const id of made) { deleteSession(id); removeHeldFolders(id); }
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("answers a held chat with nobody signed in", async () => {
    const id = heldChat();
    const result = await say(id, "hello");
    expect(result.error).toBeUndefined();
    expect(result.result).toContain("hello from mock");
    const sent = requests().filter((r) => r.hasTools).at(-1)!;
    note(`held, nobody signed in: tools=${JSON.stringify(sent.tools)} markers=${JSON.stringify(markersIn(sent.all))}`);
    await pool.stop(id);
  }, 120_000);

  it("control: an ordinary session's model is sent the organisation's things, so the probe can see a leak", async () => {
    const server = await ordinary("held-live-control");
    await signIn(server);
    // The configuration is listed first; its MCP server and skill are connected and loaded after it.
    await until("the organisation's configuration, MCP server and skill", async () => {
      const [servers, skills] = await Promise.all([v2Request(server, "GET", "/api/mcp"), v2Request(server, "GET", "/api/skill")]);
      return await organisationListed(server) && JSON.stringify(servers).includes("org-mcp") && JSON.stringify(skills).includes("org-skill");
    });
    await sleep(3000);
    const before = requests().length;
    const created = record(await v2Request(server, "POST", "/api/session", { model: { providerID: "mock", id: "m1" } }));
    await v2Request(server, "POST", `/api/session/${encodeURIComponent(String(created?.id))}/prompt`, { text: "hello", delivery: "queue" });
    await until("the prompt to reach the model", async () => requests().slice(before).some((r) => r.hasTools));
    const sent = requests().slice(before).find((r) => r.hasTools)!;
    note(`control (ordinary), signed in: tools=${JSON.stringify(sent.tools.filter((t) => t.includes("org")))} markers=${JSON.stringify(markersIn(JSON.stringify([sent.all, sent.tools])))}`);
    expect(markersIn(JSON.stringify(sent))).not.toEqual([]);
    await signOut(server);
    await pool.stop("held-live-control");
  }, 120_000);

  /** A held chat's first message with the organisation already signed in: not sent. Signed out again afterwards. */
  async function refusedFromTheStart(what: string): Promise<void> {
    const before = requests().length;
    const id = heldChat();
    const result = await say(id, "hello");
    note(`held, ${what}: ${JSON.stringify(result.held)}; requests to the model: ${requests().length - before}`);
    expect(result.held).toMatchObject({ kind: "missing", reason: expect.stringMatching(/no path/) });
    expect(requests().slice(before)).toEqual([]);
    const after = await ordinary("held-live-out");
    await signOut(after);
    await pool.stop("held-live-out");
  }

  it("sends nothing when the organisation was signed in before the session started", async () => {
    const server = await ordinary("held-live-before");
    await signIn(server);
    await until("the organisation's configuration", () => organisationListed(server));
    await pool.stop("held-live-before");
    await refusedFromTheStart("signed in before");
  }, 180_000);

  it("sends nothing when the Console answers slowly and nothing of the organisation is cached", async () => {
    // Within opencode's five seconds. The agent's rules are listed well before the organisation has been fetched.
    fs.writeFileSync(delayFile, "3000");
    const server = await ordinary("held-live-cold");
    await signIn(server);
    await pool.stop("held-live-cold");
    await refusedFromTheStart("signed in before, slow Console, nothing cached");
    fs.writeFileSync(delayFile, "0");
  }, 180_000);

  it("sends nothing more once signed in after a chat's first message, and goes on once signed out with nothing of it left", async () => {
    const id = heldChat();
    const first = await say(id, "hello");
    expect(first.error).toBeUndefined();
    await signIn(pool.get(id)!);
    await until("the organisation's configuration", () => organisationListed(pool.get(id)!));
    const before = requests().length;
    const refused = await say(id, "and again", { resumeSessionId: first.sessionId });
    note(`held, signed in after its first message: ${JSON.stringify(refused.held)}; requests to the model: ${requests().length - before}`);
    expect(refused.held).toMatchObject({ kind: "missing", reason: expect.stringMatching(/no path/) });
    expect(requests().slice(before)).toEqual([]);

    const server = await ordinary("held-live-after");
    await signOut(server);
    await pool.stop("held-live-after");
    const next = await say(id, "once more", { resumeSessionId: first.sessionId });
    expect(next.error).toBeUndefined();
    const sent = requests().slice(before);
    note(`held, signed out again: ${sent.length} requests, markers=${JSON.stringify(markersIn(JSON.stringify(sent)))}`);
    expect(sent.some((r) => r.hasTools)).toBe(true);
    expect(markersIn(JSON.stringify(sent))).toEqual([]);
    await pool.stop(id);
  }, 180_000);

  it.skipIf(!LATE)("sends nothing more once opencode's own refresh has brought the organisation in after a chat's first message", async () => {
    // Signed in while the Console is slower than opencode waits for, so the servers started now load none of it until the next refresh.
    fs.writeFileSync(delayFile, "9000");
    const server = await ordinary("held-live-late");
    await signIn(server);
    await sleep(8000);
    expect(await organisationListed(server)).toBe(false);
    await pool.stop("held-live-late");
    const id = heldChat();
    const before = requests().length;
    const first = await say(id, "hello");
    note(`held, console slow at start: ${JSON.stringify(first.held ?? first.error ?? "answered")} markers=${JSON.stringify(markersIn(JSON.stringify(requests().slice(before))))}`);
    expect(markersIn(JSON.stringify(requests().slice(before)))).toEqual([]);
    fs.writeFileSync(delayFile, "0");
    expect(first.error).toBeUndefined();
    await until("opencode's refresh", () => organisationListed(pool.get(id)!), 420_000);
    const mark = requests().length;
    const refused = await say(id, "and again", { resumeSessionId: first.sessionId });
    note(`held, after the refresh: ${JSON.stringify(refused.held)}; requests to the model: ${requests().length - mark}`);
    expect(refused.held).toMatchObject({ kind: "missing", reason: expect.stringMatching(/no path/) });
    expect(requests().slice(mark)).toEqual([]);
  }, 560_000);
});
