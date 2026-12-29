/**
 * The one place an engine start is given its allowance: every local start passes its command through
 * {@link sessionLaunch}, and every remote one gets {@link remoteSessionPrelude} in front of its `exec`.
 *
 * While work grants are off for a host, the command and environment are left exactly as they were.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { envName } from "../shared/codename-env.js";
import type { HostWrapping } from "./claude-hook.js";
import { recordScoped } from "./scoped-sessions.js";
import { newRandom, sessionPrelude, sessionUnit } from "./session-prelude.js";
import { GRANT_ENV, type GrantBackend } from "./types.js";

/** What a start on a host with a backend is told. */
export interface SessionGrants {
  /** This gateway's id on the hosts it shares. */
  gateway: string;
  /** What it has on that host. */
  backend: GrantBackend;
  /** What a heavy command there is rewritten with: null while wrapping is off or the host is not ready. */
  wrap: HostWrapping | null;
}

const LOCAL = "local";
/** Leaves a capped wait time to answer inside OpenCode's ten minutes in the foreground. */
const CAPPED_WAIT_MINUTES = 4;

let read: ((host: string) => SessionGrants | null) | null = null;

/**
 * The gateway says what each host has: null while the feature, or that host's backend, is off. `host` is
 * `local` or a remote destination as `ssh` takes it. Until a reader is given, no host has anything, and
 * every start, hook reply and stop is as it was.
 */
export function setSessionGrantsReader(reader: ((host: string) => SessionGrants | null) | null): void {
  read = reader;
}

/** What a session start on `host` is told, or null while it has no backend. */
export function sessionGrants(host: string = LOCAL): SessionGrants | null {
  return read?.(host) ?? null;
}

/**
 * `dash`, which `sh` usually is, drops environment variables whose names are not shell names. `bash` keeps
 * them, and with `-p` reads no start-up file and takes no function from the environment.
 */
const BASH = ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"];

let localShell: { bin: string; flags: string[] } | undefined;

function shell(): { bin: string; flags: string[] } {
  localShell ??= ((bash) => (bash ? { bin: bash, flags: ["-p", "-c"] } : { bin: "/bin/sh", flags: ["-c"] }))(BASH.find((file) => fs.existsSync(file)));
  return localShell;
}

export interface EngineLaunch {
  bin: string;
  args: string[];
}

/** What starts `hundredfold` on this machine: the Node the gateway runs on, and this install's script. */
const ownCli = (): string[] => [process.execPath, fileURLToPath(new URL("../../bin/hundredfold.js", import.meta.url))];

/** The prelude of one start, noting a session that is about to ask for a scope. */
function preludeFor(host: string, sessionId: string, { gateway, backend, wrap }: SessionGrants): string {
  const start = { gateway, backend, sessionId, random: newRandom(), cli: host === LOCAL ? ownCli() : wrap?.cli };
  if (backend === "enforced") recordScoped(sessionId, host, sessionUnit(start));
  return sessionPrelude(start);
}

/** Whether spawning `bin` with `env` would find something to run. */
function found(bin: string, env: Record<string, string | undefined>): boolean {
  if (bin.includes(path.sep)) return fs.existsSync(path.isAbsolute(bin) ? bin : path.resolve(bin));
  return (env.PATH ?? "").split(path.delimiter).some((folder) => folder !== "" && fs.existsSync(path.join(folder, bin)));
}

/**
 * The command to spawn for a local engine start. The shell `exec`s the engine, so its pid, arguments
 * and terminal are the ones the caller gets. Windows has no prelude: `env`, the child's environment,
 * is given the gateway id instead.
 */
export function sessionLaunch(bin: string, args: string[], sessionId: string | undefined, env?: Record<string, string | undefined>): EngineLaunch {
  const grants = sessionGrants();
  if (!grants) return { bin, args };
  if (process.platform === "win32") {
    if (env) env[envName("GRANTS_GATEWAY")] = grants.gateway;
    return { bin, args };
  }
  // A missing engine must still fail as a spawn does, not as a shell that could not find it.
  if (!found(bin, env ?? process.env)) return { bin, args };
  const script = `${preludeFor(LOCAL, sessionId ?? "", grants)}\nexec "$@"`;
  const { bin: run, flags } = shell();
  return { bin: run, args: [...flags, script, "sh", bin, ...args] };
}

/** `sh` statements ending `&& `, to put in front of a remote engine's `exec`, or nothing. */
export function remoteSessionPrelude(host: string, sessionId: string | undefined): string {
  const grants = sessionId ? sessionGrants(host) : null;
  return grants ? `{ ${preludeFor(host, sessionId!, grants)}\n} && ` : "";
}

/**
 * What an OpenCode server session is told on a host with a backend. From 2.6 a command still running after ten
 * minutes moves to the background and the turn ends without it, so a grant there does not wait long
 * (contracts/gateway.md, "Long waits").
 */
export function serverWaitCap(host: string | undefined, version: string | undefined): Record<string, string> {
  const [major = 0, minor = 0] = (version ?? "").split(".").map(Number);
  const moves = major > 2 || (major === 2 && minor >= 6);
  return moves && sessionGrants(host) ? { [GRANT_ENV.maxWaitMinutes]: String(CAPPED_WAIT_MINUTES) } : {};
}
