import { createRequire } from "node:module";
import type { CronJob } from "../shared/types.js";

type Schedule = Pick<CronJob, "schedule" | "timezone">;

/** The scheduler's own matcher, so what is answered is the moment the scheduler will fire. It has no public door. */
const TimeMatcher = createRequire(import.meta.url)("node-cron/src/time-matcher.js") as
  new (schedule: string, timezone?: string) => { match(date: Date): boolean };

const MINUTE_MS = 60_000;
/** How far ahead a fire is looked for; one further out than this is not given. */
const HORIZON_MIN = 8 * 24 * 60;
/** How long "none soon" is believed before it is looked for again. */
const RECHECK_MS = 60 * MINUTE_MS;

function search({ schedule, timezone }: Schedule, now: number): number | null {
  const matcher = new TimeMatcher(schedule, timezone);
  const first = (Math.floor(now / MINUTE_MS) + 1) * MINUTE_MS;
  for (let step = 0; step < HORIZON_MIN; step += 1) {
    const at = first + step * MINUTE_MS;
    if (matcher.match(new Date(at))) return at;
  }
  return null;
}

let last: { key: string; from: number; until: number; at: number | null } | undefined;

/** When an armed job next fires after `now`, to the minute, or null for none soon. Kept until that moment passes. */
export function nextFireAt(job: Schedule | undefined, now: number): number | null {
  if (!job) return null;
  const key = `${job.schedule}|${job.timezone ?? ""}`;
  if (last?.key === key && now >= last.from && now < last.until) return last.at;
  const at = search(job, now);
  last = { key, from: now, until: at ?? now + RECHECK_MS, at };
  return at;
}
