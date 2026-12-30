/** `grant run`: take a place in the host's queue, wait, run the work on the host's backend. */

import type Database from "better-sqlite3";
import { envName } from "../shared/codename-env.js";
import { redactLargeText } from "../shared/redact.js";
import { CommandNotStarted, runCommandGrant } from "./command-backend.js";
import { assertEnforceable, runInScope, ScopeNotStarted, stopGrantScope, type ScopeResult } from "./enforced.js";
import { isGatewayId, openGrantsDb, readPolicies, writeHostHealth } from "./host-state.js";
import { bootId, hostProbe, type GrantHost } from "./host.js";
import { age } from "./manage.js";
import { insideGrant } from "./nesting.js";
import { effectivePolicy } from "./policy.js";
import { isProcessAlive, parseProcessRef, processStartTime } from "./process-identity.js";
import { enterQueue, requestKey, takeTurn, type Budget, type Probe, type Turn } from "./queue.js";
import { endGrant, ENGINE_ENDED, getGrant, type NewGrant } from "./store.js";
import { stopStrayScopes } from "./strays.js";
import { CANNOT_RUN } from "./supervisor.js";
import { GRANT_ENV, GRANT_EXIT, grantUnitNames, type EffectivePolicy, type GrantRow, type HeavyRule } from "./types.js";
import { endRequest, onEndSignals, runDirect, signalsHandled, type EndRequest, type Work } from "./work.js";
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

/** The recorded reason of a request that was told to end before its work began. */
const STOPPED_FIRST = "stopped before it started";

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
  stop: EndRequest;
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

function sizeRequest(host: GrantHost, options: RunOptions, asker: Asker, policy: EffectivePolicy): Omit<Request, "stop"> {
  const found = ruled(rulesFor(host, options, asker), policy);
  let cpus = Math.max(1, options.cpus ?? found.cpus);
  if (policy.backend === "enforced" && cpus > policy.grantCpus) {
    host.say(`${cpus} CPUs is more than grants have here: asking for ${policy.grantCpus}`);
    cpus = policy.grantCpus;
  }
  return { host, options, asker, policy, cpus, runMs: options.runMs ?? Math.max(1, found.minutes) * 60_000 };
}

