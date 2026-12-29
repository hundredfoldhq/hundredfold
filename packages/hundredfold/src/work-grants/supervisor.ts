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
import { endGrant, getGrant, touchGrant } from "./store.js";
import { cgroupOf, cpuLimit, cpuUsageUs, processesIn, setCpuLimit } from "./systemd.js";
import { GRANT_CPU_VARIABLES, GRANT_ENV, GRANT_EXIT, GRANT_MESSAGE_PREFIX, grantUnitNames, type GrantRow, type GrantState } from "./types.js";
import { exitStatus, onEndSignals, spawnWords, startFailureStatus, workWords, type Work } from "./work.js";

/** Starts the recorded reason of a grant this host could not run. */
export const CANNOT_RUN = "cannot run grants: ";

export interface SuperviseSpec extends Work {
  stateDir: string;
  unitPrefix: string;
  grantId: string;
  caller: ProcessRef;
  cpus: number;
  /** The grant budget: the slice's limit. */
  budget: number;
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
  const units = grantUnitNames(spec.unitPrefix);
  if (path.basename(scope) !== units.grantScope(spec.grantId)) return "the supervisor is not in the grant's scope";
  try {
    if (!(await holdsLimit(scope, path.basename(scope), spec.cpus, env))) return "the grant's CPU limit does not hold";
    if (!(await holdsLimit(path.dirname(scope), units.grantsSlice, spec.budget, env))) return "the grant budget's CPU limit does not hold";
  } catch (error) {
    return `the CPU limits could not be set: ${(error as Error).message.split("\n")[0]}`;
  }
  return null;
}

/** Null when the row is still ours to start; otherwise the status to exit with. */
function claim(database: Database.Database, spec: SuperviseSpec): number | null {
  return database.transaction(() => {
    const row = getGrant(database, spec.grantId);
    const ours = row?.callerPid === spec.caller.pid && row.callerStart === spec.caller.start;
    if (row?.state === "running" && ours) {
      touchGrant(database, spec.grantId, Date.now());
      return null;
    }
    return row?.state === "cancelled" ? GRANT_EXIT.cancelled : GRANT_EXIT.unavailable;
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
  if (engine && !isProcessAlive(engine)) return ending("cancelled", "its session's engine ended");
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
  const child = spawnWords(workWords(spec), workEnv(spec, env), process.cwd());
  const release = onEndSignals((signal, fromTerminal) => {
    // `INT` is the work's to answer; `TERM` and `HUP` end the grant, inside the time a stopping scope allows.
    if (signal !== "SIGINT") return end({ state: "cancelled", reason: "stopped", graceMs: 2_000 });
    interrupted = true;
    if (!fromTerminal) child.kill(signal);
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

export async function supervise(spec: SuperviseSpec, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const database = openGrantsDb(spec.stateDir);
  try {
    const scope = cgroupOf("self");
    const problem = scope ? await checkLimits(spec, scope, env) : "this process has no control group";
    if (!scope || problem) {
      endGrant(database, spec.grantId, { state: "failed", reason: `${CANNOT_RUN}${problem}` }, Date.now());
      return GRANT_EXIT.unavailable;
    }
    const lost = claim(database, spec);
    if (lost !== null) return lost;
    announceStart();
    return recordEnd(database, spec, scope, await runWork(database, spec, scope, env));
  } finally {
    database.close();
  }
}
