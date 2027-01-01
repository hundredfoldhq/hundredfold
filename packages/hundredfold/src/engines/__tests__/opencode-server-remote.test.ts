import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { readLaunch } from "./helpers/read-launch.js";

/**
 * opencode server mode for a remote employee.
 *
 * One process crosses the ssh hop — the SERVER: a long-lived ssh with a tty (a
 * dropped link hangs it up), the reverse tunnel its MCP servers reach the
 * gateway through, and a `-L` forward the gateway reaches its API through.
 * Everything else rides that forward: each TURN is HTTP from the gateway (no
 * per-turn ssh at all), and an INTERRUPT is an abort sent the same way. And
 * the server password never appears on any command line.
 *
 * The argv builder is the real one; only what would touch a real host is
 * faked — ssh, the host facts, and the server's HTTP answers.
 */

const REMOTE_HOME = "/home/builder/.hundredfold-remote-stage/sessions/sess-1__opencode";
const REMOTE_BIN = "/home/builder/.local/bin/opencode";
const SERVER_PORT = 47001;

const hoisted = vi.hoisted(() => ({
  spawns: [] as { bin: string; args: string[]; kind: string }[],
  prepareCalls: [] as Record<string, unknown>[],
  fetches: [] as { url: string; method: string; auth: string | undefined; at: number; body?: string }[],
  controls: [] as { script: string; args: string[]; at: number }[],
  /** opencode sessions the fake server reports busy. */
  busy: new Set<string>(),
  hangTurn: false,
  tick: 0,
  servers: [] as Array<{ close: (code: number) => void }>,
  sse: [] as ReadableStreamDefaultController<Uint8Array>[],
  /** What each facts read reports `opencode --version` as, in turn (then none). */
  factsVersions: [] as string[],
  /** The fake server speaks OpenCode 2's API (only enough of it to start). */
  serverV2: false,
  /** Every server process spawned, to end on a signal. */
  serverProcs: [] as Array<{ close: (code: number) => void }>,
  /** The argv of every terminal view's ssh. */
  views: [] as string[][],
}));

vi.mock("node-pty", () => ({
  spawn: vi.fn((_bin: string, args: string[]) => {
    hoisted.views.push(args);
    return { pid: 7004, onData: () => {}, onExit: () => {}, kill: () => {}, resize: () => {}, write: () => {} };
  }),
}));

vi.mock("node:child_process", () => ({
  spawn: vi.fn((bin: string, args: string[]) => {
    const last = args.at(-1) ?? "";
    const kind = /^sh -s /.test(last) ? "control" : last.includes("'serve'") ? "server" : "other";
    hoisted.spawns.push({ bin, args, kind });
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let controlStdin = "";
    const stdin = new Writable({ write(chunk, _e, cb) { if (kind === "control") controlStdin += String(chunk); cb(); } });
    const listeners: Record<string, Array<(arg: unknown) => void>> = {};
    const proc = {
      pid: kind === "server" ? 7001 : 7003,
      exitCode: null as number | null,
      signalCode: null as string | null,
      killed: false,
      stdout, stderr, stdin,
      kill: () => true,
      unref: () => {},
      close(code: number) {
        if (proc.exitCode !== null) return;
        stdout.end();
        proc.exitCode = code;
        for (const cb of listeners.exit ?? []) cb(code);
        for (const cb of listeners.close ?? []) cb(code);
      },
      on(event: string, cb: (arg: unknown) => void) {
        (listeners[event] ??= []).push(cb);
        if (event !== "close") return proc;
        if (kind === "control") {
          setTimeout(() => {
            hoisted.controls.push({ script: controlStdin, args, at: ++hoisted.tick });
            stdout.write("terminated\n");
            proc.close(0);
          }, 5);
        } else if (kind === "server") {
          hoisted.servers.push(proc);
        }
        return proc;
      },
    };
    if (kind === "server") hoisted.serverProcs.push(proc);
    return proc;
  }),
}));

vi.mock("../remote-scoped-attachments.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote-scoped-attachments.js")>();
  return { ...actual, deliverRemoteAttachments: vi.fn(actual.deliverRemoteAttachments) };
});

