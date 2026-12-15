import fs from "node:fs";
import path from "node:path";
import type { CronActionHandler } from "../../cron/actions.js";
import { canonicalCronJobId } from "../../cron/jobs.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import type { CronJob } from "../../shared/types.js";
import type { JobOverrides } from "./gates.js";
import type { CalendarRuns } from "./service.js";

/**
 * The hourly run's schedule is an ordinary cron job, `calendar` (FR-052), after the board walk's (board-walk/job.ts):
 * seeded once, switched off, and switched on the first time anybody turns their calendar on. A job the operator then
 * switches off or deletes stays so. While `calendar.enabled` is off, none of this touches cron.
 */

export const CALENDAR_JOB_ID = "calendar";
const MARKER_FILE = path.join("state", "calendar-job.json");

interface Marker {
  seededAt: string;
  jobId: string;
  /** When the first calendar turned on switched the job on. */
  enabledAt?: string;
}

const calendarJob = (): CronJob =>
  ({ id: CALENDAR_JOB_ID, name: "Calendar scheduler", enabled: false, schedule: "0 * * * *", prompt: "", action: "calendar" });

const findCalendarJob = (jobs: readonly CronJob[]): CronJob | undefined =>
  jobs.find((job) => job.action === "calendar" && job.enabled) ?? jobs.find((job) => job.action === "calendar");

function writeAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
  fs.renameSync(tmp, file);
}

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

/** The jobs on disk. A file that cannot be read or parsed throws: writing over it would drop every job in it. */
function readJobs(file: string): CronJob[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
    if (!Array.isArray(parsed)) throw new Error(`${file} is not a JSON array`);
    return parsed as CronJob[];
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

function readMarker(file: string): Marker | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as Marker;
  } catch (error) {
    // A marker that cannot be read still says the job was seeded.
    return missing(error) ? undefined : { seededAt: "", jobId: CALENDAR_JOB_ID, enabledAt: "" };
  }
}

export interface EnsureOptions {
  /** True when somebody has just turned their calendar on. */
  turnedOn: boolean;
  home?: string;
  now?: () => Date;
}

/**
 * Seed the job if it never was, and switch it on the first time a calendar is turned on. Returns the jobs as written
 * when something changed, for the scheduler to take up. Called only with the instance switch on.
 */
export function ensureCalendarJob({ turnedOn, home = HUNDREDFOLD_HOME, now = () => new Date() }: EnsureOptions): CronJob[] | undefined {
  const jobsFile = path.join(home, "cron", "jobs.json");
  const markerFile = path.join(home, MARKER_FILE);
  const jobs = readJobs(jobsFile);
  const marker = readMarker(markerFile);
  const existing = findCalendarJob(jobs);
  if (!existing && marker) return undefined;
  if (!existing && jobs.some((job) => canonicalCronJobId(job.id) === CALENDAR_JOB_ID)) {
    throw new Error(`a cron job with id "${CALENDAR_JOB_ID}" already exists and is not the calendar's; rename it to let the calendar have its job`);
  }
  const switchOn = turnedOn && marker?.enabledAt === undefined;
  if (existing && marker && !switchOn) return undefined;
  const job = existing ?? calendarJob();
  const next = existing ? jobs.map((other) => (other === job && switchOn ? { ...job, enabled: true } : other)) : [...jobs, { ...job, enabled: switchOn }];
  if (!existing || switchOn) writeAtomic(jobsFile, next);
  const at = now().toISOString();
  writeAtomic(markerFile, {
    seededAt: marker?.seededAt ?? at, jobId: job.id,
    ...(switchOn || marker?.enabledAt !== undefined ? { enabledAt: marker?.enabledAt ?? at } : {}),
  } satisfies Marker);
  return !existing || switchOn ? next : undefined;
}

/** The job's own engine, model and effort, which win over a user's config (plan §3). */
export function calendarJobOverrides(jobs: readonly CronJob[]): JobOverrides {
  const job = findCalendarJob(jobs);
  return { engine: job?.engine, model: job?.model, effortLevel: job?.effortLevel };
}

export function calendarCronHandler(runs: Pick<CalendarRuns, "tick">): CronActionHandler {
  return async (_job, trigger) => ({ status: "success", summary: await runs.tick(trigger === "schedule" ? "hourly" : "manual") });
}
