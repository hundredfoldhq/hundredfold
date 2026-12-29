import { randomUUID } from "node:crypto";
import type { DatedAttempt, DatedReset, DatedResetKind, DatedResetRecord } from "./claude-dated-reset-store.js";
import type { UsageSample } from "./claude-usage-history.js";
import { addNamed, addStatement, usageForReset, RESET_MOVED_TOLERANCE_MS, type WindowReading } from "./claude-weekly-reset-rules.js";
import { isRecord, type JsonRecord } from "./engine-limits-util.js";

/**
 * When a one-off limit reset may be used by itself, what counts as proof it was, and when to remind of one. Pure.
 *
 * A use cannot be undone, so every rule reads the cautious way: a value that is missing, unreadable or at odds with
 * another one means "do nothing" before a use and "not proven" after it.
 */

export type LimitName = "five_hour" | "weekly" | "fable";

/** The limits each kind of reset gives back. */
export const REFILLS: Record<DatedResetKind, readonly LimitName[]> = {
  five_hour: ["five_hour"],
  weekly: ["weekly"],
  fable: ["fable", "five_hour"],
  full: ["five_hour", "weekly"],
};

export const KIND_LABELS: Record<DatedResetKind, string> = { five_hour: "5-hour", weekly: "weekly", fable: "Fable", full: "full" };

/** A use-by date as the operator is told it, in the gateway machine's time zone, which it names. */
export function useByText(useBy: number): string {
  return new Date(useBy).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
}

/** A reset near its use-by date is used in this last stretch, and not once it is this close. */
export const LAST_STRETCH_MS = 2 * 60 * 60_000;
export const TOO_LATE_MS = 10 * 60_000;
const SPENT_PERCENT = 100;
/**
 * The command is opened only with the 5-hour window well under its limit: at the limit it spends the weekly reset
 * without asking, and other work can fill the window while Claude Code starts. A look can wait a day.
 */
export const LOOK_UNDER_PERCENT = 75;
export const USE_UNDER_PERCENT = 90;
/**
 * A limit reopening by itself this soon is about to refill for free, and no reading taken after a use could tell the
 * two apart: it is left out of what a use is for. Longer than the last proving reading takes to be asked for.
 */
const REOPENS_SOON_MS = 10 * 60_000;
/** Less than this used and there is nothing worth giving back. */
const WORTH_REFILLING_PERCENT = 1;

export interface DatedUsage {
  five_hour: WindowReading & { statedNull: boolean };
  weekly: WindowReading;
  fable: WindowReading;
}

const scopedModel = (item: JsonRecord): string => {
  const model = isRecord(item.scope) && isRecord(item.scope.model) ? item.scope.model : undefined;
  return typeof model?.display_name === "string" ? model.display_name : "";
};

/** Fable's weekly limit, from both statements the CLI makes of it; undefined when one is malformed. */
function fableReading(rateLimits: JsonRecord): WindowReading | undefined {
  const reading: WindowReading = { percents: [], resets: [] };
  const listed = Array.isArray(rateLimits.limits) ? rateLimits.limits : [];
  const whole = addNamed(reading, rateLimits.seven_day_overage_included) && listed
    .filter((item): item is JsonRecord => isRecord(item) && item.kind === "weekly_scoped" && /fable/i.test(scopedModel(item)))
    .every((item) => addStatement(reading, item.percent, item.resets_at));
  return whole ? reading : undefined;
}

/** A 5-hour window the CLI states as null, beside a readable week, is one that is not open: nothing of it is used. */
export function datedUsage(rateLimits: JsonRecord | undefined): DatedUsage | undefined {
  const base = usageForReset(rateLimits);
  const fable = rateLimits ? fableReading(rateLimits) : undefined;
  if (!base || !fable) return undefined;
  const { fiveHour, weekly } = base;
  const unopened = fiveHour.statedNull && fiveHour.percents.length === 0 && weekly.percents.length > 0;
  return { five_hour: unopened ? { ...fiveHour, percents: [0] } : fiveHour, weekly, fable };
}

