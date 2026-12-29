import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The install opencode 1.x waits for before a first turn, run ahead of it: against a stand-in binary whose `models`
 * fills the config folder only when the test releases it, as the real one does only when npm is done.
 */

vi.mock("../../shared/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
// Which sessions are department-scoped, and where: none unless a test says so.
const scoped = vi.hoisted(() => new Map<string, { department: string; stageDir: string; skills: string[] }>());
vi.mock("../opencode-scoped-session.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../opencode-scoped-session.js")>()),
  scopedOpencodeSpecFor: (sessionId: string | undefined) => (sessionId ? scoped.get(sessionId) : undefined),
}));

import { clearOpencodeVersionCache } from "../../shared/opencode-bin-version.js";
import type { HundredfoldConfig, StreamDelta } from "../../shared/types.js";
import { OpencodeEngine } from "../opencode.js";
import type { OpencodeServerPool } from "../opencode-server.js";
import { OpencodeSupportInstall, SUPPORT_INSTALL_NOTICE } from "../opencode-support-install.js";

const saved = { ...process.env };
let root: string;
let configDir: string;
let support: OpencodeSupportInstall | undefined;

/** A stand-in opencode. `models` records itself, takes the install lock, and waits for the release file. */
function fakeOpencode(version: string): string {
  const bin = path.join(root, `opencode-${version}`);
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const dir = ${JSON.stringify(configDir)};
if (process.argv[2] === "--version") { console.log(${JSON.stringify(version)}); process.exit(0); }
if (process.argv[2] === "run") { console.log(JSON.stringify({ type: "text", sessionID: "ses_1", part: { id: "p1", type: "text", text: "hi" } })); process.exit(0); }
fs.appendFileSync(${JSON.stringify(path.join(root, "runs"))}, JSON.stringify({ pid: process.pid, config: fs.readFileSync(process.env.OPENCODE_CONFIG, "utf8"), noProject: process.env.OPENCODE_DISABLE_PROJECT_CONFIG }) + "\\n");
if (!fs.existsSync(${JSON.stringify(path.join(root, "no-lock"))})) {
  const lock = path.join(process.env.XDG_STATE_HOME, "opencode", "locks", crypto.createHash("sha1").update("npm-install:" + dir).digest("hex") + ".lock");
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, "meta.json"), "{}");
}
setInterval(() => {
  const release = ${JSON.stringify(path.join(root, "release"))};
  if (!fs.existsSync(release)) return;
  if (fs.readFileSync(release, "utf8") === "install") {
    fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package-lock.json"), JSON.stringify({ packages: { "": { dependencies: { "@opencode-ai/plugin": "1.19.6" } } } }));
  }
  process.exit(0);
}, 20);
`, { mode: 0o755 });
  return bin;
}

const release = (how: "install" | "fail") => fs.writeFileSync(path.join(root, "release"), how);
const runs = (): Array<{ pid: number; config: string; noProject: string }> =>
  fs.existsSync(path.join(root, "runs")) ? fs.readFileSync(path.join(root, "runs"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function supportFor(bin: string, extra: { timeoutMs?: number; noticeEveryMs?: number; headStartMs?: number } = {}): OpencodeSupportInstall {
  const config = { engines: { opencode: { bin } } } as unknown as HundredfoldConfig;
  support = new OpencodeSupportInstall({ config: () => config, ...extra });
  return support;
}

function writeFolder(files: Record<string, unknown>): void {
  fs.mkdirSync(path.join(configDir, "node_modules"), { recursive: true });
  for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(configDir, name), JSON.stringify(value));
}

const locked = (...names: string[]) => ({ packages: { "": { dependencies: Object.fromEntries(names.map((name) => [name, "1"])) } } });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-support-"));
  configDir = path.join(root, "config", "opencode");
  process.env.HOME = root;
  process.env.XDG_CONFIG_HOME = path.join(root, "config");
  process.env.XDG_STATE_HOME = path.join(root, "state");
  delete process.env.OPENCODE_CONFIG_DIR;
  delete process.env.OPENCODE_PURE;
  clearOpencodeVersionCache();
});

afterEach(() => {
  support?.stop();
  support = undefined;
  scoped.clear();
  process.env = { ...saved };
  fs.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("the opencode 1.x plugin support install", () => {
  it("is pending until the config folder holds what opencode wants in it", () => {
    const install = supportFor(fakeOpencode("1.19.6"));
    expect(install.pending()).toBe(true);
    writeFolder({ "package-lock.json": locked("@opencode-ai/plugin") });
    expect(install.pending()).toBe(false);
    // A package of the person's own that the lockfile lacks makes opencode install again.
    writeFolder({ "package.json": { dependencies: { "left-pad": "1" } } });
    expect(install.pending()).toBe(true);
  });

  it("is not pending with OPENCODE_PURE, which loads no plugin to wait for", () => {
    process.env.OPENCODE_PURE = "1";
    expect(supportFor(fakeOpencode("1.19.6")).pending()).toBe(false);
  });

  it("runs once for every turn that waits, with a plugin staged, and says so until it is done", async () => {
    const install = supportFor(fakeOpencode("1.19.6"), { noticeEveryMs: 20 });
    let notices = 0;
    let done = 0;
    const turns = [1, 2].map(() => install.wait(undefined, { onWaiting: () => notices++ }).then(() => done++));
    await vi.waitFor(() => expect(notices).toBeGreaterThan(4));
    expect(done).toBe(0);
    release("install");
    await Promise.all(turns);
    expect(runs()).toHaveLength(1);
    expect(JSON.parse(runs()[0]!.config).plugin.length).toBeGreaterThan(0);
    expect(runs()[0]!.noProject).toBe("1");
    expect(install.pending()).toBe(false);
  });

  it("does nothing for OpenCode 2, and once it has read one does not count an install as pending", async () => {
    const onWaiting = vi.fn();
    const install = supportFor(fakeOpencode("2.0.32"));
    await install.wait(undefined, { onWaiting });
    expect(install.pending()).toBe(false);
    expect(onWaiting).not.toHaveBeenCalled();
    expect(runs()).toHaveLength(0);
  });

  it("does not hold later turns for an install that did not finish", async () => {
    const install = supportFor(fakeOpencode("1.19.6"));
    release("fail");
    await install.wait(undefined);
    const onWaiting = vi.fn();
    await install.wait(undefined, { onWaiting });
    expect(onWaiting).not.toHaveBeenCalled();
    expect(runs()).toHaveLength(1);
  });

  it("gives up on a run past its time limit", async () => {
    await supportFor(fakeOpencode("1.19.6"), { timeoutMs: 1_500 }).wait(undefined);
    expect(alive(runs()[0]!.pid)).toBe(false);
  });

  it("leaves no process behind when the gateway stops", async () => {
    const install = supportFor(fakeOpencode("1.19.6"));
    const turn = install.wait(undefined);
    await vi.waitFor(() => expect(runs()).toHaveLength(1));
    install.stop();
    await turn;
    expect(alive(runs()[0]!.pid)).toBe(false);
  });

  it("ends one caller's wait on its signal and leaves the run going", async () => {
    const install = supportFor(fakeOpencode("1.19.6"));
    const abort = new AbortController();
    const turn = install.wait(undefined, { signal: abort.signal });
    await vi.waitFor(() => expect(runs()).toHaveLength(1));
    abort.abort();
    await turn;
    expect(alive(runs()[0]!.pid)).toBe(true);
  });

  it("is under way, holding the lock, by the time prepare resolves", async () => {
    await supportFor(fakeOpencode("1.19.6")).prepare();
    expect(runs()).toHaveLength(1);
    expect(alive(runs()[0]!.pid)).toBe(true);
  });

  it("does not take the lock a killed run left behind for this run's", async () => {
    const lock = path.join(root, "state", "opencode", "locks", `${createHash("sha1").update(`npm-install:${configDir}`).digest("hex")}.lock`);
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, "meta.json"), "{}");
    const before = new Date(Date.now() - 30_000);
    fs.utimesSync(path.join(lock, "meta.json"), before, before);
    fs.writeFileSync(path.join(root, "no-lock"), "");
    const install = supportFor(fakeOpencode("1.19.6"), { headStartMs: 800 });
    const started = Date.now();
    await install.prepare();
    expect(Date.now() - started).toBeGreaterThanOrEqual(800);
  });
});

describe.skipIf(process.platform === "win32")("an opencode turn that arrives before the install has finished", () => {
  const turnOpts = (bin: string, deltas: StreamDelta[]) =>
    ({ sessionId: "support-turn", prompt: "hello", cwd: root, bin, model: "opencode/big-pickle", onStream: (delta: StreamDelta) => deltas.push(delta) });

  it("says what it is waiting for, then runs", async () => {
    const bin = fakeOpencode("1.19.6");
    const engine = new OpencodeEngine({ support: supportFor(bin) });
    const deltas: StreamDelta[] = [];
    const turn = engine.run(turnOpts(bin, deltas));
    await vi.waitFor(() => expect(deltas).toContainEqual({ type: "status", content: SUPPORT_INSTALL_NOTICE }));
    expect(engine.isAlive("support-turn")).toBe(true);
    release("install");
    expect((await turn).result).toBe("hi");
  });

  it("can be stopped while it waits, and then starts no opencode of its own", async () => {
    const bin = fakeOpencode("1.19.6");
    const engine = new OpencodeEngine({ support: supportFor(bin) });
    const deltas: StreamDelta[] = [];
    const turn = engine.run(turnOpts(bin, deltas));
    await vi.waitFor(() => expect(deltas.length).toBeGreaterThan(0));
    engine.kill("support-turn", "Interrupted by the operator");
    expect(await turn).toMatchObject({ result: "", error: "Interrupted by the operator" });
    expect(engine.isAlive("support-turn")).toBe(false);
  });

  // The install runs in the Hundredfold home, where a scoped session may never be (spawn-cwd-sites.test.ts).
  it("never starts or waits for the install on a department-scoped turn", async () => {
    // OpenCode 2, the only kind a scoped turn is let onto; the install's own answer is forced to "pending" all the same.
    const bin = fakeOpencode("2.0.32");
    scoped.set("support-turn", { department: "research", stageDir: root, skills: [] });
    const install = { pending: vi.fn(() => true), wait: vi.fn(async () => {}) };
    const servers = { size: () => 0, acquire: vi.fn(async () => { throw new Error("no server in this test"); }) };
    const engine = new OpencodeEngine({ support: install, mode: () => "server", servers: servers as unknown as OpencodeServerPool });
    await engine.run(turnOpts(bin, []));
    // Past the scoped gate and on to its server, so it was not merely refused before the question came up.
    expect(servers.acquire).toHaveBeenCalled();
    expect(install.pending).not.toHaveBeenCalled();
    expect(install.wait).not.toHaveBeenCalled();
  });

  it.each([
    ["server", "interrupted"],
    ["run", "unsupported"],
  ] as const)("in %s mode answers a new message's cut as %s", async (mode, outcome) => {
    const bin = fakeOpencode("1.19.6");
    // No server is ever asked for: the turn is cut before it has one.
    const engine = new OpencodeEngine({ support: supportFor(bin), mode: () => mode, servers: { size: () => 0 } as unknown as OpencodeServerPool });
    const deltas: StreamDelta[] = [];
    const turn = engine.run(turnOpts(bin, deltas));
    await vi.waitFor(() => expect(deltas.length).toBeGreaterThan(0));
    expect(await engine.interruptAtToolBoundary("support-turn", "A new message arrived", { waitMs: 100, beforeAbort: () => false })).toBe(mode === "server" ? "over" : "unsupported");
    expect(await engine.interruptAtToolBoundary("support-turn", "A new message arrived", { waitMs: 100 })).toBe(outcome);
    if (mode === "run") engine.kill("support-turn");
    expect((await turn).result).toBe("");
  });
});