/** Checks the backend can take work at all: before anything is queued, and again when it is this request's turn. */
function assertBackend(host: GrantHost, policy: EffectivePolicy): void {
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
  /** With the policy that let it start, which may not be the one it asked under. */
  | { kind: "start"; row: GrantRow; policy: EffectivePolicy }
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
  const claim = () => ({ unit: scope, bootId: probe.bootId, backend: policy.backend });
  const turn = takeTurn(database, { id, budget, probe, claim, now: Date.now() });
  if (turn.kind === "start") return { kind: "start", row: turn.row, policy };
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
  const { host, options, policy, stop } = request;
  const probe = hostProbe(host);
  const engine = parseProcessRef(host.env[GRANT_ENV.enginePid]);
  const waitMs = waitLimitMs(options.waitMs, policy.waitMinutes, host.env);
  const deadline = Date.now() + waitMs;
  let said = "";
  const report = (message: string) => {
    if (message !== said) host.say(message);
    said = message;
  };
  let wake = () => {};
  const release = onEndSignals(() => wake());
  try {
    while (!stop.told) {
      // Some engines give a command a process group of its own, so nothing but this look ends it with them.
      if (engine && !isProcessAlive(engine)) return { kind: "stop", status: endCancelled(request, database, id, ENGINE_ENDED) };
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

function endCancelled({ host }: Request, database: Database.Database, id: string, reason: string): number {
  endGrant(database, id, { state: "cancelled", reason, exitCode: GRANT_EXIT.cancelled }, Date.now());
  host.say(`cancelled: ${reason}. No work ran.`);
  return GRANT_EXIT.cancelled;
}

/** The scope ended without the supervisor saying the work started: why, from the row and from who was told to stop. */
async function didNotStart(request: Request, database: Database.Database, id: string, { status, killed }: ScopeResult): Promise<number> {
  await signalsHandled();
  // A `systemd-run` ended just as systemd made its scope leaves one that never had a process, which systemd keeps.
  stopGrantScope(request.host, id);
  const row = getGrant(database, id) as GrantRow;
  if (row.state === "cancelled" || request.stop.told || killed) {
    return endCancelled(request, database, id, (row.state === "cancelled" && row.reason) || STOPPED_FIRST);
  }
  if (row.reason?.startsWith(CANNOT_RUN)) throw new Unavailable(row.reason.slice(CANNOT_RUN.length));
  // A supervisor that lost its claim says so by its status, and records nothing.
  if (status !== GRANT_EXIT.unavailable) throw new Unavailable("systemd could not start the grant's scope");
  request.host.say("this grant is no longer this request's to start. No work ran; ask again.");
  return status;
}

async function runEnforced(request: Request, database: Database.Database, row: GrantRow): Promise<number> {
  const { host, options, runMs } = request;
  const result = await runInScope(host, {
    stateDir: host.stateDir,
    unitPrefix: host.unitPrefix,
    grantId: row.id,
    caller: { pid: row.callerPid, start: row.callerStart },
    cpus: row.cpus as number,
    runMs,
    words: options.words,
    shell: options.shell,
  });
  if (!result.started) return didNotStart(request, database, row.id, result);
  const { status } = result;
  const after = getGrant(database, row.id) as GrantRow;
  if (after.endedAt !== null) return after.state === "lost" ? status : (after.exitCode ?? status);
  // The supervisor died with the grant open: what is left in its scope has no one watching it.
  stopGrantScope(host, row.id);
  endGrant(database, row.id, { state: "lost", reason: "the grant's supervisor ended unexpectedly", exitCode: status }, Date.now());
  host.say("the grant's supervisor ended unexpectedly: its work was stopped");
  return status;
}

async function runBackend(request: Request, database: Database.Database, { row, policy }: Extract<Waited, { kind: "start" }>): Promise<number> {
  const { host, options, runMs } = request;
  await beforeWork(() => assertBackend(host, policy));
  await signalsHandled();
  if (request.stop.told) return endCancelled(request, database, row.id, STOPPED_FIRST);
  host.say(`started with ${row.cpus === null ? "a grant" : `${row.cpus} CPUs`} (${row.id})`);
  try {
    if (policy.backend === "enforced") return await runEnforced(request, database, row);
    return await runCommandGrant(host, database, { row, command: policy.command as string[], work: options, runMs });
  } catch (error) {
    throw error instanceof CommandNotStarted || error instanceof ScopeNotStarted ? new Unavailable(error.message) : error;
  }
}

/** How a row ends that a failure left open. One that never started can only be cancelled. */
function endingFor(row: GrantRow, error: Error, told: boolean): Parameters<typeof endGrant>[2] {
  if (told) return { state: "cancelled", reason: STOPPED_FIRST, exitCode: GRANT_EXIT.cancelled };
  if (!(error instanceof Unavailable)) return { state: "lost", reason: `lost track of the grant: ${error.message}` };
  const reason = `${CANNOT_RUN}${error.message}`;
  if (row.startedAt === null || row.state === "cancelled") return { state: "cancelled", reason };
  return { state: "failed", reason, exitCode: GRANT_EXIT.unavailable };
}

/** Nobody else ends a row whose request failed: until it is, it shows as waiting or running. */
function endFailed(database: Database.Database, id: string, error: Error, told: boolean): void {
  try {
    const row = getGrant(database, id);
    if (row && row.endedAt === null) endGrant(database, id, endingFor(row, error, told), Date.now());
  } catch {
    // The queue itself may be what failed.
  }
}

/** Waits for a turn and runs; null when the feature was turned off while waiting. */
async function waitAndRun(request: Request, database: Database.Database, id: string): Promise<number | null> {
  // A scope nobody is watching any more counts as held until a request like this one stops it.
  await beforeWork(() => stopStrayScopes(request.host, database, Date.now()));
  const waited = await beforeWork(() => waitForTurn(request, database, id));
  if (waited.kind === "off") return null;
  return waited.kind === "stop" ? waited.status : runBackend(request, database, waited);
}

async function runQueued(request: Request): Promise<number | null> {
  const { host } = request;
  const database = await beforeWork(() => openGrantsDb(host.stateDir));
  try {
    const row = await beforeWork(() => enterQueue(database, newRow(request, Date.now()), hostProbe(host), Date.now()));
    try {
      return await waitAndRun(request, database, row.id);
    } catch (error) {
      await signalsHandled();
      endFailed(database, row.id, error as Error, request.stop.told);
      throw error;
    }
  } finally {
    database.close();
  }
}

/** Runs the work with no grant and says why, unless this process was told to end first. */
async function runWithout(host: GrantHost, options: RunOptions, stop: EndRequest, why: string | null): Promise<number> {
  await signalsHandled();
  if (stop.told) return stoppedFirst(host);
  if (why) host.say(why);
  return runDirect(options, host.env, host.cwd, host.say);
}

function stoppedFirst(host: GrantHost): number {
  host.say(`cancelled: ${STOPPED_FIRST}. No work ran.`);
  return GRANT_EXIT.cancelled;
}

function runNested(host: GrantHost, options: RunOptions, stop: EndRequest): Promise<number> {
  const ignored = options.cpus !== null || options.runMs !== null || options.waitMs !== null;
  return runWithout(host, options, stop, ignored ? "already inside a grant: --cpus, --time and --wait are ignored" : null);
}

function runUngranted(host: GrantHost, options: RunOptions, stop: EndRequest, why: string): Promise<number> {
  return runWithout(host, options, stop, `${why}: running without a grant`);
}

/** The host is shown as not working until it is checked again. */
function markNotWorking(host: GrantHost, reason: string): void {
  try {
    writeHostHealth(host.stateDir, { state: "not-working", reason, checkedAt: Date.now(), bootId: bootId(), policy: "" });
  } catch {
    // The state folder itself may be what is broken.
  }
}

async function runGranted(host: GrantHost, options: RunOptions, stop: EndRequest): Promise<number> {
  const asker = askerOf(host.env);
  const policy = await beforeWork(() => policyFor(host, asker.gateway));
  const off = () => runUngranted(host, options, stop, "work grants are off here");
  if (!policy) return off();
  const request = { ...(await beforeWork(() => sizeRequest(host, options, asker, policy))), stop };
  await beforeWork(() => assertBackend(host, policy));
  return (await runQueued(request)) ?? off();
}

async function cannotRun(host: GrantHost, options: RunOptions, stop: EndRequest, reason: string): Promise<number> {
  if (!options.auto) {
    host.say(`cannot run grants: ${reason}. No work ran.`);
    return GRANT_EXIT.unavailable;
  }
  markNotWorking(host, reason);
  return runUngranted(host, options, stop, `cannot run grants here (${reason})`);
}

export async function runGrant(host: GrantHost, options: RunOptions): Promise<number> {
  const stop = endRequest();
  try {
    if (await beforeWork(() => insideGrant(host))) return await runNested(host, options, stop);
    return await runGranted(host, options, stop);
  } catch (error) {
    // A Ctrl-C also ends the commands we run ourselves, whose failure then says nothing about this host.
    await signalsHandled();
    if (error instanceof Unavailable && stop.told) return stoppedFirst(host);
    if (error instanceof Unavailable) return await cannotRun(host, options, stop, error.message);
    // The work may have run: never run it again.
    host.say(`lost track of the grant: ${(error as Error).message}`);
    return 1;
  } finally {
    stop.release();
  }
}