/** Whether the 5-hour window is known and under `limit` percent: under its own limit unless one is given. */
export function fiveHourUnder(usage: DatedUsage | undefined, limit: number = SPENT_PERCENT): boolean {
  const percents = usage?.five_hour.percents ?? [];
  return percents.length > 0 && percents.every((percent) => percent < limit);
}

/** One limit as it stood before a use, for a later reading to be held against. */
export interface Baseline {
  limit: LimitName;
  percent: number;
  resetsAt: number;
}

/** The one reset time a window states; undefined when it states none, or two that disagree. */
function statedReset({ resets }: WindowReading): number | undefined {
  if (resets.length === 0) return undefined;
  const soonest = Math.min(...resets);
  return Math.max(...resets) - soonest > RESET_MOVED_TOLERANCE_MS ? undefined : soonest;
}

/** A limit that is spent and would not reopen by itself before the use-by date: waiting gains nothing. */
function spentToTheEnd(limit: LimitName, usage: DatedUsage, useBy: number, now: number): Baseline[] {
  const window = usage[limit];
  const resetsAt = statedReset(window);
  if (resetsAt === undefined || resetsAt < useBy || resetsAt - now < REOPENS_SOON_MS) return [];
  return window.percents.every((percent) => percent >= SPENT_PERCENT) ? [{ limit, percent: SPENT_PERCENT, resetsAt }] : [];
}

/** The fullest limit worth giving back in the reset's last stretch. */
function lastStretch(limits: readonly LimitName[], usage: DatedUsage, useBy: number, now: number): Baseline[] {
  const remaining = useBy - now;
  if (remaining >= LAST_STRETCH_MS || remaining <= TOO_LATE_MS) return [];
  const used = limits
    .map((limit) => ({ limit, percent: Math.min(...usage[limit].percents), resetsAt: statedReset(usage[limit]) }))
    .filter((entry) => entry.percent >= WORTH_REFILLING_PERCENT && !(entry.resetsAt !== undefined && entry.resetsAt - now < REOPENS_SOON_MS))
    .sort((a, b) => b.percent - a.percent);
  const [fullest] = used;
  return fullest?.resetsAt === undefined ? [] : [{ ...fullest, resetsAt: fullest.resetsAt }];
}

/**
 * Whether a held reset is due on this reading: the limits a later one must show refilled, or none. Never while the
 * 5-hour window is at its limit: there Claude Code's command can spend the weekly reset without asking.
 */
export function dueUse(reset: DatedReset, usage: DatedUsage | undefined, now: number): Baseline[] {
  const useBy = Date.parse(reset.useBy);
  if (reset.state !== "held" || useBy <= now || !usage || !fiveHourUnder(usage)) return [];
  const limits = REFILLS[reset.kind];
  if (limits.some((limit) => usage[limit].percents.length === 0)) return [];
  const spent = limits.flatMap((limit) => spentToTheEnd(limit, usage, useBy, now));
  if (spent.length > 0) return spent;
  return reset.needsLimit ? [] : lastStretch(limits, usage, useBy, now);
}

/** What keeps automatic use from a reset in its last stretch, where there is something it would give back. */
export type Hold = "usage-unknown" | "five-hour-full" | "needs-limit";

export function holdOn(reset: DatedReset, usage: DatedUsage, now: number): Hold | undefined {
  const limits = REFILLS[reset.kind];
  const unreadable = (limit: LimitName): boolean =>
    usage[limit].percents.length === 0 || (usage[limit].percents.some((percent) => percent >= WORTH_REFILLING_PERCENT) && statedReset(usage[limit]) === undefined);
  if (usage.five_hour.percents.length === 0 || limits.some(unreadable)) return "usage-unknown";
  const useBy = Date.parse(reset.useBy);
  if (lastStretch(limits, usage, useBy, now).length === 0) return undefined;
  if (!fiveHourUnder(usage, USE_UNDER_PERCENT)) return "five-hour-full";
  const spent = limits.flatMap((limit) => spentToTheEnd(limit, usage, useBy, now));
  return reset.needsLimit && spent.length === 0 ? "needs-limit" : undefined;
}

