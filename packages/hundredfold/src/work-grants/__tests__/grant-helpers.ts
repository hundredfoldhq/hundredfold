import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { newGatewayId, writePolicy } from "../host-state.js";
import type { GrantRow, HostPolicy } from "../types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const HARNESS = path.join(here, "grant-harness.mjs");
const EARLY_ENDING = path.join(here, "early-ending.mjs");
export const STAND_IN = path.join(here, "stand-in.mjs");

export function policy(changes: Partial<HostPolicy> = {}): HostPolicy {
  return {
    version: 1, backend: "enforced", grantCpus: 4, grantSize: 2, sessionCpus: 1, sessionsCpus: 4, containerCpus: 1,
    atOnce: null, waitMinutes: 1, runMinutes: 2, command: null, wrap: true, heavy: [], ...changes,
  };
}

export const commandPolicy = (changes: Partial<HostPolicy> = {}): HostPolicy =>
  policy({ backend: "command", command: [process.execPath, STAND_IN], ...changes });

export interface Finished {
  status: number;
  stdout: string;
  stderr: string;
}

export interface Running {
  child: ChildProcess;
  done: Promise<Finished>;
  stderr(): string;
}

/** A test host: a state folder of its own, unit names of its own, and nothing of this process's session in the environment. */
export class TestHost {
  readonly root = fs.mkdtempSync(path.join(os.tmpdir(), "grants-host-"));
  readonly stateDir = path.join(this.root, "state");
  readonly unitPrefix = `hfwgtest${process.pid}x${Math.random().toString(36).slice(2, 7)}`;
  readonly gateway = newGatewayId();
  private readonly children: ChildProcess[] = [];

  env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    const { PATH, HOME, XDG_RUNTIME_DIR, SystemRoot, TEMP, TMP } = process.env;
    return { PATH, HOME, XDG_RUNTIME_DIR, SystemRoot, TEMP, TMP, HUNDREDFOLD_GRANTS_GATEWAY: this.gateway, ...extra };
  }

  setPolicy(value: HostPolicy, gateway = this.gateway): void {
    writePolicy(this.stateDir, gateway, value);
  }

  hostJson(): string {
    return JSON.stringify({ stateDir: this.stateDir, unitPrefix: this.unitPrefix, cpus: 8, pollMs: 100, grace: { intMs: 1500, termMs: 500 } });
  }

  /** The words that run one harness command, for a test that starts it under something else. */
  words(args: string[]): string[] {
    return [process.execPath, HARNESS, this.hostJson(), ...args];
  }

  start(args: string[], options: { env?: NodeJS.ProcessEnv; input?: string; before?: string[] } = {}): Running {
    const [bin, ...rest] = [...(options.before ?? []), ...this.words(args)];
    // A process group of its own, so that dispose takes what it started with it.
    const child = spawn(bin, rest, { env: this.env(options.env), cwd: this.root, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    this.children.push(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdin.end(options.input ?? "");
    const done = new Promise<Finished>((resolve) => {
      child.on("close", (code, signal) => resolve({ status: code ?? (signal ? -1 : 0), stdout, stderr }));
    });
    return { child, done, stderr: () => stderr };
  }

  run(flags: Record<string, unknown>, words: string[], options: Parameters<TestHost["start"]>[1] = {}): Running {
    return this.start(["run", JSON.stringify(flags), ...words], options);
  }

  /** One harness command as the foreground job of a terminal of its own. */
  async terminal(args: string[], env: NodeJS.ProcessEnv = {}) {
    const { spawn: open } = await import("node-pty");
    const [bin, ...rest] = this.words(args);
    const pty = open(bin, rest, { cwd: this.root, env: this.env(env) as Record<string, string> });
    let output = "";
    pty.onData((chunk) => (output += chunk));
    // A command ended by a Ctrl-C before it could listen has no status of its own: a shell would show 130.
    const done = new Promise<number>((resolve) => pty.onExit(({ exitCode, signal }) => resolve(signal ? 128 + signal : exitCode)));
    return { done, output: () => output, interrupt: () => pty.write("\x03") };
  }

  /** Makes the process that starts `before` be told `ending` just before, and see it only `busyMs` after. */
  early(ending: NodeJS.Signals | "cancel", before: string, busyMs: number): NodeJS.ProcessEnv {
    return {
      NODE_OPTIONS: `--import=${pathToFileURL(EARLY_ENDING).href}`,
      EARLY_BEFORE: before,
      EARLY_ENDING: ending,
      EARLY_BUSY_MS: String(busyMs),
      EARLY_HARNESS: JSON.stringify([HARNESS, this.hostJson()]),
    };
  }

  async rows(): Promise<GrantRow[]> {
    const { default: Database } = await import("better-sqlite3");
    const { GRANT_SELECT } = await import("../host-state.js");
    const database = new Database(path.join(this.stateDir, "grants.db"));
    try {
      return database.prepare(`SELECT ${GRANT_SELECT} FROM grants ORDER BY seq`).all() as GrantRow[];
    } finally {
      database.close();
    }
  }

  dispose(): void {
    for (const child of this.children) {
      try {
        if (process.platform === "win32") child.kill("SIGKILL");
        else process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        // The whole group has already ended.
      }
    }
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

export async function until<T>(found: () => T | Promise<T>, timeoutMs = 10_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await found();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A shell line that says it ran, so a test can count the times. */
export const mark = (file: string) => `echo ran >> '${file}'`;
export const marks = (file: string): number => (fs.existsSync(file) ? fs.readFileSync(file, "utf-8").split("\n").filter(Boolean).length : 0);
