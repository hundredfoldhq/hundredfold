import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { killProcessTree } from "./windows-spawn.js";

/**
 * A private `opencode serve`, started to read something from it and stopped once it has answered: loopback only, behind
 * a password of its own. For what a one-shot command cannot say because it answers before the server has loaded.
 */

/** How long a server may take to stop before it is killed. */
const STOP_GRACE_MS = 1_000;

/** `GET <route>` on the private server, as parsed JSON. Rejects on a refusal, and once the time is up. */
export type ServerRead = (route: string) => Promise<unknown>;

/** Servers started and not yet gone. */
const live = new Set<ChildProcess>();
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** The whole group: npm's `opencode` was a Node script until 1.16, which starts the real one and does not pass a signal on. */
function signalServer(server: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform === "win32") return killProcessTree(server);
  try {
    if (server.pid) process.kill(-server.pid, signal);
  } catch {
    /* already gone */
  }
}

/** `serve` never exits by itself, and in a group of its own it gets neither the terminal's Ctrl-C nor its parent's end. */
function killAll(): void {
  for (const server of live) signalServer(server, "SIGKILL");
}

function onSignal(signal: NodeJS.Signals): void {
  killAll();
  for (const name of SIGNALS) process.off(name, onSignal);
  // Listening took the signal's default away: with nobody else handling it, give it back.
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

function track(server: ChildProcess): void {
  if (live.size === 0) {
    process.on("exit", killAll);
    for (const name of SIGNALS) process.on(name, onSignal);
  }
  live.add(server);
  const gone = (): void => {
    if (!live.delete(server) || live.size > 0) return;
    process.off("exit", killAll);
    for (const name of SIGNALS) process.off(name, onSignal);
  };
  // `close`, not `exit`: it waits for whoever holds the server's stdout, a wrapper's child included.
  server.once("close", gone);
  server.once("error", gone);
}

function stopServer(server: ChildProcess): void {
  if (!live.has(server)) return;
  signalServer(server, "SIGTERM");
  const kill = setTimeout(() => signalServer(server, "SIGKILL"), STOP_GRACE_MS);
  kill.unref();
  server.once("close", () => clearTimeout(kill));
}

/** The address a `serve` prints once it listens; rejects when it exits first or the time is up. */
function listeningUrl(server: ChildProcess, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let printed = "";
    server.stdout?.on("data", (chunk: Buffer) => {
      printed += chunk.toString();
      const url = /listening on (http:\/\/\S+)\s/.exec(printed)?.[1];
      if (url) resolve(url);
    });
    server.once("error", reject);
    server.once("close", (code) => reject(new Error(`opencode serve exited with code ${code}`)));
    signal.addEventListener("abort", () => reject(new Error("opencode serve did not answer in time")), { once: true });
  });
}

/** Ask a private server of `bin`, within `timeoutMs`. `env` is the child's whole environment. */
export async function askServer<T>(bin: string, env: NodeJS.ProcessEnv, timeoutMs: number, ask: (read: ServerRead) => Promise<T>): Promise<T> {
  const password = randomBytes(24).toString("hex");
  const signal = AbortSignal.timeout(timeoutMs);
  const server = spawn(bin, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...env, OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: password },
    detached: process.platform !== "win32",
  });
  track(server);
  try {
    const url = await listeningUrl(server, signal);
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    return await ask(async (route) => {
      const res = await fetch(url + route, { headers: { authorization }, signal });
      if (!res.ok) throw new Error(`GET ${route} answered ${res.status}`);
      return await res.json();
    });
  } finally {
    stopServer(server);
  }
}
