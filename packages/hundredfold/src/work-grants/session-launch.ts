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
import { logger } from "../shared/logger.js";
import type { HostWrapping } from "./claude-hook.js";
import { noteScope } from "./scoped-sessions.js";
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
  /**
   * The absolute words that start `hundredfold` on a remote host, once it has said them, whether or not it is ready or
   * wraps now: a session outlives both. The gateway knows its own machine's.
   */
  cli?: readonly string[];
  /** False where the host's last answer gave sessions no limit, so that a start gets no scope there. Unset while it has not said. */
  limited?: boolean;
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
 * them, and with `-p` takes no function and no start-up file from the environment. `--norc` is for `~/.bashrc`, which it
 * otherwise reads even for one command when it is the first shell and its input is a socket, as Node's pipes are, or came
 * over `ssh`: what that file exports or prints is not the session's.
 */
export const BASH_FLAGS: readonly string[] = ["--norc", "-p", "-c"];
const BASH = ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"];

let localShell: { bin: string; flags: readonly string[] } | undefined;

function shell(): { bin: string; flags: readonly string[] } {
  localShell ??= ((bash) => (bash ? { bin: bash, flags: BASH_FLAGS } : { bin: "/bin/sh", flags: ["-c"] }))(BASH.find((file) => fs.existsSync(file)));
  return localShell;
}

export interface EngineLaunch {
  bin: string;
  args: string[];
}

/** What starts `hundredfold` on this machine: the Node the gateway runs on, and this install's script. */
const ownCli = (): string[] => [process.execPath, fileURLToPath(new URL("../../bin/hundredfold.js", import.meta.url))];

/**
 * What a tool list may deny and leave commands wrapped: the tools `assets/hook-relay.mjs` names, and those Hundredfold
 * takes from every session itself (`claudeDisallowedTools`), which are no rule of the user's.
 */
const HARMLESS = /(?<![^\s,])(?:mcp__[^\s,(]*|WebSearch|Skill|Agent|Task|Workflow|AskUserQuestion|ExitPlanMode)(?:\([^)]*\))?(?![^\s,])/g;
const holdsShell = (list: string): boolean => /[^\s,]/.test(list.replace(HARMLESS, ""));
const SETTINGS_FLAG = /^--settings(?:=([\s\S]*))?$/;
const DENIES_FLAG = /^--disallowed(?:Tools|-tools)(?:=([\s\S]*))?$/;

/** The words after a flag that takes a list, up to the next flag. */
function listAfter(args: readonly string[], at: number): string[] {
  const end = args.findIndex((arg, i) => i > at && arg.startsWith("--"));
  return args.slice(at + 1, end < 0 ? args.length : end);
}

/** Settings as passed: the file they name, or, written out, what keeps a command as typed alone. The rest may hold a key. */
function rulesOf(settings: string): string {
  if (!settings.trimStart().startsWith("{")) return settings;
  try {
    const { permissions, sandbox } = JSON.parse(settings) as { permissions?: { deny?: unknown; ask?: unknown }; sandbox?: { enabled?: unknown } };
    const { deny, ask } = permissions ?? {};
    return JSON.stringify({ permissions: { deny, ask }, ...(sandbox?.enabled ? { sandbox: { enabled: true } } : {}) });
  } catch {
    // Not to be read by the relay either, which then leaves commands as typed.
    return "{";
  }
}

/**
 * What an engine's command line says about the user's permission rules and Claude's sandbox, which the hook relay
 * cannot see: the settings it passes, and whether it denies anything a shell command may be held to. Words after `--` are the message.
 */
export function commandLineRules(args: readonly string[]): { settings: string[]; denies: boolean } {
  const end = args.indexOf("--");
  const flags = end < 0 ? args : args.slice(0, end);
  const settings: string[] = [];
  let denies = false;
  flags.forEach((arg, at) => {
    const passed = SETTINGS_FLAG.exec(arg);
    if (passed) settings.push(rulesOf(passed[1] ?? flags[at + 1] ?? ""));
    const denied = DENIES_FLAG.exec(arg);
    if (denied) denies ||= (denied[1] === undefined ? listAfter(flags, at) : [denied[1]]).some(holdsShell);
  });
  return { settings, denies };
}

/** Notes the scope a start is about to ask for, and now and then drops those that have ended. */
function note(sessionId: string, host: string, unit: string): void {
  const older = noteScope(sessionId, host, unit);
  if (older.length === 0) return;
  // Loaded only here: it reaches the remote hosts, whose module imports this one.
  import("./end-session.js").then(({ forgetEnded }) => forgetEnded(sessionId, host, older)).catch((error: unknown) => {
    logger.warn(`Could not look for ended scopes of session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/** The prelude of one start. One that belongs to no session, as a fork, is nobody's to stop: its scope ends with it. */
function preludeFor(host: string, sessionId: string | undefined, args: readonly string[], { gateway, backend, wrap, cli }: SessionGrants): string {
  const start = {
    gateway, backend, sessionId: sessionId ?? "none", random: newRandom(),
    cli: host === LOCAL ? ownCli() : cli ?? wrap?.cli, commandLine: commandLineRules(args),
  };
  if (backend === "enforced" && sessionId) note(sessionId, host, sessionUnit(start));
  return sessionPrelude(start);
}

/**
 * Whether a session's start on `host` made now gets a scope of its own, which a stop of the session then ends. The host
 * decides that, from its own file. Before its first answer the gateway cannot tell, and says yes: a stop that waits for
 * nothing costs the next message a new server, and one that does not wait for a scope loses what the turn did.
 */
export function startsInScope(host: string = LOCAL): boolean {
  const grants = sessionGrants(host);
  return grants?.backend === "enforced" && grants.limited !== false && !(host === LOCAL && process.platform === "win32");
}

/** Whether spawning `bin` with `env` would find something to run. */
function found(bin: string, env: NodeJS.ProcessEnv = process.env): boolean {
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
  if (!found(bin, env)) return { bin, args };
  const script = `${preludeFor(LOCAL, sessionId, args, grants)}\nexec "$@"`;
  const { bin: run, flags } = shell();
  return { bin: run, args: [...flags, script, "sh", bin, ...args] };
}

/** `sh` statements ending `&& `, to put in front of a remote engine's `exec`, or nothing. */
export function remoteSessionPrelude(host: string, sessionId: string | undefined, args: readonly string[] = []): string {
  const grants = sessionId ? sessionGrants(host) : null;
  return grants ? `{ ${preludeFor(host, sessionId, args, grants)}\n} && ` : "";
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
