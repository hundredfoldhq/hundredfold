import type { CronJob } from "../shared/types.js";
import { cronTodoProblem } from "./job-todo.js";

/** Whether a scheduled time the job missed is run late. Only `true` asks for it: left out or `false`, a job is as it always was. */
export const cronRunsIfMissed = (job: Pick<CronJob, "runIfMissed">): boolean => job.runIfMissed === true;

/** Why a job's `runIfMissed` cannot be used, or undefined when it is left out, true or false. */
function cronRunIfMissedProblem(job: Pick<CronJob, "id" | "runIfMissed">): string | undefined {
  const value: unknown = job.runIfMissed;
  if (value === undefined || typeof value === "boolean") return undefined;
  return `cron job "${job.id}": runIfMissed must be true or false (true runs a missed time late), not ${JSON.stringify(value) ?? String(value)}`;
}

/** Every true-or-false field of a job that is neither, named together; undefined when there is none. */
export function cronFlagProblem(job: Pick<CronJob, "id" | "todo" | "runIfMissed">): string | undefined {
  const problems = [cronTodoProblem(job), cronRunIfMissedProblem(job)].filter(Boolean);
  return problems.length > 0 ? problems.join("; ") : undefined;
}
