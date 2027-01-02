import type { CronJob } from "../shared/types.js";
import { cronTodoProblem } from "./job-todo.js";

/** Whether a scheduled time the job missed is run late. Only `true` asks for it: left out or `false`, a job is as it always was. */
export const cronRunsIfMissed = (job: Pick<CronJob, "runIfMissed">): boolean => job.runIfMissed === true;

/** Whether every missed time is run, oldest first and one run at a time, rather than the newest alone. Only with `runIfMissed`. */
export const cronRunsEveryMissed = (job: Pick<CronJob, "runEveryMissed">): boolean => job.runEveryMissed === true;

/** How old, in days, a missed time may be and still be run, unless the job says otherwise. */
const DEFAULT_MISSED_MAX_AGE_DAYS = 31;
const LONGEST_MISSED_MAX_AGE_DAYS = 366;

const isMaxAge = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= LONGEST_MISSED_MAX_AGE_DAYS;

/** The job's limit on the age of a missed time, in days. */
export const cronMissedMaxAgeDays = (job: Pick<CronJob, "missedMaxAgeDays">): number =>
  isMaxAge(job.missedMaxAgeDays) ? job.missedMaxAgeDays : DEFAULT_MISSED_MAX_AGE_DAYS;

const shown = (value: unknown): string => JSON.stringify(value) ?? String(value);

/** Why a job's true-or-false `field` cannot be used, or undefined when it is left out, true or false. */
function booleanProblem(job: Pick<CronJob, "id">, field: "runIfMissed" | "runEveryMissed", value: unknown, meaning: string): string | undefined {
  if (value === undefined || typeof value === "boolean") return undefined;
  return `cron job "${job.id}": ${field} must be true or false (${meaning}), not ${shown(value)}`;
}

function maxAgeProblem(job: Pick<CronJob, "id" | "missedMaxAgeDays">): string | undefined {
  const value: unknown = job.missedMaxAgeDays;
  if (value === undefined || isMaxAge(value)) return undefined;
  return `cron job "${job.id}": missedMaxAgeDays must be a whole number of days from 1 to ${LONGEST_MISSED_MAX_AGE_DAYS}, not ${shown(value)}`;
}

/** Every setting of a job that cannot be used, named together; undefined when there is none. */
export function cronFlagProblem(job: Pick<CronJob, "id" | "todo" | "runIfMissed" | "runEveryMissed" | "missedMaxAgeDays">): string | undefined {
  const problems = [
    cronTodoProblem(job),
    booleanProblem(job, "runIfMissed", job.runIfMissed, "true runs a missed time late"),
    booleanProblem(job, "runEveryMissed", job.runEveryMissed, "true runs every missed time"),
    maxAgeProblem(job),
  ].filter(Boolean);
  return problems.length > 0 ? problems.join("; ") : undefined;
}

/** The settings about missed times, and the kind of value each takes. */
const MISSED_SETTINGS = { runIfMissed: "boolean", runEveryMissed: "boolean", missedMaxAgeDays: "number" } as const;

const settingsWhere = (job: object, keep: (value: unknown, kind: string, field: string) => boolean): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(MISSED_SETTINGS).flatMap(([field, kind]) => {
      const value = (job as Record<string, unknown>)[field];
      return keep(value, kind, field) ? [[field, value]] : [];
    }),
  );

/** What a read shows of them: each that the job states as a value of its own kind, so one that states none reads as before. */
export const shownMissedSettings = (job: object): Record<string, unknown> => settingsWhere(job, (value, kind) => typeof value === kind);

/** What a new job takes of them from a request body, to be checked with the rest of it. A `null` age limit asks for the default. */
export const statedMissedSettings = (body: object): Record<string, unknown> =>
  settingsWhere(body, (value, _kind, field) => value !== undefined && !(field === "missedMaxAgeDays" && value === null));
