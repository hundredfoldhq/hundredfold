/**
 * The life of an enforced grant, from inside its scope: check the limits are there, claim the row,
 * start the work, watch its caller and engine and the run limit, clear the scope, record the end.
 */

import path from "node:path";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import type Database from "better-sqlite3";
import { openGrantsDb } from "./host-state.js";
import { isProcessAlive, parseProcessRef, type ProcessRef } from "./process-identity.js";
import { endGrant, ENGINE_ENDED, getGrant, touchGrant } from "./store.js";
import { cgroupOf, cpuLimit, cpuUsageUs, processesIn, setCpuLimit } from "./systemd.js";
import { GRANT_CPU_VARIABLES, GRANT_ENV, GRANT_EXIT, GRANT_MESSAGE_PREFIX, grantUnitNames, type GrantRow, type GrantState } from "./types.js";
import { exitStatus, neverStarted, onEndSignals, sessionShell, signalsHandled, spawnWords, startFailureStatus, workWords, type EndRequest, type Work } from "./work.js";

/** Starts the recorded reason of a grant this host could not run. */
export const CANNOT_RUN = "cannot run grants: ";

export interface SuperviseSpec extends Work {
  stateDir: string;
  unitPrefix: string;
  grantId: string;
  caller: ProcessRef;
  cpus: number;
  runMs: number;
}