vi.mock("../remote-stage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote-stage.js")>();
  return {
    ...actual,
    buildSshSpawnArgs: vi.fn(actual.buildSshSpawnArgs),
    reapStaleRemoteEngine: vi.fn(async () => {}),
    probeFreePort: vi.fn(async () => SERVER_PORT),
    ensureRemoteReady: vi.fn(async () => ({
      ready: true,
      facts: {
        home: "/home/builder",
        stageDir: "/home/builder/.hundredfold-remote-stage",
        nodeBin: "/home/builder/.nvm/versions/node/v22.22.3/bin/node",
        opencodeBin: REMOTE_BIN,
        ...(hoisted.factsVersions.length ? { opencodeVersion: hoisted.factsVersions.shift() } : {}),
        hundredfoldVersion: "0.33.3",
        entryDir: "/x",
      },
    })),
    forgetRemoteFacts: vi.fn(),
    prepareRemoteSession: vi.fn(async (opts: Record<string, unknown>) => {
      hoisted.prepareCalls.push(opts);
      return {
        engine: "opencode",
        destination: "builder@build-box",
        tunnelPort: 44321,
        sessionHome: REMOTE_HOME,
        envFilePath: `${REMOTE_HOME}/tmp/session-env.sh`,
        ...(opts.opencodeAccounts ? { accountKeysFilePath: `${REMOTE_HOME}/tmp/account-keys.sh` } : {}),
        opencodeConfigPath: `${REMOTE_HOME}/tmp/opencode.json`,
      };
    }),
  };
});

