/** `grant run`: take a place in the host's queue, wait, run the work on the host's backend. */

import type Database from "better-sqlite3";
import { envName } from "../shared/codename-env.js";
import { redactLargeText } from "../shared/redact.js";
import { CommandNotStarted, runCommandGrant } from "./command-backend.js";
import { assertEnforceable, runInScope, stopGrantScope } from "./enforced.js";
import { isGatewayId, openGrantsDb, readPolicies, writeHostHealth } from "./host-state.js";
import { bootId, hostProbe, type GrantHost } from "./host.js";
import { age } from "./manage.js";
import { insideGrant } from "./nesting.js";
import { effectivePolicy } from "./policy.js";
import { processStartTime } from "./process-identity.js";
import { enterQueue, requestKey, takeTurn, type Budget, type Probe, type Turn } from "./queue.js";
import { endGrant, getGrant, type NewGrant } from "./store.js";
import { stopStrayScopes } from "./strays.js";
import { CANNOT_RUN } from "./supervisor.js";
import { GRANT_ENV, GRANT_EXIT, grantUnitNames, type EffectivePolicy, type GrantRow, type HeavyRule } from "./types.js";
import { onEndSignals, runDirect, type Work } from "./work.js";
import { heavyRuleFor, heavyRulesIn } from "./wrap.js";

export interface RunOptions extends Work {
  /** Fall back to running the work as typed when this host cannot run grants. */
  auto: boolean;
  cpus: number | null;
  runMs: number | null;
  waitMs: number | null;
}

interface Asker {
  gateway: string | null;
  session: string | null;
  employee: string | null;
}

/** A person has no gateway id, and so no session either. */
function askerOf(env: NodeJS.ProcessEnv): Asker {
  const gateway = env[GRANT_ENV.gateway];
  if (!isGatewayId(gateway)) return { gateway: null, session: null, employee: null };
  return { gateway, session: env[envName("SESSION_ID")] ?? null, employee: env[envName("EMPLOYEE")] ?? null };
}

/** This host cannot run grants, and no work ran: the only thing `--auto` falls back on. */
class Unavailable extends Error {}

/** Runs a step that comes before the work, so a failure of it means no work ran. */
async function beforeWork<T>(step: () => T | Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw error instanceof Unavailable ? error : new Unavailable((error as Error).message);
  }
}

const policyFor = (host: GrantHost, gateway: string | null): EffectivePolicy | null =>
  effectivePolicy(readPolicies(host.stateDir), host.cpus, gateway);

function budgetOf(policy: EffectivePolicy): Budget {
  return { backend: policy.backend, size: policy.backend === "command" ? (policy.atOnce ?? Infinity) : policy.grantCpus };
}

interface Request {
  host: GrantHost;
  options: RunOptions;
  asker: Asker;
  policy: EffectivePolicy;
  cpus: number;
  runMs: number;
}

/** The heavy rules this work falls under, of its own gateway: a person has none. */
function rulesFor(host: GrantHost, options: RunOptions, asker: Asker): HeavyRule[] {
  const rules = asker.gateway === null ? [] : (readPolicies(host.stateDir).get(asker.gateway)?.heavy ?? []);
  if (options.shell !== null) return heavyRulesIn(options.shell, rules);
  const rule = heavyRuleFor(options.words, rules);
  return rule ? [rule] : [];
}

/** The largest size and the longest time of the rules matched, one left unset counting as the host's default. */
function ruled(rules: HeavyRule[], policy: EffectivePolicy): { cpus: number; minutes: number } {
  const largest = (values: number[], otherwise: number) => (values.length ? Math.max(...values) : otherwise);
  return {
    cpus: largest(rules.map((rule) => rule.cpus ?? policy.grantSize), policy.grantSize),
    minutes: largest(rules.map((rule) => rule.runMinutes ?? policy.runMinutes), policy.runMinutes),
  };
}

function sizeRequest(host: GrantHost, options: RunOptions, asker: Asker, policy: EffectivePolicy): Request {
  const found = ruled(rulesFor(host, options, asker), policy);
  let cpus = Math.max(1, options.cpus ?? found.cpus);
  if (policy.backend === "enforced" && cpus > policy.grantCpus) {
    host.say(`${cpus} CPUs is more than grants have here: asking for ${policy.grantCpus}`);
    cpus = policy.grantCpus;
  }
  return { host, options, asker, policy, cpus, runMs: options.runMs ?? Math.max(1, found.minutes) * 60_000 };
}

/** Checks the backend can take work at all, before anything is queued. */
function assertBackend({ host, policy }: Request): void {
  if (policy.backend === "command") {
    if (!policy.command) throw new Unavailable("no external command is set for the command backend");
    return;
  }
  try {
    assertEnforceable(host);
  } catch (error) {
    throw new Unavailable((error as Error).message);
  }
}