const say = (message: string) => process.stderr.write(`${GRANT_MESSAGE_PREFIX} ${message}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads a limit back, sets it once more if it is missing or too high, and says if it then holds. */
async function holdsLimit(dir: string, unit: string, cpus: number, env: NodeJS.ProcessEnv): Promise<boolean> {
  const held = () => (cpuLimit(dir) ?? Infinity) <= cpus;
  if (held()) return true;
  setCpuLimit(unit, cpus, env);
  // The new value takes a moment to reach the file.
  for (let tries = 0; tries < 20 && !held(); tries++) await sleep(100);
  return held();
}

async function checkLimits(spec: SuperviseSpec, scope: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const unit = grantUnitNames(spec.unitPrefix).grantScope(spec.grantId);
  if (path.basename(scope) !== unit) return "the supervisor is not in the grant's scope";
  try {
    return (await holdsLimit(scope, unit, spec.cpus, env)) ? null : "the grant's CPU limit does not hold";
  } catch (error) {
    return `the CPU limit could not be set: ${(error as Error).message.split("\n")[0]}`;
  }
}

/**
 * Null when the row is still ours to start; otherwise the status to exit with. `problem` is why this host
 * cannot run it, recorded only on a row that is still ours: one cancelled meanwhile stays cancelled.
 */
function claim(database: Database.Database, spec: SuperviseSpec, problem: string | null, told: boolean): number | null {
  return database.transaction(() => {
    const row = getGrant(database, spec.grantId);
    const ours = row?.callerPid === spec.caller.pid && row.callerStart === spec.caller.start;
    if (row?.state !== "running" || !ours) return row?.state === "cancelled" ? GRANT_EXIT.cancelled : GRANT_EXIT.unavailable;
    if (told) {
      endGrant(database, spec.grantId, { state: "cancelled", reason: "stopped", exitCode: GRANT_EXIT.cancelled }, Date.now());
      return GRANT_EXIT.cancelled;
    }
    if (problem) {
      endGrant(database, spec.grantId, { state: "failed", reason: `${CANNOT_RUN}${problem}`, exitCode: GRANT_EXIT.unavailable }, Date.now());
      return GRANT_EXIT.unavailable;
    }
    touchGrant(database, spec.grantId, Date.now());
    return null;
  }).immediate();
}

interface Ending {
  state: GrantState;
  reason: string | null;
  graceMs: number;
}

/** `TERM` to everything else in the scope, then `KILL`. */
async function clearScope(scope: string, graceMs: number): Promise<void> {
  const others = () => processesIn(scope).filter((pid) => pid !== process.pid);
  const signal = (name: NodeJS.Signals) => {
    for (const pid of others()) {
      try {
        process.kill(pid, name);
      } catch {
        // Ended since it was listed.
      }
    }
  };
  signal("SIGTERM");
  const until = Date.now() + graceMs;
  while (others().length && Date.now() < until) await sleep(50);
  for (let tries = 0; others().length && tries < 40; tries++) {
    signal("SIGKILL");
    await sleep(25);
  }
}

function watchReason(database: Database.Database, spec: SuperviseSpec, engine: ProcessRef | null, deadline: number): Ending | null {
  const ending = (state: GrantState, reason: string | null): Ending => ({ state, reason, graceMs: 3_000 });
  const row = getGrant(database, spec.grantId);
  if (row?.state === "cancelled") return ending("cancelled", row.reason);
  if (!isProcessAlive(spec.caller)) return ending("cancelled", "its caller ended");
  if (engine && !isProcessAlive(engine)) return ending("cancelled", ENGINE_ENDED);
  if (Date.now() >= deadline) return ending("timed-out", "stopped at the run limit");
  return null;
}

function workEnv(spec: SuperviseSpec, own: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...own, [GRANT_ENV.grantId]: spec.grantId, [GRANT_ENV.grantCpus]: String(spec.cpus) };
  for (const name of GRANT_CPU_VARIABLES) env[name] ??= String(spec.cpus);
  return env;
}

interface Finished {
  status: number;
  signal: NodeJS.Signals | null;
}

function workEnded(child: ChildProcess): Promise<Finished> {
  return new Promise((resolve) => {
    child.on("exit", (code, signal) => resolve({ status: exitStatus(code, signal), signal }));
    child.on("error", (error) => {
      if (!neverStarted(child)) return;
      say(`could not start the command: ${error.message}`);
      resolve({ status: startFailureStatus(error), signal: null });
    });
  });
}

/** Runs the work until it ends or something ends it, then clears the scope. */
async function runWork(database: Database.Database, spec: SuperviseSpec, scope: string, env: NodeJS.ProcessEnv) {
  const engine = parseProcessRef(env[GRANT_ENV.enginePid]);
  const deadline = Date.now() + spec.runMs;
  let ending: Ending | null = null;
  let interrupted = false;
  let end: (found: Ending) => void = () => {};
  const toldToEnd = new Promise<null>((resolve) => {
    end = (found) => {
      ending ??= found;
      resolve(null);
    };
  });
  const child = spawnWords(workWords(spec, sessionShell(env)), workEnv(spec, env), process.cwd());
  const release = onEndSignals((signal, childHasIt, early) => {
    // `TERM` and `HUP` end the grant, inside the time a stopping scope allows. So does an `INT` that may be older
    // than the work; a later one is the work's to answer.
    if (signal !== "SIGINT") return end({ state: "cancelled", reason: "stopped", graceMs: 2_000 });
    if (early) return end({ state: "cancelled", reason: "interrupted", graceMs: 3_000 });
    interrupted = true;
    if (!childHasIt) child.kill(signal);
  });
  const timer = setInterval(() => {
    const found = watchReason(database, spec, engine, deadline);
    if (found) end(found);
  }, 500);
  const finished = workEnded(child);
  await Promise.race([finished, toldToEnd]);
  clearInterval(timer);
  await clearScope(scope, (ending as Ending | null)?.graceMs ?? 3_000);
  const result = await finished;
  release();
  return { result, ending: ending as Ending | null, interrupted: interrupted && (result.signal === "SIGINT" || result.status === 130) };
}

type Outcome = Awaited<ReturnType<typeof runWork>>;

/** What ended the grant, when it was not the work ending by itself. A cancel that arrived as it ended still stands. */
function endedBy(row: GrantRow | null, { ending, interrupted }: Outcome): { state: GrantState; reason: string | null } | null {
  if (ending) return ending;
  if (row?.state !== "cancelled" && !interrupted) return null;
  return { state: "cancelled", reason: row?.reason ?? "interrupted" };
}

function statusOf(state: GrantState, work: number): number {
  if (state === "cancelled") return GRANT_EXIT.cancelled;
  return state === "timed-out" ? GRANT_EXIT.timedOut : work;
}

function recordEnd(database: Database.Database, spec: SuperviseSpec, scope: string, outcome: Outcome): number {
  const { result } = outcome;
  const ending = endedBy(getGrant(database, spec.grantId), outcome);
  const state: GrantState = ending?.state ?? (result.status === 0 ? "finished" : "failed");
  const status = statusOf(state, result.status);
  const usage = cpuUsageUs(scope);
  endGrant(database, spec.grantId, {
    state,
    reason: ending?.reason ?? null,
    exitCode: status,
    cpuMs: usage === null ? null : Math.round(usage / 1000),
  }, Date.now());
  if (state === "timed-out") say("stopped at the run limit");
  if (state === "cancelled") say(`cancelled: ${ending?.reason}`);
  return status;
}

/** Tells the caller, on the pipe it gave as fd 3, that the work is about to start. */
function announceStart(): void {
  try {
    fs.writeSync(3, "started\n");
    fs.closeSync(3);
  } catch {
    // No pipe: the caller has gone, which the watch finds.
  }
}

/** `stop` has listened since this process began: what it was told before the claim ends the grant, and what comes later is the work's. */
export async function supervise(spec: SuperviseSpec, stop: EndRequest, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const database = openGrantsDb(spec.stateDir);
  try {
    const scope = cgroupOf("self");
    const problem = scope ? await checkLimits(spec, scope, env) : "this process has no control group";
    await signalsHandled();
    const lost = claim(database, spec, problem, stop.told);
    if (!scope || lost !== null) return lost ?? GRANT_EXIT.unavailable;
    announceStart();
    return recordEnd(database, spec, scope, await runWork(database, spec, scope, env));
  } finally {
    database.close();
  }
}