vi.mock("../../shared/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { OpencodeEngine } from "../opencode.js";
import { OpencodeInteractiveEngine } from "../opencode-interactive.js";
import { OpencodeServerPool } from "../opencode-server.js";
import { buildSshSpawnArgs, forgetRemoteFacts } from "../remote-stage.js";
import { deliverRemoteAttachments } from "../remote-scoped-attachments.js";
import { enforcePtyIdleCap, ptyIdleCapForHost, PtyLifecycleManager } from "../pty-lifecycle.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import type { OpencodeServerConfig } from "../../shared/config-types.js";
import type { EngineRunOpts } from "../../shared/types.js";

const REMOTE_CONFIG = { root: "/srv/agents", mount: "/mnt/hundredfold-home" };
const GATEWAY_PORT = 8722;

function setup(disableFff?: () => boolean, limits?: OpencodeServerConfig) {
  const fff = disableFff ? { disableFff } : {};
  const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
  const pool = new OpencodeServerPool(lifecycle, {
    remote: () => REMOTE_CONFIG,
    gatewayPort: () => GATEWAY_PORT,
    ...(limits ? { limits: () => limits } : {}),
    ...fff,
  });
  const engine = new OpencodeEngine({ remote: () => REMOTE_CONFIG, gatewayPort: () => GATEWAY_PORT, mode: () => "server", servers: pool, ...fff });
  return { pool, engine, lifecycle };
}

function runOpts(over: Partial<EngineRunOpts> = {}): EngineRunOpts {
  return {
    prompt: "build it",
    cwd: HUNDREDFOLD_HOME,
    sessionId: "sess-1",
    model: "opencode-go/deepseek-v4.1-flash",
    remoteHost: "build-box",
    remoteUser: "builder",
    remoteCwd: "/srv/agents/proj",
    ...over,
  };
}

function password(): string {
  const env = (hoisted.prepareCalls[0]?.sessionEnv ?? {}) as Record<string, string>;
  return env.OPENCODE_SERVER_PASSWORD ?? "";
}

let killSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  hoisted.spawns = [];
  hoisted.prepareCalls = [];
  hoisted.fetches = [];
  hoisted.controls = [];
  hoisted.busy = new Set();
  hoisted.hangTurn = false;
  hoisted.tick = 0;
  hoisted.servers = [];
  hoisted.sse = [];
  hoisted.factsVersions = [];
  hoisted.serverV2 = false;
  hoisted.serverProcs = [];
  hoisted.views = [];
  vi.mocked(forgetRemoteFacts).mockClear();
  // The engine signals local process GROUPS; never let a fake pid reach the OS.
  killSpy = vi.spyOn(process, "kill").mockImplementation((() => true) as typeof process.kill);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    hoisted.fetches.push({ url, method: init.method ?? "GET", auth: headers.authorization, at: ++hoisted.tick, ...(typeof init.body === "string" ? { body: init.body } : {}) });
    const route = new URL(url).pathname;
    const json = (body: unknown, status = 200) => new Response(body === undefined ? null : JSON.stringify(body), { status });
    if (hoisted.serverV2) {
      if (route === "/api/info") return json({ version: "2.0.29" });
      if (route === "/api/mcp") return json({ data: [] });
      if (route !== "/api/event") return new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`));
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (route === "/event") {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          hoisted.sse.push(controller);
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "server.connected", properties: {} })}\n\n`));
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (route === "/global/health") return json({ healthy: true, version: "1.18.31" });
    if (route === "/session" && init.method === "POST") return json({ id: "ses_remote1" });
    if (route === "/session/status") return json(Object.fromEntries([...hoisted.busy].map((id) => [id, { type: "busy" }])));
    const abort = route.match(/^\/session\/([^/]+)\/abort$/);
    if (abort) {
      const id = decodeURIComponent(abort[1]!);
      hoisted.busy.delete(id);
      publish("session.status", { sessionID: id, status: { type: "idle" } });
      publish("session.idle", { sessionID: id });
      return json(true);
    }
    const prompt = route.match(/^\/session\/([^/]+)\/prompt_async$/);
    if (prompt) {
      const id = decodeURIComponent(prompt[1]!);
      const parentID = (JSON.parse(String(init.body)) as { messageID: string }).messageID;
      const reply = `msg_reply${++hoisted.tick}`;
      hoisted.busy.add(id);
      setTimeout(() => {
        publish("session.status", { sessionID: id, status: { type: "busy" } });
        publish("message.updated", { sessionID: id, info: { id: reply, sessionID: id, role: "assistant", parentID } });
        publish("message.part.updated", { sessionID: id, part: { sessionID: id, messageID: reply, type: "step-start" } });
        if (hoisted.hangTurn) return;
        publish("message.part.updated", { sessionID: id, part: { sessionID: id, messageID: reply, type: "text", text: "done over there", time: { start: 1, end: 2 } } });
        // The reply finishes before the session goes idle, as opencode's does.
        publish("message.updated", { sessionID: id, info: { id: reply, sessionID: id, role: "assistant", parentID, time: { created: 1, completed: 2 }, finish: "stop" } });
        hoisted.busy.delete(id);
        publish("session.status", { sessionID: id, status: { type: "idle" } });
        publish("session.idle", { sessionID: id });
      }, 5);
      return json(undefined, 204);
    }
    return json(true);
  }));
});

function publish(type: string, properties: Record<string, unknown>): void {
  const chunk = new TextEncoder().encode(`data: ${JSON.stringify({ type, properties })}\n\n`);
  for (const c of hoisted.sse) {
    try { c.enqueue(chunk); } catch { /* closed by the turn */ }
  }
}

afterEach(() => {
  killSpy.mockRestore();
  vi.unstubAllGlobals();
});