function refilled(usage: DatedUsage, before: Baseline, askedAt: number): boolean {
  // A window due to reopen by now would read lower whether or not anything was used.
  if (before.resetsAt - askedAt <= RESET_MOVED_TOLERANCE_MS) return false;
  const { percents } = usage[before.limit];
  if (percents.length === 0) return before.limit === "five_hour" && usage.five_hour.statedNull;
  return percents.every((percent) => percent < before.percent);
}

/** Whether a reading asked for at `askedAt`, after a use, shows every limit it was to refill as refilled. */
export function provesUse(usage: DatedUsage | undefined, before: readonly Baseline[], askedAt: number): boolean {
  return !!usage && before.length > 0 && before.every((baseline) => refilled(usage, baseline, askedAt));
}

export const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

/** The same kind with a use-by date on the same day, which is as near as an entered date is held to. */
export function sameReset(a: { kind: DatedResetKind; useBy: string }, b: { kind: DatedResetKind; useBy: number }): boolean {
  return a.kind === b.kind && sameDay(Date.parse(a.useBy), b.useBy);
}

/**
 * Whether an earlier attempt rules this one out, on this account or the Claude account under another key: the reset
 * itself was tried, or one like it was and could not be confirmed.
 */
export function attemptedBefore(attempts: readonly DatedAttempt[], identity: string, reset: DatedReset): boolean {
  return attempts
    .filter((attempt) => attempt.account === reset.account || attempt.identity === identity)
    .some((attempt) => attempt.resetId === reset.id
      || (attempt.outcome !== "used" && sameReset(reset, { kind: attempt.kind, useBy: Date.parse(attempt.useBy) })));
}

/** A reset Claude Code showed. `useBy` is the instant it stated. */
export interface FoundReset {
  kind: DatedResetKind;
  useBy: number;
}

/**
 * Puts a reset Claude Code showed on the record. One already there for the same day takes Claude Code's time; one
 * whose use could not be confirmed is left as it is; anything else is new.
 */
export function mergeFound(record: DatedResetRecord, account: string, found: FoundReset, now: number): void {
  const alike = record.resets.filter((reset) => reset.account === account && sameReset(reset, found));
  const open = alike.find((reset) => reset.state === "held" || reset.state === "needs-person");
  const useBy = new Date(found.useBy).toISOString();
  if (open) {
    if (found.useBy > Date.parse(open.useBy)) open.reminded = stillTold(open.reminded, found.useBy - now);
    Object.assign(open, { useBy, source: "claude" });
    delete open.needsLimit;
  } else if (!alike.some((reset) => reset.state === "uncertain")) {
    record.resets.push(newReset({ account, kind: found.kind, useBy, source: "claude" }, now));
  }
}

export function newReset(given: Pick<DatedReset, "account" | "kind" | "useBy" | "source">, now: number): DatedReset {
  return { id: randomUUID(), ...given, state: "held", addedAt: new Date(now).toISOString(), reminded: [] };
}

/** Marks what has passed its use-by date. An unconfirmed one stays, as the operator is still to check it. */
export function expireResets(record: DatedResetRecord, now: number): boolean {
  const past = record.resets.filter((reset) => (reset.state === "held" || reset.state === "needs-person") && Date.parse(reset.useBy) <= now);
  for (const reset of past) reset.state = "expired";
  return past.length > 0;
}

/** Kept with a reset's delivered reminders: that automatic use was not taking it in its last stretch. */
export const HELD_BACK_KEY = "held-back";

export interface Reminder {
  /** What to mark as told once it is delivered. */
  keys: string[];
}

const NOTICE_BEFORE: ReadonlyArray<readonly [key: string, ms: number]> = [["3d", 72 * 3_600_000], ["24h", 24 * 3_600_000], ["3h", 3 * 3_600_000]];

/** What stays told once a reset turns out to have `remaining` left, which is more than was thought. */
function stillTold(reminded: readonly string[], remaining: number): string[] {
  const ahead = NOTICE_BEFORE.filter(([, ms]) => remaining > ms).map(([key]) => key);
  return reminded.filter((key) => !ahead.includes(key) && !(key === HELD_BACK_KEY && remaining >= LAST_STRETCH_MS));
}

