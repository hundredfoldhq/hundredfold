/**
 * What Hundredfold's OpenCode plugins do to a shell command on a host with a backend: run a heavy one
 * through a grant, and give a granted one the time its wait and its run may take
 * (contracts/gateway.md, "Heavy commands" and "Long waits").
 *
 * Loaded by the plugins inside OpenCode, from this install's `dist/`. A session is on such a host when
 * it was given the gateway's id.
 */
import fs from "node:fs";
import { grantAt, roughCommands, unquote } from "./grant-line.js";
import { grantsStateDir, readHostHealth, readPolicies } from "./host-state.js";
import { DEFAULT_RUN_MINUTES, DEFAULT_WAIT_MINUTES } from "./policy.js";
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

/** `grant run`'s own words from `at`: its options, then the command after `--` or from the first other word. */
function optionsAndCommand(words: readonly string[], at: number): GrantRunCall {
  const options = new Map<string, string>();
  for (; at < words.length; at++) {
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

/** The `grant run` that the words of one command are, or null. */
function grantRunCall(words: readonly string[]): GrantRunCall | null {
  const grant = grantAt(words);
  return grant >= 0 && unquote(words[grant + 1] ?? "") === "run" ? optionsAndCommand(words, grant + 2) : null;
}

const callsIn = (commands: readonly string[][]): GrantRunCall[] => commands.flatMap((words) => grantRunCall(words) ?? []);
const roughCallsIn = (line: string): GrantRunCall[] => callsIn(roughCommands(line).map((words) => words.map(unquote)));

/**
 * Every `grant run` in a line. A line the reader does not follow is cut roughly: all that is wanted is to find them.
 * An apostrophe in a comment or a heredoc reads as a quote there and hides what follows, and a comment that ends in a
 * backslash looks like a line that goes on. So the line is read three ways, and the one that shows the most grants counts.
 */
function grantRunsIn(line: string): GrantRunCall[] {
  const commands = readShellLine(line);
  if (commands) return callsIn(commands);
  const joined = line.replace(/\\\n/g, "");
  const readings = [[joined], joined.split("\n"), line.split("\n")].map((parts) => parts.flatMap(roughCallsIn));
  return readings.reduce((most, calls) => (calls.length > most.length ? calls : most));
}

export const isGranted = (line: unknown): boolean => typeof line === "string" && grantRunsIn(line).length > 0;

/** The rules of this host's policy that a granted run falls under. */
function rulesMatched(call: GrantRunCall, rules: readonly HeavyRule[]): HeavyRule[] {
  const script = call.options.get("--shell");
  if (script !== undefined) return heavyRulesIn(script, rules);
  const rule = heavyRuleFor(call.command, rules);
  return rule ? [rule] : [];
}

/** How long the work may run: the longest its rules give it, one left unset counting as the policy's own. */
function runMs(call: GrantRunCall, policy: HostPolicy | undefined): number {
  const otherwise = policy?.runMinutes ?? DEFAULT_RUN_MINUTES;
  const minutes = rulesMatched(call, policy?.heavy ?? []).map((rule) => rule.runMinutes ?? otherwise);
  return (minutes.length ? Math.max(...minutes) : otherwise) * MINUTE_MS;
}

/** How long one granted run may take, its wait included: what was asked, else the gateway's policy for this host. */
function waitAndRunMs(call: GrantRunCall, policy: HostPolicy | undefined): number {
  const wait = durationMs(call.options.get("--wait")) ?? (policy?.waitMinutes ?? DEFAULT_WAIT_MINUTES) * MINUTE_MS;
  return wait + (durationMs(call.options.get("--time")) ?? runMs(call, policy));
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

/**
 * The words that start `hundredfold` here, as the session was given them: inside OpenCode neither
 * `process.execPath` nor whatever `node` is first on the path is known to run it. None, and a line is not rewritten;
 * nor is it when one has gone since the session started, as after an upgrade of Node.
 */
function ownCli(env: NodeJS.ProcessEnv): string[] {
  if (process.platform === "win32") return [];
  try {
    const words = JSON.parse(env[GRANT_ENV.cli] ?? "[]") as unknown;
    return Array.isArray(words) && words.every((word) => typeof word === "string" && fs.existsSync(word)) ? (words as string[]) : [];
  } catch {
    return [];
  }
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

/** OpenCode's shell tool, `bash` in 1.x and `shell` after. */
const SHELL_TOOLS = ["bash", "shell"];
/** What 1.x also holds a shell command to: the files it names outside the project. No version looks at another rule. */
const OUTSIDE = "external_directory";
const HOLD_SHELL = [...SHELL_TOOLS, OUTSIDE];
const names = (pattern: string, tools: readonly string[]): boolean => {
  const glob = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
  return tools.some((tool) => glob.test(tool));
};

type Rule = Record<string, unknown> | null | undefined;

/** One resolved rule: `{permission, pattern, action}` in 1.x, `{action, resource, effect}` after. */
function restricts(rule: Rule): boolean {
  const [tool, effect] = rule?.effect === undefined ? [rule?.permission, rule?.action] : [rule.action, rule.effect];
  if (typeof tool !== "string" || typeof effect !== "string") return true;
  return effect !== "allow" && names(tool, HOLD_SHELL);
}

const asksAboutAll = (rule: Rule, tool: string): boolean => rule?.permission === tool && rule.pattern === "*" && rule.action === "ask";

/**
 * Where 1.x's own rule about files outside the project stands: every agent's list has it, directly after the one about
 * repeated calls, and Hundredfold's way of running OpenCode approves what it asks. The user's own rules come after it,
 * the same rule written by the user included, and count.
 */
const builtInAsk = (rules: readonly Rule[]): number =>
  rules.findIndex((rule, at) => asksAboutAll(rule, OUTSIDE) && asksAboutAll(rules[at - 1], "doom_loop"));

/**
 * Whether the user's rules deny or ask about any shell command or files outside the project, or cannot be read. A wrapped command is one quoted
 * argument, so such a rule would not see what is in it, and the line is left as typed.
 */
async function userRulesHold(rules: () => Promise<unknown>): Promise<boolean> {
  try {
    const list = await rules();
    if (!Array.isArray(list)) return true;
    const known = builtInAsk(list as Rule[]);
    return (list as Rule[]).some((rule, at) => at !== known && restricts(rule));
  } catch {
    return true;
  }
}

/** The line to run in place of `line`: through a grant where it is heavy, this host takes it, and no rule forbids. */
async function rewritten(line: string, rules: () => Promise<unknown>, policy: HostPolicy | undefined, env: NodeJS.ProcessEnv, stateDir: string): Promise<string> {
  if (!policy || !wraps(policy, stateDir)) return line;
  const wrapped = wrap(line, policy.heavy, ownCli(env));
  return !wrapped || (await userRulesHold(rules)) ? line : wrapped.line;
}

/**
 * Rewrites one shell call's input in place. It is left as it is off a host with a backend. The state folder is the
 * one the prelude found: inside OpenCode, `os.userInfo()` gives `$HOME` for the account's home. `rules` gives the
 * resolved permission rules of the session and the agent that made the call.
 */
export async function applyGrant(
  input: ShellCallInput,
  rules: () => Promise<unknown>,
  env: NodeJS.ProcessEnv = process.env,
  stateDir: string = env[GRANT_ENV.stateDir] || grantsStateDir(),
): Promise<void> {
  const gateway = env[GRANT_ENV.gateway];
  if (!gateway || typeof input.command !== "string") return;
  const policy = policyOf(stateDir, gateway);
  const line = await rewritten(input.command, rules, policy, env, stateDir);
  input.command = line;
  // A background command holds no turn, and has no timeout to run out.
  if (input.background === true) return;
  const timeout = grantedTimeoutMs(line, policy, env);
  if (timeout !== null) input.timeout = timeout;
}