describe("opencode accounts on a remote server", () => {
  const SENTINEL = "sentinel-key-b-0123456789abcdef";
  const accounts = {
    providers: () => ({ "go-b": { name: "Go B", options: { apiKey: "{env:GO_B_KEY}" }, models: {} } }),
    unservedModel: () => undefined,
    unstaged: () => undefined,
    env: { GO_B_KEY: SENTINEL },
    fingerprint: "go-b",
    scrub: ["GO_B_KEY"],
  };

  it("hands staging the accounts, and carries the key on no ssh argv", async () => {
    const asked: unknown[] = [];
    const read = (scope: unknown) => { asked.push(scope); return accounts; };
    const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
    const pool = new OpencodeServerPool(lifecycle, { remote: () => REMOTE_CONFIG, gatewayPort: () => GATEWAY_PORT, accounts: read });
    const engine = new OpencodeEngine({ remote: () => REMOTE_CONFIG, gatewayPort: () => GATEWAY_PORT, mode: () => "server", servers: pool, accounts: read });
    const result = await engine.run(runOpts());
    // The accounts are asked for as this session, on the model it runs.
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked.map((scope) => JSON.stringify(scope)))).toEqual(new Set([JSON.stringify({ sessionId: "sess-1", model: "opencode-go/deepseek-v4.1-flash" })]));
    expect(result.error).toBeUndefined();
    // Staging gets the accounts (their key joins the 0600 session-env file there) beside the server password.
    expect(hoisted.prepareCalls[0]?.opencodeAccounts).toBe(accounts);
    expect((hoisted.prepareCalls[0]?.sessionEnv as Record<string, string>).GO_B_KEY).toBeUndefined();
    expect(hoisted.spawns.length).toBeGreaterThan(0);
    for (const spawn of hoisted.spawns) expect(JSON.stringify(spawn), spawn.kind).not.toContain(SENTINEL);
  });

  it("lists the key variables for the server's MCP children to drop, by name only", async () => {
    const read = () => accounts;
    const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
    const pool = new OpencodeServerPool(lifecycle, { remote: () => REMOTE_CONFIG, gatewayPort: () => GATEWAY_PORT, accounts: read });
    const engine = new OpencodeEngine({ remote: () => REMOTE_CONFIG, gatewayPort: () => GATEWAY_PORT, mode: () => "server", servers: pool, accounts: read });
    await engine.run(runOpts());
    const serverCmd = readLaunch(hoisted.spawns.find((s) => s.kind === "server")!.args.at(-1)!);
    expect(serverCmd).toContain("HUNDREDFOLD_SCRUB_ENV='GO_B_KEY'");
    expect(serverCmd).not.toContain(SENTINEL);
    // The serve command sources the keys file, after the session-env file the terminal view sources too.
    expect(serverCmd).toContain(`. '${REMOTE_HOME}/tmp/session-env.sh' && . '${REMOTE_HOME}/tmp/account-keys.sh' && `);
  });
});

