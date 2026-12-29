/**
 * The one place an engine start is given its allowance: every local start passes its command through
 * {@link sessionLaunch}, and every remote one gets {@link remoteSessionPrelude} in front of its `exec`.
 *
 * While work grants are off for a host, the command and environment are left exactly as they were.
 */
import fs from "node:fs";
import path from "node:path";
import { envName } from "../shared/codename-env.js";
import { sessionPrelude } from "./session-prelude.js";
import type { GrantBackend } from "./types.js";

/** What a start on a host with a backend is told. */
export interface SessionGrants {
  /** This gateway's id on the hosts it shares. */
  gateway: string;
  /** What it has on that host. */
  backend: GrantBackend;
}

const LOCAL = "local";

let read = (_host: string): SessionGrants | null => null;

/** The gateway says which hosts have a backend; until it does, none has. */
export function setSessionGrantsReader(reader: (host: string) => SessionGrants | null): void {
  read = reader;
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
  const grants = read(LOCAL);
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
  const grants = sessionId ? read(host) : null;
  return grants ? `{ ${sessionPrelude({ ...grants, sessionId: sessionId! })}\n} && ` : "";
}
