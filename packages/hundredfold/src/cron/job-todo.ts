import type { CronJob } from "../shared/types.js";

/**
 * Whether a cron job keeps a Todo for each run. A job with a prompt has always made one on the company board, closed by itself
 * when the run succeeds, so a job that says nothing still does: only `todo: false` makes none. The file is edited by hand, so a
 * value that is neither is a problem of that one job (it is refused at load and on save, and says why), never of the others.
 */
export const cronKeepsTodo = (job: Pick<CronJob, "todo">): boolean => job.todo !== false;

/** Why a job's `todo` cannot be used, or undefined when it is left out, true or false. */
export function cronTodoProblem(job: Pick<CronJob, "id" | "todo">): string | undefined {
  const todo: unknown = job.todo;
  if (todo === undefined || typeof todo === "boolean") return undefined;
  return `cron job "${job.id}": todo must be true or false (false keeps no Todo for its runs), not ${JSON.stringify(todo) ?? String(todo)}`;
}
