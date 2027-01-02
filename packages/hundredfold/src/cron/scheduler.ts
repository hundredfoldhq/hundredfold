import cron from "node-cron";
import type {
  CronAction,
  CronCatchUp,
  CronJob,
  HundredfoldConfig,
  Connector,
} from "../shared/types.js";
import { NOBODY_BEHIND, OPERATOR_BEHIND } from "../calendar/privacy/session-people.js";
import { runCronJob } from "./runner.js";
import { logger } from "../shared/logger.js";
import type { SessionManager } from "../sessions/manager.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { loadJobs, saveJobs } from "./jobs.js";
import { cronEngineError, validateCronSchedule } from "./validation.js";
import { cronActionError } from "./actions.js";
import { cronFlagProblem, cronRunsIfMissed } from "./job-flags.js";
import { checkMissedRun, startMissedRuns, stopMissedRuns, watchMissedRuns, type FindSession } from "./catch-up.js";

type SchedulerDeps = {
  sessionManager: SessionManager;
  getConfig: () => HundredfoldConfig;
  connectors: Map<string, Connector>;
  emit?: GatewayEmit;
};

let tasks: cron.ScheduledTask[] = [];
/** Unset until `startScheduler`: nothing can run a job before then, so nothing is armed. */
let deps: SchedulerDeps | undefined;
/** The job each built-in action is armed from, as of the last reload. */
let armedActions = new Map<CronAction, CronJob>();
/** Highest scheduled slot (unix seconds) each job has already fired. Kept across
 *  reloads so a re-armed task cannot re-fire the second the previous one just did. */
const firedSlots = new Map<string, number>();

/** The job the scheduler armed for `action`, or undefined when none is armed
 *  (no job, all disabled, or none valid). This is the job that fires. */
export function armedActionJob(action: CronAction): CronJob | undefined {
  return armedActions.get(action);
}

export function startScheduler(jobs: CronJob[], schedulerDeps: SchedulerDeps): void {
  deps = schedulerDeps;
  reloadScheduler(jobs);
}

export function reloadScheduler(jobs: CronJob[]): { scheduled: number; skipped: number } {
  // A reload ahead of `startScheduler` (a route that seeds a job at boot) has nothing to run a fire with: arming would
  // crash on the first tick. `startScheduler` arms from the jobs file it reads, which holds what the caller wrote.
  if (!deps) return { scheduled: 0, skipped: 0 };
  const started: cron.ScheduledTask[] = [];
  let skipped = 0;
  // A built-in action is scheduled once: a second enabled job naming the same
  // action (a hand-edited copy) would tick it twice, so it is skipped.
  const armed = new Map<CronAction, CronJob>();
  const armedJobs: CronJob[] = [];
  for (const job of jobs) {
    if (!job.enabled) continue;
    const first = job.action ? armed.get(job.action) : undefined;
    if (first) {
      skipped += 1;
      logger.warn(`Skipping cron job "${job.name}" (${job.id}): the ${job.action} action is already scheduled by "${first.id}"`);
      continue;
    }
    try {
      const task = createTask(job);
      task.start();
      started.push(task);
      armedJobs.push(job);
      if (job.action) armed.set(job.action, job);
      logger.info(`Scheduled cron job "${job.name}" (${job.schedule})`);
    } catch (err) {
      skipped += 1;
      logger.warn(`Skipping invalid cron job "${job.name}": ${err instanceof Error ? err.message : err}`);
    }
  }
  for (const task of tasks) task.stop();
  tasks = started;
  armedActions = armed;
  watchMissedRuns(jobs, armedJobs);
  return { scheduled: started.length, skipped };
}

/** The gateway can run a turn now: jobs with `runIfMissed` catch up, and fire from here on (catch-up.ts). */
export function schedulerReady(findSession: FindSession): void {
  if (deps) startMissedRuns(launchScheduled, findSession);
}

export function stopScheduler(): void {
  stopMissedRuns();
  for (const task of tasks) {
    task.stop();
  }
  tasks = [];
  armedActions = new Map();
  firedSlots.clear();
}

function createTask(job: CronJob): cron.ScheduledTask {
  const validation = validateCronSchedule({ schedule: job.schedule, ...(job.timezone !== undefined ? { timezone: job.timezone } : {}) });
  if (validation.length > 0) {
    throw new Error(validation.map((entry) => entry.message).join('; '));
  }
  const actionError = cronActionError(job);
  if (actionError) throw new Error(actionError);
  const engineError = cronEngineError(job.engine);
  if (engineError) throw new Error(engineError);
  // A hand-edited `todo` or `runIfMissed` that is neither true nor false skips this one job, with the reason in the log.
  const flagProblem = cronFlagProblem(job);
  if (flagProblem) throw new Error(flagProblem);
  const onTick = cronRunsIfMissed(job) ? wakeUp(job) : scheduledFire(job);
  return cron.schedule(job.schedule, onTick, { timezone: job.timezone, scheduled: false, recoverMissedExecutions: true });
}

