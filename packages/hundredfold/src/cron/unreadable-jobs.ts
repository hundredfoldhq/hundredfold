import type { CronJob } from "../shared/types.js";

const unreadable = new WeakSet<CronJob[]>();

/** The empty list given for a jobs file that is there and cannot be read, so that it is not taken to hold no jobs. */
export function unreadableJobs(): CronJob[] {
  const jobs: CronJob[] = [];
  unreadable.add(jobs);
  return jobs;
}

export const isUnreadable = (jobs: CronJob[]): boolean => unreadable.has(jobs);