/** The latest time reminder that has come due and has not been sent; the earlier ones it stands for are marked with it. */
export function timeReminder(reset: DatedReset, now: number): Reminder | undefined {
  const remaining = Date.parse(reset.useBy) - now;
  if (remaining <= 0) return undefined;
  const passed = NOTICE_BEFORE.filter(([, ms]) => remaining <= ms).map(([key]) => key);
  const latest = passed.at(-1);
  return latest === undefined || reset.reminded.includes(latest) ? undefined : { keys: passed };
}

/** A usage history window's name as the limit it is. */
function limitOfWindow(name: string): LimitName | undefined {
  if (name === "5h") return "five_hour";
  if (name === "7d") return "weekly";
  return /^7d .*(fable|overage_included)/i.test(name) ? "fable" : undefined;
}

/** Two readings of one window state its reset within this much of each other (seconds). */
const SAME_WINDOW_SECONDS = 300;

function toldOfWindow(reset: DatedReset, limit: LimitName, resetsAt: number): boolean {
  return reset.reminded.some((key) => {
    const [tag, of, at] = key.split(":");
    return tag === "full" && of === limit && Math.abs(Number(at) - resetsAt) <= SAME_WINDOW_SECONDS;
  });
}

/** A limit this reset gives back has been reached, in a window not yet told of. */
export function limitReminder(reset: DatedReset, sample: UsageSample | undefined, now: number): Reminder | undefined {
  if (Date.parse(reset.useBy) <= now) return undefined;
  const keys = (sample?.windows ?? []).flatMap((window) => {
    const limit = limitOfWindow(window.name);
    const spent = limit !== undefined && REFILLS[reset.kind].includes(limit) && window.usedPercent >= SPENT_PERCENT && window.resetsAt * 1000 > now;
    return spent && !toldOfWindow(reset, limit, window.resetsAt) ? [`full:${limit}:${window.resetsAt}`] : [];
  });
  return keys.length > 0 ? { keys } : undefined;
}

export interface DatedResetsView {
  autoUse: boolean;
  /** Whether Claude Code offers one-off resets on this login: `unknown` until automatic use has looked. */
  offered: "unknown" | "yes" | "no";
  checkedAt?: string;
  /** `remindOnly`: held, but already tried once, so automatic use will not take it again. Not while that try is still being confirmed. */
  resets: Array<Pick<DatedReset, "id" | "kind" | "useBy" | "source" | "needsLimit" | "state"> & { remindOnly?: boolean }>;
}

function viewOf(reset: DatedReset, attempts: readonly DatedAttempt[], now: number, identity: string): DatedResetsView["resets"][number] {
  const { id, kind, useBy, source, needsLimit, state } = reset;
  const past = (state === "held" || state === "needs-person") && Date.parse(useBy) <= now;
  const settled = attempts.filter((attempt) => attempt.outcome !== "submitting");
  const tried = state === "held" && !past && attemptedBefore(settled, identity, reset);
  return { id, kind, useBy, source, ...(needsLimit ? { needsLimit } : {}), state: past ? "expired" : state, ...(tried ? { remindOnly: true } : {}) };
}

/**
 * What `GET /api/engine-limits` says of one local Claude account. `identity`: the Claude account it is signed in to,
 * when known, as an attempt made through another key counts for that one too.
 */
export function datedResetsView(record: DatedResetRecord | undefined, account: string, now: number, identity = ""): DatedResetsView {
  if (!record) return { autoUse: false, offered: "unknown", resets: [] };
  const settings = record.accounts[account] ?? {};
  const resets = record.resets
    .filter((reset) => reset.account === account)
    .sort((a, b) => Date.parse(a.useBy) - Date.parse(b.useBy))
    .map((reset) => viewOf(reset, record.attempts, now, identity));
  return {
    autoUse: settings.autoUse === true,
    offered: settings.offered ?? "unknown",
    ...(settings.checkedAt ? { checkedAt: settings.checkedAt } : {}),
    resets,
  };
}