function newRow(request: Request, now: number): NewGrant {
  const { host, options, asker } = request;
  const command = redactLargeText(options.shell ?? options.words.join(" "));
  return {
    ...asker,
    todo: null,
    cwd: host.cwd,
    command,
    requestKey: requestKey(asker.gateway, asker.session, host.cwd, command),
    cpusAsked: request.cpus,
    cpus: null,
    backend: request.policy.backend,
    state: "queued",
    askedAt: now,
    seenAt: now,
    startedAt: null,
    endedAt: null,
    exitCode: null,
    cpuMs: null,
    reason: null,
    callerPid: process.pid,
    callerStart: processStartTime(process.pid) as string,
    unit: null,
    bootId: bootId(),
  };
}

function ordinal(place: number): string {
  const teen = place % 100 >= 11 && place % 100 <= 13;
  return `${place}${teen ? "th" : (["th", "st", "nd", "rd"][place % 10] ?? "th")}`;
}

function waitingMessage(turn: Extract<Turn, { kind: "wait" }>, budget: Budget): string {
  const why = budget.backend === "command"
    ? `${turn.running} of ${budget.size} running`
    : `${budget.size - turn.free} of ${budget.size} CPUs in use`;
  return turn.place > 0 ? `waiting, ${ordinal(turn.place)} in line: ${why}` : `waiting: ${why}`;
}

type Waited =
  | { kind: "start"; row: GrantRow }
  | { kind: "off" }
  | { kind: "stop"; status: number };

/** The row left the queue without starting. */
function leftQueue(host: GrantHost, row: GrantRow | null): Waited {
  if (row?.state === "cancelled") {
    host.say(`cancelled${row.reason ? `: ${row.reason}` : ""}. No work ran.`);
    return { kind: "stop", status: GRANT_EXIT.cancelled };
  }
  host.say("gave up its place in line. No work ran; ask again.");
  return { kind: "stop", status: GRANT_EXIT.waiting };
}

/** One look at the queue: the end of the wait, or null and the place to report. */
function lookOnce(request: Request, database: Database.Database, probe: Probe, id: string, report: (message: string) => void): Waited | null {
  const { host, asker } = request;
  const policy = policyFor(host, asker.gateway);
  if (!policy) {
    endGrant(database, id, { state: "cancelled", reason: "work grants were turned off; ran without a grant" }, Date.now());
    return { kind: "off" };
  }
  const budget = budgetOf(policy);
  const scope = policy.backend === "enforced" ? grantUnitNames(host.unitPrefix).grantScope(id) : null;
  const claim = () => ({ unit: scope, bootId: probe.bootId });
  const turn = takeTurn(database, { id, budget, probe, claim, now: Date.now() });
  if (turn.kind === "start") return { kind: "start", row: turn.row };
  if (turn.kind === "gone") return leftQueue(host, turn.row);
  report(waitingMessage(turn, budget));
  return null;
}

/** The smallest of `--wait`, the policy's wait and the longest the gateway lets this session wait. */
export function waitLimitMs(asked: number | null, policyMinutes: number, env: NodeJS.ProcessEnv): number {
  const longest = env[GRANT_ENV.maxWaitMinutes]?.trim();
  const capMs = longest && Number(longest) >= 0 ? Number(longest) * 60_000 : Infinity;
  return Math.min(asked ?? Infinity, policyMinutes * 60_000, capMs);
}