describe("opencode server mode on a remote host", () => {
  it("carries the server on one tty ssh with the tunnel and an API forward; turns ride the forward", async () => {
    const { engine, pool } = setup();
    const result = await engine.run(runOpts());
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("done over there");
    expect(result.sessionId).toBe("ses_remote1");

    // Exactly one ssh: the server. No per-turn client over there.
    const ssh = hoisted.spawns.filter((s) => s.kind !== "control");
    expect(ssh.map((s) => s.kind)).toEqual(["server"]);
    const server = ssh[0]!;
    expect(server.bin).toMatch(/ssh$/);

    // Server: tty, reverse tunnel, API forward, pid recorded for a deliberate stop.
    expect(server.args[0]).toBe("-tt");
    expect(server.args).toContain(`44321:127.0.0.1:${GATEWAY_PORT}`);
    const fwd = server.args[server.args.indexOf("-L") + 1]!;
    expect(fwd).toMatch(new RegExp(`^127\\.0\\.0\\.1:\\d+:127\\.0\\.0\\.1:${SERVER_PORT}$`));
    const serverCmd = readLaunch(server.args.at(-1)!);
    expect(serverCmd).toContain(`'${REMOTE_BIN}' 'serve' '--port' '${SERVER_PORT}' '--hostname' '127.0.0.1'`);
    expect(serverCmd).toContain(`OPENCODE_CONFIG='${REMOTE_HOME}/tmp/opencode.json'`);
    expect(serverCmd).toContain(`${REMOTE_HOME}/tmp/opencode-server.pid`);
    expect(serverCmd).toContain(`. '${REMOTE_HOME}/tmp/session-env.sh'`);

    // Everything the gateway says to the server goes through the forward, with the password.
    const localPort = fwd.split(":")[1];
    const auth = `Basic ${Buffer.from(`opencode:${password()}`).toString("base64")}`;
    const routes = hoisted.fetches.map((f) => `${f.method} ${new URL(f.url).pathname}`);
    // The first /event is the pool waiting out the instance bootstrap; the second is the turn's.
    expect(routes).toEqual(["GET /global/health", "GET /event", "GET /event", "POST /session", "POST /session/ses_remote1/prompt_async"]);
    for (const f of hoisted.fetches) {
      expect(f.url.startsWith(`http://127.0.0.1:${localPort}/`)).toBe(true);
      expect(f.auth).toBe(auth);
    }
    expect(pool.get("sess-1")?.hostKey).toBe("build-box");
    // The server's launch names its session, which a host with work grants limits it by.
    expect(buildSshSpawnArgs).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: "sess-1" }));
  });

  it("starts the remote server with OPENCODE_DISABLE_FFF by default", async () => {
    await setup().engine.run(runOpts());
    expect(readLaunch(hoisted.spawns.find((s) => s.kind === "server")!.args.at(-1)!)).toContain("OPENCODE_DISABLE_FFF='1'");
  });

  it("starts the remote server without OPENCODE_DISABLE_FFF when the option is off", async () => {
    await setup(() => false).engine.run(runOpts());
    expect(readLaunch(hoisted.spawns.find((s) => s.kind === "server")!.args.at(-1)!)).not.toContain("OPENCODE_DISABLE_FFF");
  });

  it("names an attachment by the path the server's host sees it at, not the gateway's", async () => {
    const file = path.join(HUNDREDFOLD_HOME, "uploads", "2026-10-02", "sess-1", "diagram.png");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "png");

    const { engine } = setup();
    const result = await engine.run(runOpts({ attachments: [file] }));
    expect(result.error).toBeUndefined();

    const post = hoisted.fetches.find((f) => f.url.endsWith("/prompt_async"));
    expect(post?.body).toContain(`${REMOTE_HOME}/uploads/2026-10-02/sess-1/diagram.png`);
    expect(post?.body).not.toContain(HUNDREDFOLD_HOME);
  });

  it("a turn whose attachment cannot be staged releases its hold on the server", async () => {
    const { engine, pool } = setup();
    const missing = path.join(HUNDREDFOLD_HOME, "uploads", "2026-10-02", "sess-1", "gone.png");
    await expect(engine.run(runOpts({ attachments: [missing] }))).rejects.toThrow();
    expect(pool.get("sess-1")).toBeDefined();
    // A hold left behind would keep the next turn for another spec waiting.
    expect(pool.holdCount("sess-1", "turn")).toBe(0);
  });

  it("runs without a refused file held from an interrupted message, and tells the agent and the chat", async () => {
    const secret = path.join(HUNDREDFOLD_HOME, "tmp", "token.txt");
    fs.mkdirSync(path.dirname(secret), { recursive: true });
    fs.writeFileSync(secret, "0123456789");

    const result = await setup().engine.run(runOpts({ attachments: [secret], heldAttachments: [secret] }));

    expect(result.error).toBeUndefined();
    expect(result.notices).toEqual([expect.stringContaining('Could not deliver to the remote host: "token.txt"')]);
    const post = hoisted.fetches.find((f) => f.url.endsWith("/prompt_async"));
    expect(JSON.stringify(post?.body)).toContain("Not readable here:");
  });

  // A copy that only its abort signal ends.
  it("an interrupt during an attachment copy ends the turn with nothing posted", async () => {
    const file = path.join(HUNDREDFOLD_HOME, "uploads", "2026-10-02", "sess-1", "slow.png");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "png");

    const { engine, pool } = setup();
    let copying = false;
    vi.mocked(deliverRemoteAttachments).mockImplementationOnce((opts, target) => new Promise((resolve) => {
      copying = true;
      target.signal!.addEventListener("abort", () => resolve({ opts, notices: [] }));
    }));
    const run = engine.run(runOpts({ attachments: [file] }));
    await vi.waitFor(() => expect(copying).toBe(true));
    engine.kill("sess-1", "Interrupted: stopped");

    await expect(run).resolves.toMatchObject({ error: "Interrupted: stopped" });
    expect(hoisted.fetches.filter((f) => f.url.endsWith("/prompt_async"))).toEqual([]);
    expect(pool.holdCount("sess-1", "turn")).toBe(0);
  });

  // Both reach the host in the staged env file, so no ssh argv names either.
  it("names the session's id and capability on neither the server's command line nor the terminal view's", async () => {
    const { engine, pool } = setup();
    await engine.run(runOpts());
    const view = new OpencodeInteractiveEngine(engine, pool, { mode: () => "server" });
    (view as unknown as { spawnView: (id: string, server: unknown, engineSessionId: undefined) => unknown }).spawnView("sess-1", pool.get("sess-1"), undefined);

    const commandLines = [...hoisted.spawns.filter((s) => s.kind === "server").map((s) => s.args), ...hoisted.views];
    expect(commandLines).toHaveLength(2);
    // The terminal view's launch, the later of the two, names its session as the server's does.
    expect(buildSshSpawnArgs).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: "sess-1", allocateTty: true, bin: pool.get("sess-1")!.bin }));
    expect(vi.mocked(buildSshSpawnArgs).mock.lastCall![0]).not.toHaveProperty("pidFile");
    for (const args of commandLines) {
      expect(readLaunch(args.at(-1)!)).toContain(`. '${REMOTE_HOME}/tmp/session-env.sh'`);
      expect(args.join(" ")).not.toContain("HUNDREDFOLD_SESSION_");
    }
  });

  it("stages the password into the 0600 env file and never onto a command line", async () => {
    const { engine } = setup();
    await engine.run(runOpts());
    const pw = password();
    expect(pw.length).toBeGreaterThanOrEqual(24);
    for (const spawn of hoisted.spawns) {
      expect(spawn.args.join(" ")).not.toContain(pw);
    }
  });

  it("a second turn reuses the server: no second serve, no restaging", async () => {
    const { engine } = setup();
    await engine.run(runOpts());
    await engine.run(runOpts({ resumeSessionId: "ses_remote1" }));
    expect(hoisted.spawns.filter((s) => s.kind === "server")).toHaveLength(1);
    expect(hoisted.prepareCalls).toHaveLength(1);
    expect(hoisted.fetches.filter((f) => f.url.endsWith("/prompt_async"))).toHaveLength(2);
    expect(hoisted.fetches.filter((f) => f.method === "POST" && new URL(f.url).pathname === "/session")).toHaveLength(1);
  });

  it("an interrupt aborts on the server through the forward and settles once the server is idle", async () => {
    const { engine, pool } = setup();
    hoisted.hangTurn = true;
    const turn = engine.run(runOpts({ prompt: "keep going" }));
    await vi.waitFor(() => expect(hoisted.busy.has("ses_remote1")).toBe(true));
    engine.kill("sess-1", "Interrupted: operator");
    const result = await turn;
    expect(result.error).toBe("Interrupted: operator");

    const localPort = pool.get("sess-1")!.apiUrl.split(":").pop();
    const abort = hoisted.fetches.find((f) => f.url === `http://127.0.0.1:${localPort}/session/ses_remote1/abort`);
    expect(abort?.method).toBe("POST");
    // Nothing was killed over ssh: the server survives, only the turn stopped.
    expect(hoisted.controls).toHaveLength(0);
    expect(pool.get("sess-1")).toBeDefined();
  });
});

