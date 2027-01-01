/**
 * Jobs with `runIfMissed`: a scheduled time that passed without a run is run once, late. A record of the times already dealt
 * with is kept on disk (slot-store.ts). The node-cron tick, the check at boot and a sweep each minute all go through one
 * function, which claims the due times on disk before it starts the run, so no time is run twice.
 */
import type { CronCatchUp, CronJob } from "../shared/types.js";
import { logger } from "../shared/logger.js";
import { dueSlots, SLOT_LOOKBACK_MS, type DueSlots } from "./due-slots.js";
import { updateSlots, type InFlightRun, type SlotRecord, type Slots } from "./slot-store.js";
import { cronRunsIfMissed } from "./job-flags.js";
import { isUnreadable } from "./unreadable-jobs.js";
import { hasRunLogEntry } from "./run-log.js";
import { appendRunLog } from "./jobs.js";
import { cronSessionKey } from "./session-key.js";

/** Start one run. Settles when the run has, however it ended. */
export type LaunchRun = (job: CronJob, fireIso: string, catchUp: CronCatchUp | undefined) => Promise<void>;

/** The chat filed under a session key. Handed in by the gateway, so the scheduler does not load the session registry. */
export type FindSession = (sessionKey: string) => { id: string } | undefined;

const SWEEP_MS = 60_000;
/** A time this far behind is a missed one, not a tick that ran a moment late. */
const LATE_MS = 60_000;
/** A record this far ahead of the clock came from a wrong clock. */
const FUTURE_LIMIT_MS = 24 * 60 * 60_000;

/** The jobs to watch: enabled, asking for it, and armed by the scheduler. */
let armed = new Map<string, CronJob>();
/** The jobs file as last read, or undefined when it could not be: then nothing is known to be gone. */
let listed: Map<string, CronJob> | undefined;
/** When the gateway could first run a turn. Unset until then, and again once stopped: no job fires meanwhile. */
let readyAt: number | undefined;
let launch: LaunchRun | undefined;
let findSession: FindSession | undefined;
let sweep: NodeJS.Timeout | undefined;
/** Until what the last gateway left unsettled has been dealt with, nothing is claimed: a claim would write over it. */
let lastRunsUnsettled = false;
/** The record could not be read when the jobs last changed, so the sweep has to bring it in line with them. */
let reconcileOwed = false;
/** Up to when each job's window was already found empty, so a sweep does not scan it again. */
const scanned = new Map<string, { through: number; upTo: number }>();

const iso = (at: number): string => new Date(at).toISOString();
const label = (job: CronJob): string => `"${job.name}" (${job.id})`;
const zoneOf = (job: CronJob): string => job.timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What the scheduler armed from `jobs`, the file as it read it. */
export function watchMissedRuns(jobs: CronJob[], armedJobs: CronJob[]): void {
  listed = isUnreadable(jobs) ? undefined : new Map(jobs.map((job) => [job.id, job]));
  armed = new Map();
  for (const job of armedJobs.filter(cronRunsIfMissed)) {
    if (armed.has(job.id)) logger.warn(`Two cron jobs with runIfMissed share the id "${job.id}"; only "${job.name}" is run`);
    armed.set(job.id, job);
  }
  if (readyAt !== undefined) reconcileAll(Date.now());
}

/** The gateway can run turns now: settle what the last one left, catch up, and keep watching. */
export function startMissedRuns(launchRun: LaunchRun, sessionFor: FindSession): void {
  stopSweep();
  launch = launchRun;
  findSession = sessionFor;
  readyAt = Date.now();
  scanned.clear();
  lastRunsUnsettled = true;
  reconcileAll(readyAt);
  checkAll();
  sweep = setInterval(sweepOnce, SWEEP_MS);
  sweep.unref?.();
}

export function stopMissedRuns(): void {
  stopSweep();
  readyAt = undefined;
  launch = undefined;
  findSession = undefined;
  armed = new Map();
  listed = undefined;
  scanned.clear();
}

