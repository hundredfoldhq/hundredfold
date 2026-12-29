/** The `grant` commands, between the command line and the parts that do the work. */

import { grantHost, type GrantHost } from "./host.js";
import { readPolicies, withPoliciesLocked } from "./host-state.js";
import { PolicyError } from "./policy.js";
import { checkAndRecord, checkHost, checkUnusable } from "./check.js";
import { cancelGrant, describeGrants, listGrants } from "./manage.js";
import { runGrant, type RunOptions } from "./run.js";
import { parseSyncRequest, syncHost } from "./sync.js";
import type { CheckReport } from "./types.js";

export interface RunFlags {
  cpus?: string;
  time?: string;
  wait?: string;
  shell?: string;
  auto?: boolean;
}

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000 } as const;

/** `90m`, `2h`, `30s`; a bare number is minutes. */
export function parseDuration(text: string, flag: string): number {
  const found = /^(\d+(?:\.\d+)?)([smh])?$/.exec(text.trim());
  if (!found) throw new Error(`${flag} takes a duration such as 90m, 2h or 30s, not "${text}"`);
  return Number(found[1]) * UNIT_MS[(found[2] ?? "m") as keyof typeof UNIT_MS];
}

function parseCpus(text: string): number {
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`--cpus takes a whole number of at least 1, not "${text}"`);
  return Number(text);
}

export function runOptions(words: string[], flags: RunFlags): RunOptions {
  const shell = flags.shell ?? null;
  if (shell === null ? words.length === 0 : words.length > 0) {
    throw new Error("give the command after --, or one line with --shell");
  }
  return {
    words,
    shell,
    auto: flags.auto === true,
    cpus: flags.cpus === undefined ? null : parseCpus(flags.cpus),
    runMs: flags.time === undefined ? null : parseDuration(flags.time, "--time"),
    waitMs: flags.wait === undefined ? null : parseDuration(flags.wait, "--wait"),
  };
}

/** A mistake in how the command was asked for: said on standard error, with the status shells use for it. */
function misused(host: GrantHost, error: unknown): number {
  host.say((error as Error).message);
  return 2;
}

export async function run(words: string[], flags: RunFlags, host: GrantHost = grantHost()): Promise<number> {
  // Nobody may be left to read our messages: that must not end a grant half-way.
  process.stderr.on("error", () => {});
  let options: RunOptions;
  try {
    options = runOptions(words, flags);
  } catch (error) {
    return misused(host, error);
  }
  return runGrant(host, options);
}

const print = (text: string) => process.stdout.write(`${text}\n`);

export function list(flags: { json?: boolean }, host: GrantHost = grantHost()): number {
  const rows = listGrants(host);
  print(flags.json ? JSON.stringify(rows) : describeGrants(rows, Date.now()));
  return 0;
}

export function cancel(id: string, host: GrantHost = grantHost()): number {
  if (cancelGrant(host, id)) return 0;
  host.say(`no waiting or running grant ${id}`);
  return 1;
}

function describeCheck(report: CheckReport): string {
  return report.items.flatMap((found) => [
    `${found.ok ? "ok     " : "missing"}  ${found.id}: ${found.detail}`,
    ...(found.fix ? [...found.fix.commands, ...(found.fix.note ? [found.fix.note] : [])].map((line) => `           ${line}`) : []),
  ]).join("\n");
}

/** With policies on the host the result is recorded for the next `sync`; without any it is only reported. */
function reportFor(host: GrantHost): CheckReport {
  try {
    if (!readPolicies(host.stateDir).size) return checkHost(host, null);
    // The check sets the sessions' ceiling again, so no policy may change under it.
    return withPoliciesLocked(host.stateDir, () => (
      readPolicies(host.stateDir).size ? checkAndRecord(host).report : checkHost(host, null)
    ));
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error;
    host.say(error.message);
    return checkUnusable(host, error.message);
  }
}

export function check(flags: { json?: boolean }, host: GrantHost = grantHost()): number {
  const report = reportFor(host);
  print(flags.json ? JSON.stringify(report) : describeCheck(report));
  return report.ok ? 0 : 1;
}

async function readStandardInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf-8");
}

export async function sync(host: GrantHost = grantHost()): Promise<number> {
  try {
    print(JSON.stringify(syncHost(host, parseSyncRequest(JSON.parse(await readStandardInput())))));
    return 0;
  } catch (error) {
    return misused(host, error);
  }
}
