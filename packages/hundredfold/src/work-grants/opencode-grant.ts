/**
 * What Hundredfold's OpenCode plugins do to a shell command on a host with a backend: run a heavy one
 * through a grant, and give a granted one the time its wait and its run may take
 * (contracts/gateway.md, "Heavy commands" and "Long waits").
 *
 * Loaded by the plugins inside OpenCode, from this install's `dist/`. A session is on such a host when
 * it was given the gateway's id.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { grantAt, unquote } from "./grant-line.js";
import { grantsStateDir, readHostHealth, readPolicies } from "./host-state.js";
import { readShellLine } from "./shell-line.js";
import { GRANT_ENV, type HeavyRule, type HostPolicy } from "./types.js";
import { heavyRuleFor, heavyRulesIn, wrap } from "./wrap.js";

/** A shell call's input, as either OpenCode tool takes it. */
export interface ShellCallInput {
  command?: unknown;
  timeout?: unknown;
  background?: unknown;
}

const MINUTE_MS = 60_000;
const DEFAULT_WAIT_MINUTES = 25;
const DEFAULT_RUN_MINUTES = 60;
const MARGIN_MS = 5 * MINUTE_MS;
/** The longest OpenCode 2.6 and later keeps a command in the foreground. */
const LONGEST_FOREGROUND_MS = 10 * MINUTE_MS;
const UNIT_MS: Record<string, number> = { s: 1_000, m: MINUTE_MS, h: 60 * MINUTE_MS };

/** `90m`, `2h`, `30s` or a bare number of minutes, as `grant run` reads them; undefined for anything else. */
function durationMs(text: string | undefined): number | undefined {
  const found = /^(\d+(?:\.\d+)?)([smh])?$/.exec(text?.trim() ?? "");
  return found ? Number(found[1]) * UNIT_MS[found[2] ?? "m"]! : undefined;
}

interface GrantRunCall {
  /** `--wait`, `--time` and `--shell`, where given. */
  options: ReadonlyMap<string, string>;
  command: string[];
}

const TAKES_VALUE: ReadonlySet<string> = new Set(["--cpus", "--time", "--wait", "--shell"]);

/** The `grant run` that the words of one command are, or null. */
function grantRunCall(words: readonly string[]): GrantRunCall | null {
  const grant = grantAt(words);
  if (grant < 0 || unquote(words[grant + 1] ?? "") !== "run") return null;
  const options = new Map<string, string>();
  for (let at = grant + 2; at < words.length; at++) {
    const word = words[at]!;
    if (word === "--") return { options, command: words.slice(at + 1) };
    if (!word.startsWith("-")) return { options, command: words.slice(at) };
    const equals = word.indexOf("=");
    const name = equals < 0 ? word : word.slice(0, equals);
    if (equals >= 0) options.set(name, word.slice(equals + 1));
    else if (TAKES_VALUE.has(name)) options.set(name, words[++at] ?? "");
  }
  return { options, command: [] };
}

/** Every `grant run` in a line. A line too involved to read is split roughly: all that is wanted is to find them. */
function grantRunsIn(line: string): GrantRunCall[] {
  const commands = readShellLine(line) ?? line.split(/[;&|\n]+/).map((part) => part.trim().split(/\s+/));
  return commands.flatMap((words) => grantRunCall(words) ?? []);
}

export const isGranted = (line: unknown): boolean => typeof line === "string" && grantRunsIn(line).length > 0;

/** How long one granted run may take, its wait included: what was asked, else the gateway's policy for this host. */
function waitAndRunMs(call: GrantRunCall, policy: HostPolicy | undefined): number {
  const wait = durationMs(call.options.get("--wait")) ?? (policy?.waitMinutes ?? DEFAULT_WAIT_MINUTES) * MINUTE_MS;
  const asked = durationMs(call.options.get("--time"));
  if (asked !== undefined) return wait + asked;
  const otherwise = policy?.runMinutes ?? DEFAULT_RUN_MINUTES;
  const rules: readonly HeavyRule[] = policy?.heavy ?? [];
  const script = call.options.get("--shell");
  const single = script === undefined ? heavyRuleFor(call.command, rules) : undefined;
  const matched = script === undefined ? (single ? [single] : []) : heavyRulesIn(script, rules);
  const minutes = matched.length ? Math.max(...matched.map((rule) => rule.runMinutes ?? otherwise)) : otherwise;
  return wait + minutes * MINUTE_MS;
}

/**
 * The timeout a shell call with a grant in it is given, or null for one without. The gateway caps the
 * wait of a session whose turn cannot outlast OpenCode's own foreground limit; such a command gets
 * all of that limit, and no more.
 */
function grantedTimeoutMs(line: string, policy: HostPolicy | undefined, env: NodeJS.ProcessEnv): number | null {
  const calls = grantRunsIn(line);
  if (calls.length === 0) return null;
  if (env[GRANT_ENV.maxWaitMinutes]) return LONGEST_FOREGROUND_MS;
  return Math.round(calls.reduce((total, call) => total + waitAndRunMs(call, policy), MARGIN_MS));
}

/** The first `node` on the path: inside OpenCode, `process.execPath` is OpenCode's own binary. */
function nodeOnPath(env: NodeJS.ProcessEnv): string | null {
  for (const folder of (env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue;
    const file = path.join(folder, "node");
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {
      // Not here.
    }
  }
  return null;
}

/** The words that start this install's `hundredfold`, or none where a line is not to be rewritten. */
function ownCli(env: NodeJS.ProcessEnv): string[] {
  const node = process.platform === "win32" ? null : nodeOnPath(env);
  return node ? [node, fileURLToPath(new URL("../../bin/hundredfold.js", import.meta.url))] : [];
}

function policyOf(stateDir: string, gateway: string): HostPolicy | undefined {
  try {
    return readPolicies(stateDir).get(gateway);
  } catch {
    return undefined;
  }
}

/** Whether heavy commands are rewritten here: wrapping is on, and the host can take grants. */
const wraps = (policy: HostPolicy, stateDir: string): boolean =>
  policy.wrap && (policy.backend === "command" || readHostHealth(stateDir)?.state === "ready");

/** Rewrites one shell call's input in place. It is left as it is off a host with a backend. */
export function applyGrant(input: ShellCallInput, env: NodeJS.ProcessEnv = process.env, stateDir: string = grantsStateDir()): void {
  const gateway = env[GRANT_ENV.gateway];
  if (!gateway || typeof input.command !== "string") return;
  const policy = policyOf(stateDir, gateway);
  if (policy && wraps(policy, stateDir)) input.command = wrap(input.command, policy.heavy, ownCli(env))?.line ?? input.command;
  // A background command holds no turn, and has no timeout to run out.
  if (input.background === true) return;
  const timeout = grantedTimeoutMs(input.command as string, policy, env);
  if (timeout !== null) input.timeout = timeout;
}