function stopSweep(): void {
  if (sweep) clearInterval(sweep);
  sweep = undefined;
}

function sweepOnce(): void {
  if (reconcileOwed) reconcileAll(Date.now());
  checkAll();
}

function checkAll(): void {
  for (const id of armed.keys()) checkMissedRun(id);
}

/** Run `job`'s due time, if one is due and not yet claimed. Does nothing before the gateway is ready. */
export function checkMissedRun(jobId: string): void {
  const job = armed.get(jobId);
  if (readyAt === undefined || lastRunsUnsettled || !job) return;
  try {
    const run = claim(job, Date.now());
    if (run) start(job, run);
  } catch (err) {
    logger.error(`Cron job ${label(job)} could not be checked for a due run: ${err instanceof Error ? err.message : err}`);
  }
}

/** A job the file no longer lists, or lists as off or not asking. One asking with a value that is no boolean keeps its record. */
const isDropped = (job: CronJob | undefined): boolean => !job?.enabled || job.runIfMissed === false || job.runIfMissed === undefined;

/** Settle what the last gateway left, if that is still to do, then bring the record in line with the jobs. */
function reconcileAll(now: number): void {
  const read = updateSlots((slots) => {
    let changed = lastRunsUnsettled && resolveInFlight(slots);
    for (const id of listed ? [...slots.keys()] : []) {
      if (!isDropped(listed?.get(id))) continue;
      slots.delete(id);
      changed = true;
    }
    for (const job of armed.values()) changed = baseline(slots, job, now) || changed;
    return changed;
  });
  reconcileOwed = !read;
  if (read) lastRunsUnsettled = false;
}

/** Start counting from now for a job with no record, or one recorded for another schedule or zone: nothing is backfilled. */
function baseline(slots: Slots, job: CronJob, now: number): boolean {
  const record = slots.get(job.id);
  const zone = zoneOf(job);
  if (record && record.schedule === job.schedule && record.zone === zone) return false;
  slots.set(job.id, {
    schedule: job.schedule,
    zone,
    through: iso(now),
    ...(record?.inFlight ? { inFlight: { ...record.inFlight, previous: iso(now) } } : {}),
  });
  return true;
}

/** Write down that the due times are being run, and give back the run to start. */
function claim(job: CronJob, now: number): InFlightRun | undefined {
  let run: InFlightRun | undefined;
  let due: DueSlots | undefined;
  updateSlots((slots) => {
    if (baseline(slots, job, now)) return true;
    const record = slots.get(job.id)!;
    const through = Date.parse(record.through);
    if (through > now) return resetIfFarAhead(record, job, now);
    due = scan(job, through, now);
    if (!due) return false;
    run = claimRun(record, job, due, now);
    return true;
  });
  if (run && due) logClaim(job, run, due, now);
  return run;
}

function resetIfFarAhead(record: SlotRecord, job: CronJob, now: number): boolean {
  if (Date.parse(record.through) - now <= FUTURE_LIMIT_MS) return false;
  logger.warn(`Cron job ${label(job)} has its record at ${record.through}, more than a day ahead of the clock; starting again from now`);
  record.through = iso(now);
  return true;
}

function scan(job: CronJob, through: number, now: number): DueSlots | undefined {
  const seen = scanned.get(job.id);
  const from = seen && seen.through === through && seen.upTo <= now ? seen.upTo : through;
  const { due, cutShort } = dueSlots(job.schedule, job.timezone?.trim(), from, now);
  if (cutShort) logger.info(`Cron job ${label(job)} last ran up to ${iso(through)}; times more than 31 days old are not looked at`);
  if (due) scanned.delete(job.id);
  else scanned.set(job.id, { through, upTo: now });
  return due ?? undefined;
}

