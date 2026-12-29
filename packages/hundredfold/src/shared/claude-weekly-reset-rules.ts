import { windowsFromClaudeUsage } from "./engine-limits-claude-usage.js";
import { isRecord, num, type JsonRecord } from "./engine-limits-util.js";
import type { LimitResetAttempt, LimitResetLedger } from "./claude-weekly-reset-store.js";

/**
 * When the weekly 5-hour limit reset may be used, and what counts as proof it was. Pure.
 *
 * The press cannot be undone, so every rule reads the cautious way: a value that is missing, unreadable or at odds
 * with another one means "do nothing" before a press and "not proven" after it.
 */

/** The 5-hour window is at its limit: the raw percentage, never a rounded one. */
export const FIVE_HOUR_SPENT_PERCENT = 100;
/** A reset is not worth spending on a window that reopens by itself sooner than this. */
export const MIN_TIME_TO_NATURAL_RESET_MS = 60 * 60_000;
export const FIVE_HOUR_WINDOW_MS = 5 * 60 * 60_000;
/** A stated reset further off than a window is long, plus this much clock difference, is not one to trust. */
const WINDOW_SKEW_MS = 10 * 60_000;
/** A reset does not give back weekly allowance, so it is only worth it with this much of the week unspent. */
export const WEEKLY_MAX_PERCENT = 90;
/** Two statements of one reset time differ by no more than this. */
export const RESET_MOVED_TOLERANCE_MS = 60_000;
/** When the CLI states no date, a used reset is taken to be back this long after. */
export const NEXT_AVAILABLE_DEFAULT_MS = 7 * 86_400_000;

export interface WindowReading {
  percents: number[];
  resets: number[];
}

export interface UsageForReset {
  fiveHour: WindowReading & { statedNull: boolean };
  weekly: WindowReading;
  /** A window other than the 5-hour one is spent. It holds the account out whatever the 5-hour window does. */
  otherSpent: boolean;
}

/**
 * A window engine health would count as spent, other than the 5-hour one: the same list it reads. Paid extra usage is a
 * balance, which a login with none reads as used up, and no window of the plan waits on it.
 */
function anotherWindowSpent(rateLimits: JsonRecord): boolean {
  return windowsFromClaudeUsage(rateLimits)
    .some((window) => window.name !== "5h" && window.name !== "extra_usage" && (window.usedPercent ?? 0) >= 100);
}

/** One statement of a window (`utilization` or `percent`, with `resets_at`) added to the reading; false when it is malformed. */
export function addStatement(into: WindowReading, percent: unknown, resetsAt: unknown): boolean {
  const value = num(percent);
  if (value === undefined || value < 0) return false;
  into.percents.push(value);
  if (resetsAt === undefined || resetsAt === null) return true;
  const at = typeof resetsAt === "string" ? Date.parse(resetsAt) : Number.NaN;
  if (!Number.isFinite(at)) return false;
  into.resets.push(at);
  return true;
}

export function addNamed(into: WindowReading, value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return isRecord(value) && addStatement(into, value.utilization, value.resets_at);
}

function addListed(into: WindowReading, limits: unknown, kind: string): boolean {
  if (limits === undefined || limits === null) return true;
  if (!Array.isArray(limits)) return false;
  return limits
    .filter((item): item is JsonRecord => isRecord(item) && item.kind === kind)
    .every((item) => addStatement(into, item.percent, item.resets_at));
}

/** Both statements the CLI makes of each window (`five_hour`/`seven_day` and `limits[]`), or undefined when any is malformed. */
export function usageForReset(rateLimits: JsonRecord | undefined): UsageForReset | undefined {
  if (!rateLimits) return undefined;
  const fiveHour = { percents: [] as number[], resets: [] as number[], statedNull: rateLimits.five_hour === null };
  const weekly = { percents: [] as number[], resets: [] as number[] };
  const whole = addNamed(fiveHour, rateLimits.five_hour) && addListed(fiveHour, rateLimits.limits, "session")
    && addNamed(weekly, rateLimits.seven_day) && addListed(weekly, rateLimits.limits, "weekly_all");
  return whole ? { fiveHour, weekly, otherSpent: anotherWindowSpent(rateLimits) } : undefined;
}

export type ResetDecision = { press: true; windowResetsAt: number } | { press: false; why: string };

const no = (why: string): ResetDecision => ({ press: false, why });

/** The 5-hour window's side of it: at its limit, with one plausible reset time far enough off. */
function fiveHourDecision({ percents, resets }: WindowReading, now: number): ResetDecision {
  if (percents.length === 0 || !percents.every((p) => p >= FIVE_HOUR_SPENT_PERCENT)) return no("5-hour window not at its limit");
  if (resets.length === 0) return no("5-hour reset time unknown");
  const soonest = Math.min(...resets);
  const latest = Math.max(...resets);
  if (latest - soonest > RESET_MOVED_TOLERANCE_MS) return no("two different 5-hour reset times");
  if (soonest - now < MIN_TIME_TO_NATURAL_RESET_MS) return no("5-hour window reopens by itself soon");
  if (latest - now > FIVE_HOUR_WINDOW_MS + WINDOW_SKEW_MS) return no("5-hour reset time is implausible");
  return { press: true, windowResetsAt: soonest };
}

