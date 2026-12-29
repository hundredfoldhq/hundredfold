/**
 * The one place an engine start is given its allowance: every local start passes its command through
 * {@link sessionLaunch}, and every remote one gets {@link remoteSessionPrelude} in front of its `exec`.
 *
 * While work grants are off for a host, the command and environment are left exactly as they were.
 */
import fs from "node:fs";
import path from "node:path";
import { envName } from "../shared/codename-env.js";
import type { HostWrapping } from "./claude-hook.js";
import { sessionPrelude } from "./session-prelude.js";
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

/** Whether the gateway has said anything about hosts at all. */
export const sessionGrantsConnected = (): boolean => read !== null;

/** What a session start on `host` is told, or null while it has no backend. */
export function sessionGrants(host: string = LOCAL): SessionGrants | null {
  return read?.(host) ?? null;
}

export interface EngineLaunch {
  bin: string;
  args: string[];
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
  if (path.isAbsolute(bin) && !fs.existsSync(bin)) return { bin, args };
  const script = `${sessionPrelude({ ...grants, sessionId: sessionId ?? "" })}\nexec "$@"`;
  return { bin: "/bin/sh", args: ["-c", script, "sh", bin, ...args] };
}

/** `sh` statements ending `&& `, to put in front of a remote engine's `exec`, or nothing. */
export function remoteSessionPrelude(host: string, sessionId: string | undefined): string {
  const grants = sessionId ? sessionGrants(host) : null;
  return grants ? `{ ${sessionPrelude({ ...grants, sessionId: sessionId! })}\n} && ` : "";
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