// Each server start waits out the pool's instance bootstrap, so a test that starts
// several takes seconds.
describe("opencode servers on a remote host and the gateway's idle PTY cap", { timeout: 60_000 }, () => {
  it("keeps eight idle remote servers under maxLivePtys: 2, while local idle PTYs stay capped at 2", async () => {
    const { engine, pool, lifecycle } = setup(undefined, { maxIdleByHost: { "build-box": 8 } });
    const sessions = Array.from({ length: 8 }, (_, i) => `remote-${i}`);
    for (const sessionId of sessions) {
      const result = await engine.run(runOpts({ sessionId }));
      expect(result.error).toBeUndefined();
    }

    const local = new PtyLifecycleManager({ maxLivePtys: 2, enforceLocalCap: false });
    const handles = Array.from({ length: 4 }, () => ({ pid: 1, killed: false, kill() { this.killed = true; } }));
    handles.forEach((handle, i) => local.adopt(`local-${i}`, handle));

    enforcePtyIdleCap([local, lifecycle], (hostKey) => ptyIdleCapForHost({ maxLivePtys: 2 }, hostKey));

    expect(sessions.every((id) => pool.get(id) !== undefined)).toBe(true);
    expect(lifecycle.idleCandidates()).toHaveLength(8);
    expect(handles.filter((h) => h.killed)).toHaveLength(2);
  });

  it("still stops remote servers over the host's own maxIdleByHost count", async () => {
    const { engine, pool } = setup(undefined, { maxIdleByHost: { "build-box": 2 } });
    for (const sessionId of ["a", "b", "c"]) await engine.run(runOpts({ sessionId }));
    expect(["a", "b", "c"].filter((id) => pool.get(id) !== undefined)).toHaveLength(2);
  });
});