function claimRun(record: SlotRecord, job: CronJob, due: DueSlots, now: number): InFlightRun {
  const lateness = now - due.oldest;
  const isCatchUp = due.oldest < readyAt! || lateness >= LATE_MS;
  // The claim whose window holds the lost time is its second try, under the same identity, so what the first try made is reused.
  const lost = record.retry && Date.parse(record.retry.slot) > Math.max(Date.parse(record.through), now - SLOT_LOOKBACK_MS) ? record.retry : undefined;
  const run: InFlightRun = {
    fireIso: lost?.fireIso ?? iso(now),
    slot: iso(due.newest),
    previous: record.through,
    retry: lost !== undefined,
    ...(isCatchUp ? { catchUp: { scheduledFor: iso(due.newest), missed: due.count } } : {}),
    ...(job.action ? { action: true as const } : {}),
  };
  record.through = run.slot;
  record.inFlight = run;
  delete record.retry;
  return run;
}

function logClaim(job: CronJob, run: InFlightRun, due: DueSlots, now: number): void {
  if (run.catchUp) {
    const seconds = Math.round((now - due.newest) / 1000);
    logger.warn(`Cron job ${label(job)} missed ${due.count} scheduled time(s); running once for ${run.slot}, ${seconds}s late`);
  } else if (due.count > 1) {
    logger.warn(`Cron job "${job.name}" coalesced ${due.count} missed executions into one fire`);
  }
}

function start(job: CronJob, run: InFlightRun): void {
  launch!(job, run.fireIso, run.catchUp)
    .catch((err) => logger.error(`Cron job "${job.name}" crashed: ${err instanceof Error ? err.message : err}`))
    .finally(() => settle(job.id, run.fireIso));
}

/** The run ended, well or not: it happened, and is not tried again. */
function settle(jobId: string, fireIso: string): void {
  updateSlots((slots) => {
    const record = slots.get(jobId);
    if (record?.inFlight?.fireIso !== fireIso) return false;
    delete record.inFlight;
    return true;
  });
}

/** What the last gateway claimed and never settled. */
function resolveInFlight(slots: Slots): boolean {
  let changed = false;
  for (const [jobId, record] of slots) {
    if (!record.inFlight) continue;
    try {
      resolveRun(jobId, record, record.inFlight);
      delete record.inFlight;
      changed = true;
    } catch (err) {
      logger.error(`Cron job "${jobId}": could not tell whether its last run started: ${err instanceof Error ? err.message : err}`);
    }
  }
  return changed;
}

function resolveRun(jobId: string, record: SlotRecord, run: InFlightRun): void {
  if (run.action) {
    logger.warn(`Cron job "${jobId}": the gateway stopped during the run for ${run.slot}; it is not run again`);
    return;
  }
  const sessionKey = cronSessionKey(jobId, run.fireIso);
  const session = findSession!(sessionKey);
  if (session) {
    // It started, and the chat is resumed with the other interrupted ones. Only the history may be short of it.
    if (!hasRunLogEntry(jobId, sessionKey)) recordCutOff(jobId, run, sessionKey, session.id);
  } else if (run.retry) {
    logger.warn(`Cron job "${jobId}": the run for ${run.slot} was lost twice before it started; not trying it again`);
  } else {
    logger.warn(`Cron job "${jobId}": the run for ${run.slot} never started; running it again`);
    record.through = run.previous;
    record.retry = { slot: run.slot, fireIso: run.fireIso };
  }
}

function recordCutOff(jobId: string, run: InFlightRun, sessionKey: string, sessionId: string): void {
  appendRunLog(jobId, {
    timestamp: run.fireIso,
    sessionKey,
    sessionId,
    status: "error",
    durationMs: 0,
    error: "the gateway stopped before this run was recorded",
    ...(run.catchUp ? { catchUp: run.catchUp } : {}),
  });
  logger.warn(`Cron job "${jobId}": the run for ${run.slot} was cut off; recorded it in the run history`);
}