/** Whether the reading itself calls for a reset: the 5-hour window says so, and nothing else in it holds the account. */
export function readingDecision(usage: UsageForReset | undefined, now: number): ResetDecision {
  if (!usage) return no("no readable usage");
  const fiveHour = fiveHourDecision(usage.fiveHour, now);
  if (!fiveHour.press) return fiveHour;
  const { percents } = usage.weekly;
  if (percents.length === 0) return no("weekly window unknown");
  if (!percents.every((p) => p < WEEKLY_MAX_PERCENT)) return no("weekly window too far spent");
  if (usage.otherSpent) return no("another window is spent, which a 5-hour reset would not lift");
  return fiveHour;
}

/** Whose attempts these are: the same key, or the same Claude account under another. */
export function attemptsFor(ledger: LimitResetLedger, account: string, identity: string | undefined): LimitResetAttempt[] {
  return ledger.attempts.filter((attempt) => attempt.account === account || attempt.identity === identity);
}

/** The latest date a reset is known to be unavailable until, when it is still ahead. */
export function nextAvailableAfter(attempts: readonly LimitResetAttempt[], now: number): number | undefined {
  const ahead = attempts.flatMap((attempt) => {
    const at = attempt.nextAvailableAt ? Date.parse(attempt.nextAvailableAt) : Number.NaN;
    return at > now ? [at] : [];
  });
  return ahead.length > 0 ? Math.max(...ahead) : undefined;
}

/**
 * Whether one of these was made in the 5-hour window that reopens at `windowResetsAt`, or in one that has not reopened
 * yet. A window can turn over between a reading and the attempt made on it, so when it was made counts too.
 */
export function triedInWindow(attempts: readonly LimitResetAttempt[], now: number, windowResetsAt?: number): boolean {
  const windowStart = windowResetsAt === undefined ? Number.POSITIVE_INFINITY : windowResetsAt - FIVE_HOUR_WINDOW_MS;
  return attempts.some((attempt) => Date.parse(attempt.windowResetsAt) > now || Date.parse(attempt.at) >= windowStart);
}

/** Why the ledger rules a press out, or undefined. `windowResetsAt`: the window the press would be in. */
export function ledgerRefusal(attempts: readonly LimitResetAttempt[], now: number, windowResetsAt?: number): string | undefined {
  if (nextAvailableAfter(attempts, now) !== undefined) return "known not to be available yet";
  return triedInWindow(attempts, now, windowResetsAt) ? "already tried in this 5-hour window" : undefined;
}

/**
 * Whether a reading taken after a press proves the reset: the week is still readable, and the 5-hour window is gone, or
 * below its limit with a reset time that is no longer the one the press was made against.
 */
export function provesReset(usage: UsageForReset | undefined, windowResetsAt: number): boolean {
  if (!usage || usage.weekly.percents.length === 0) return false;
  const { percents, resets, statedNull } = usage.fiveHour;
  if (percents.length === 0) return statedNull;
  return percents.every((p) => p < FIVE_HOUR_SPENT_PERCENT) && resets.every((at) => Math.abs(at - windowResetsAt) > RESET_MOVED_TOLERANCE_MS);
}

export type WeeklyResetState = "unknown" | "used" | "not-offered" | "unrecognised" | "needs-person" | "uncertain";

/** What `GET /api/engine-limits` says of one local Claude account. It never says a reset is available: that cannot be read. */
export interface WeeklyResetView {
  enabled: boolean;
  state: WeeklyResetState;
  lastUsedAt?: string;
  nextAvailableAt?: string;
}

function stateOf(last: LimitResetAttempt | undefined, next: number | undefined, pressing: boolean): WeeklyResetState {
  if (!last) return "unknown";
  if (last.outcome === "submitting") return pressing ? "unknown" : "uncertain";
  if (last.outcome === "used") return next === undefined ? "unknown" : "used";
  return last.outcome;
}

export interface ViewInput {
  account: string;
  identity: string | undefined;
  enabled: boolean;
  /** Undefined: there is a ledger and it cannot be read, so nothing is pressed until a person looks. */
  ledger: LimitResetLedger | undefined;
  /** A run of this account is out now, so its `submitting` record is not a lost one. */
  pressing: boolean;
  now: number;
}

export function weeklyResetView({ account, identity, enabled, ledger, pressing, now }: ViewInput): WeeklyResetView {
  if (!ledger) return { enabled, state: "uncertain" };
  const attempts = attemptsFor(ledger, account, identity);
  const next = nextAvailableAfter(attempts, now);
  const used = attempts.filter((attempt) => attempt.outcome === "used").at(-1);
  return {
    enabled,
    state: stateOf(attempts.at(-1), next, pressing),
    ...(used ? { lastUsedAt: used.at } : {}),
    ...(next === undefined ? {} : { nextAvailableAt: new Date(next).toISOString() }),
  };
}