/** Looks at the queue until this row starts, leaves it, or the wait limit passes. */
async function waitForTurn(request: Request, database: Database.Database, id: string): Promise<Waited> {
  const { host, options, policy } = request;
  const probe = hostProbe(host);
  const waitMs = waitLimitMs(options.waitMs, policy.waitMinutes, host.env);
  const deadline = Date.now() + waitMs;
  let said = "";
  const report = (message: string) => {
    if (message !== said) host.say(message);
    said = message;
  };
  let interrupted = false;
  let wake = () => {};
  const release = onEndSignals(() => {
    interrupted = true;
    wake();
  });
  try {
    while (!interrupted) {
      const waited = lookOnce(request, database, probe, id, report);
      if (waited) return waited;
      if (Date.now() >= deadline) {
        host.say(`still waiting after ${age(waitMs)}. No work ran. Asking again within ten minutes keeps your place.`);
        return { kind: "stop", status: GRANT_EXIT.waiting };
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(host.pollMs, Math.max(0, deadline - Date.now())));
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    endGrant(database, id, { state: "cancelled", reason: "interrupted while waiting" }, Date.now());
    host.say("cancelled while waiting. No work ran.");
    return { kind: "stop", status: GRANT_EXIT.cancelled };
  } finally {
    release();
  }
}

/** The scope ended without the supervisor saying the work started: why, from the row. */
function neverStarted(database: Database.Database, id: string, status: number): number {
  const row = getGrant(database, id) as GrantRow;
  if (row.state === "cancelled") return GRANT_EXIT.cancelled;
  if (row.reason?.startsWith(CANNOT_RUN)) throw new Unavailable(row.reason.slice(CANNOT_RUN.length));
  // A supervisor that lost its claim says so by its status, and records nothing.
  if (status === GRANT_EXIT.unavailable) return status;
  throw new Unavailable("systemd could not start the grant's scope");
}

async function runEnforced(request: Request, database: Database.Database, row: GrantRow): Promise<number> {
  const { host, options, runMs } = request;
  const { started, status } = await runInScope(host, {
    stateDir: host.stateDir,
    unitPrefix: host.unitPrefix,
    grantId: row.id,
    caller: { pid: row.callerPid, start: row.callerStart },
    cpus: row.cpus as number,
    runMs,
    words: options.words,
    shell: options.shell,
  });
  if (!started) return neverStarted(database, row.id, status);
  const after = getGrant(database, row.id) as GrantRow;
  if (after.endedAt !== null) return after.state === "lost" ? status : (after.exitCode ?? status);
  // The supervisor died with the grant open: what is left in its scope has no one watching it.
  stopGrantScope(host, row.id);
  endGrant(database, row.id, { state: "lost", reason: "the grant's supervisor ended unexpectedly", exitCode: status }, Date.now());
  host.say("the grant's supervisor ended unexpectedly: its work was stopped");
  return status;
}

async function runBackend(request: Request, database: Database.Database, row: GrantRow): Promise<number> {
  const { host, options, policy, runMs } = request;
  host.say(`started with ${row.cpus === null ? "a grant" : `${row.cpus} CPUs`} (${row.id})`);
  if (policy.backend === "enforced") return runEnforced(request, database, row);
  try {
    return await runCommandGrant(host, database, { row, command: policy.command as string[], work: options, runMs });
  } catch (error) {
    throw error instanceof CommandNotStarted ? new Unavailable(error.message) : error;
  }
}

/** Waits for a turn and runs; null when the feature was turned off while waiting. */
async function runQueued(request: Request): Promise<number | null> {
  const { host } = request;
  const database = await beforeWork(() => openGrantsDb(host.stateDir));
  try {
    const row = await beforeWork(() => enterQueue(database, newRow(request, Date.now()), hostProbe(host), Date.now()));
    // A scope nobody is watching any more counts as held until a request like this one stops it.
    await beforeWork(() => stopStrayScopes(host, database, Date.now()));
    const waited = await beforeWork(() => waitForTurn(request, database, row.id));
    if (waited.kind === "off") return null;
    if (waited.kind === "stop") return waited.status;
    try {
      return await runBackend(request, database, waited.row);
    } catch (error) {
      if (error instanceof Unavailable) {
        endGrant(database, row.id, { state: "failed", reason: `${CANNOT_RUN}${error.message}`, exitCode: GRANT_EXIT.unavailable }, Date.now());
      }
      throw error;
    }
  } finally {
    database.close();
  }
}

function runNested(host: GrantHost, options: RunOptions): Promise<number> {
  if (options.cpus !== null || options.runMs !== null || options.waitMs !== null) {
    host.say("already inside a grant: --cpus, --time and --wait are ignored");
  }
  return runDirect(options, host.env, host.cwd, host.say);
}

function runUngranted(host: GrantHost, options: RunOptions, why: string): Promise<number> {
  host.say(`${why}: running without a grant`);
  return runDirect(options, host.env, host.cwd, host.say);
}

/** The host is shown as not working until it is checked again. */
function markNotWorking(host: GrantHost, reason: string): void {
  try {
    writeHostHealth(host.stateDir, { state: "not-working", reason, checkedAt: Date.now(), bootId: bootId(), policy: "" });
  } catch {
    // The state folder itself may be what is broken.
  }
}

async function runGranted(host: GrantHost, options: RunOptions): Promise<number> {
  const asker = askerOf(host.env);
  const policy = await beforeWork(() => policyFor(host, asker.gateway));
  const off = () => runUngranted(host, options, "work grants are off here");
  if (!policy) return off();
  const request = await beforeWork(() => sizeRequest(host, options, asker, policy));
  await beforeWork(() => assertBackend(request));
  return (await runQueued(request)) ?? off();
}

function cannotRun(host: GrantHost, options: RunOptions, reason: string): Promise<number> | number {
  if (!options.auto) {
    host.say(`cannot run grants: ${reason}. No work ran.`);
    return GRANT_EXIT.unavailable;
  }
  markNotWorking(host, reason);
  return runUngranted(host, options, `cannot run grants here (${reason})`);
}

export async function runGrant(host: GrantHost, options: RunOptions): Promise<number> {
  try {
    if (await beforeWork(() => insideGrant(host))) return await runNested(host, options);
    return await runGranted(host, options);
  } catch (error) {
    if (error instanceof Unavailable) return cannotRun(host, options, error.message);
    // The work may have run: never run it again.
    host.say(`lost track of the grant: ${(error as Error).message}`);
    return 1;
  }
}