describe("a remote host whose opencode was upgraded since its facts were read", () => {
  const spec = { cwd: HUNDREDFOLD_HOME, remoteHost: "build-box", remoteUser: "builder", remoteCwd: "/srv/agents/proj" };
  /** A stop ends the fake server, as the group signal would end the real one. */
  function serversExitOnSignal(): void {
    killSpy.mockImplementation(((pid: number) => {
      if (pid === -7001) for (const server of hoisted.serverProcs) server.close(143);
      return true;
    }) as typeof process.kill);
  }

  it("is read again, and the server restaged in the shape of the API it speaks", async () => {
    serversExitOnSignal();
    hoisted.serverV2 = true;
    hoisted.factsVersions = ["1.19.0", "2.0.29"];
    const { pool } = setup();
    const server = await pool.acquire("sess-1", spec);
    expect(server.api).toBe(2);
    expect(server.stagedApi).toBe(2);
    expect(vi.mocked(forgetRemoteFacts)).toHaveBeenCalledWith("builder@build-box");
    expect(hoisted.spawns.filter((s) => s.kind === "server")).toHaveLength(2);
    expect(hoisted.prepareCalls).toHaveLength(2);
    pool.release("sess-1");
  });

  it("refuses the server when a second read still names the other API", async () => {
    serversExitOnSignal();
    hoisted.serverV2 = true;
    hoisted.factsVersions = ["1.19.0", "1.19.0"];
    const { pool } = setup();
    await expect(pool.acquire("sess-1", spec)).rejects.toThrow(/could not be staged for the API it speaks/);
    expect(vi.mocked(forgetRemoteFacts)).toHaveBeenCalledTimes(2);
    expect(hoisted.spawns.filter((s) => s.kind === "server")).toHaveLength(2);
    expect(pool.size()).toBe(0);
  });
});

describe("the command ceiling on a remote server", () => {
  function poolWith(commandTimeoutMs: number) {
    const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
    const pool = new OpencodeServerPool(lifecycle, { remote: () => REMOTE_CONFIG, gatewayPort: () => GATEWAY_PORT, commandTimeoutMs: () => commandTimeoutMs });
    return new OpencodeEngine({ remote: () => REMOTE_CONFIG, gatewayPort: () => GATEWAY_PORT, mode: () => "server", servers: pool, commandTimeoutMs: () => commandTimeoutMs });
  }
  const serverCommand = () => readLaunch(hoisted.spawns.find((s) => s.kind === "server")!.args.at(-1)!);

  it("has the plugin staged on the host and passes the ceiling to the server it starts there", async () => {
    const result = await poolWith(900_000).run(runOpts());
    expect(result.error).toBeUndefined();
    // The host's own staging lists the plugin (its shape: remote-employee-env.test.ts).
    expect(hoisted.prepareCalls[0]).toMatchObject({ opencodeCommandTimeout: true });
    expect(serverCommand()).toContain("HUNDREDFOLD_OPENCODE_COMMAND_TIMEOUT_MS='900000'");
  });

  it("stages no plugin and passes no ceiling when it is off", async () => {
    const result = await poolWith(0).run(runOpts());
    expect(result.error).toBeUndefined();
    expect(hoisted.prepareCalls[0]).not.toHaveProperty("opencodeCommandTimeout");
    expect(serverCommand()).not.toContain("HUNDREDFOLD_OPENCODE_COMMAND_TIMEOUT_MS");
  });
});