/** The tick of a job with `runIfMissed` only says to look: what is due, and whether it was run, is the record's to say. */
function wakeUp(job: CronJob): (now: Date | "manual" | "init") => void {
  return (scheduledFor) => {
    // Kept as `scheduledFire` keeps it, so a job that stops asking in the second it fired is not fired again.
    if (scheduledFor instanceof Date) {
      const slot = Math.floor(scheduledFor.getTime() / 1000);
      firedSlots.set(job.id, Math.max(slot, firedSlots.get(job.id) ?? slot));
    }
    checkMissedRun(job.id);
  };
}

/** One run the schedule started. Nobody is behind it. */
function launchScheduled(job: CronJob, fireIso: string, catchUp?: CronCatchUp): Promise<boolean> {
  const live = deps;
  if (!live) return Promise.resolve(true);
  return runCronJob(job, live.sessionManager, live.getConfig(), live.connectors, {
    fireIso, emit: live.emit, trigger: "schedule", behind: NOBODY_BEHIND, ...(catchUp ? { catchUp } : {}),
  });
}

/** A node-cron tick handler that recovers and coalesces missed fires.
 *
 *  node-cron tests only the current second unless `recoverMissedExecutions` is set,
 *  so a scheduled second the ticker missed — a minute-boundary check the event loop
 *  delayed, or a tick whose phase drifted past it — was dropped silently. Recover it,
 *  but dedupe on the scheduled slot: recovery re-tests the previous second on every
 *  tick, and `lastExecution` is stored with its milliseconds truncated, so
 *  `now - 1000` re-matches the second that just fired. The slot is tracked per job id
 *  across reloads, so a task re-armed in the same second cannot re-fire it. A burst
 *  of distinct missed slots inside one matchTime loop coalesces into a single fire,
 *  which warns. Fires missed while the process was down are not replayed: node-cron
 *  seeds `lastExecution` at start(). A job that wants them has `runIfMissed` and
 *  does not come through here. */
function scheduledFire(job: CronJob): (now: Date | "manual" | "init") => void {
  let pending = false;
  let coalesced = 0;
  return (scheduledFor) => {
    if (scheduledFor instanceof Date) {
      const slot = Math.floor(scheduledFor.getTime() / 1000);
      const lastSlot = firedSlots.get(job.id);
      if (lastSlot !== undefined && slot <= lastSlot) return;
      firedSlots.set(job.id, slot);
    }
    if (pending) {
      coalesced += 1;
      return;
    }
    pending = true;
    setImmediate(() => {
      pending = false;
      const absorbed = coalesced;
      coalesced = 0;
      if (absorbed > 0) {
        logger.warn(`Cron job "${job.name}" coalesced ${absorbed + 1} missed executions into one fire`);
      }
      // Capture the fire identity once, at fire time, so it's owned by this fire
      // (not recomputed inside runCronJob) and names the same session/work-item/link
      // on any re-invocation of this fire (GRS-003b-1).
      launchScheduled(job, new Date().toISOString()).catch((err) => {
        logger.error(`Cron job "${job.name}" crashed: ${err instanceof Error ? err.message : err}`);
      });
    });
  };
}

export async function triggerCronJob(idOrName: string): Promise<CronJob | undefined> {
  const job = findJob(idOrName);
  if (!job) return undefined;
  // Manual `/cron run <job>` is a human "run it now" — like the gateway's HTTP
  // run-now (api.ts), it passes NO `fireIso`. Each manual trigger is a fresh fire
  // (runner defaults to a new per-call ISO). Only the scheduled TICK carries a
  // deterministic per-fire identity (GRS-003b-1).
  if (!deps) throw new Error("The scheduler has not started");
  await runCronJob(job, deps.sessionManager, deps.getConfig(), deps.connectors, { emit: deps.emit, behind: OPERATOR_BEHIND });
  return job;
}

export function setCronJobEnabled(idOrName: string, enabled: boolean): CronJob | undefined {
  const jobs = loadJobs();
  const index = jobs.findIndex((job) => matchesJob(job, idOrName));
  if (index === -1) return undefined;
  jobs[index] = { ...jobs[index], enabled };
  saveJobs(jobs);
  reloadScheduler(jobs);
  return jobs[index];
}

function findJob(idOrName: string): CronJob | undefined {
  return loadJobs().find((job) => matchesJob(job, idOrName));
}

function matchesJob(job: CronJob, idOrName: string): boolean {
  const needle = idOrName.trim().toLowerCase();
  return job.id.toLowerCase() === needle || job.name.toLowerCase() === needle;
}
