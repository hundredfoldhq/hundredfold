/**
 * The Claude plan usage, read from the Claude Code CLI.
 *
 * The gateway never sends the Claude login's token to Anthropic: it asks the CLI,
 * which holds the login. Two routes, neither of which starts a model turn:
 *
 * 1. `get_usage`, a stream-json control request, answers with the account's
 *    `rate_limits` as data, the shape the CLI's own usage screen is drawn from.
 * 2. For a release that does not know that request, `claude -p "/usage"` prints
 *    the same screen as text, which {@link parseClaudeUsageText} reads.
 *
 * Whatever the route, the result is the `rate_limits` shape `windowsFromClaudeUsage`
 * reads, or undefined: unavailable. Nothing here throws, and nothing is guessed.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeControlEnv, claudeControlRequest, CLAUDE_CONTROL_TIMEOUT_MS, CLAUDE_USAGE_TEXT_ARGS } from "./claude-cli-control.js";
import { claudeProfileDirExists, type ClaudeProfile } from "./claude-profile.js";
import { isRecord, type JsonRecord } from "./engine-limits-util.js";
import { killProcessTree, spawnableCommand } from "./windows-spawn.js";

/** A reading this fresh is served without asking the CLI again. */
export const CLAUDE_USAGE_TTL_MS = 60_000;
/** A read that came back empty is not retried sooner than this: a broken CLI is not started on every page load. */
export const CLAUDE_USAGE_FAILURE_TTL_MS = 30_000;

/** A month as written in full or abbreviated: not any word that happens to begin with three of its letters. */
const MONTH_NAME = /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)$/;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

interface ZonedFields { year: number; month: number; day: number; hour: number; minute: number }

function zonedFields(instantMs: number, timeZone: string): ZonedFields {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
  }).formatToParts(new Date(instantMs));
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

function sameFields(a: ZonedFields, b: ZonedFields): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute;
}

/**
 * The one instant at which `timeZone`'s wall clock reads `wanted`, or undefined
 * when there is none (a clock change skips it) or two (a clock change repeats it).
 * An unknown zone name is undefined too.
 */
function instantInZone(wanted: ZonedFields, timeZone: string): number | undefined {
  try {
    const guess = Date.UTC(wanted.year, wanted.month - 1, wanted.day, wanted.hour, wanted.minute);
    const DAY = 86_400_000;
    const offsetAt = (ms: number): number => {
      const f = zonedFields(ms, timeZone);
      return Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute) - Math.floor(ms / 60_000) * 60_000;
    };
    const candidates = new Set([guess - offsetAt(guess - DAY), guess - offsetAt(guess + DAY)]);
    const matches = [...candidates].filter((ms) => sameFields(zonedFields(ms, timeZone), wanted));
    return matches.length === 1 ? matches[0] : undefined;
  } catch {
    return undefined;
  }
}

/** 1 to 12 for a month written in full or abbreviated, else 0. */
function monthNumber(word: string): number {
  const name = word.toLowerCase();
  return MONTH_NAME.test(name) ? MONTHS.indexOf(name.slice(0, 3)) + 1 : 0;
}

interface ResetFields { month: number; day: number; hour: number; minute: number; zone: string }

/** `Dec 28, 6am (Europe/London)` as its parts, or undefined for any other layout or an impossible time. */
function resetFields(raw: string): ResetFields | undefined {
  const match = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s+\(((?:[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+)|UTC)\)$/i.exec(raw.trim());
  if (!match) return undefined;
  const month = monthNumber(match[1]);
  const day = Number(match[2]);
  const hour12 = Number(match[3]);
  const minute = match[4] === undefined ? 0 : Number(match[4]);
  if (month === 0 || day < 1 || day > 31 || hour12 < 1 || hour12 > 12 || minute > 59) return undefined;
  return { month, day, hour: (hour12 % 12) + (match[5].toLowerCase() === "pm" ? 12 : 0), minute, zone: match[6] };
}

/**
 * `Dec 28, 6am (Europe/London)` as an ISO instant. The text states no year, so it
 * is this year's or next year's, whichever puts the reset between a day ago and
 * two months ahead, which no real window is outside of. Anything this cannot
 * read exactly is undefined: no reset, never a guessed one. The zone must be an
 * IANA name (`Europe/London`) or UTC: an abbreviation such as IST names several.
 */
export function parseClaudeResetText(raw: string, nowMs: number): string | undefined {
  const fields = resetFields(raw);
  if (!fields) return undefined;
  let currentYear: number;
  try {
    currentYear = zonedFields(nowMs, fields.zone).year;
  } catch {
    return undefined;
  }
  for (const year of [currentYear, currentYear + 1]) {
    const instant = instantInZone({ year, month: fields.month, day: fields.day, hour: fields.hour, minute: fields.minute }, fields.zone);
    if (instant === undefined) return undefined;
    if (instant >= nowMs - 86_400_000 && instant <= nowMs + 62 * 86_400_000) return new Date(instant).toISOString();
  }
  return undefined;
}

/**
 * The text `/usage` prints, as the `limits` list `windowsFromClaudeUsage` reads:
 *
 *     Current session: 96% used · 3h 54m of 5h · resets Dec 21, 5pm (Europe/London)
 *     Current week (all models): 19% used · day 1 of 7 · resets Dec 28, 6am (Europe/London)
 *     Current week (Fable): 0% used · resets Dec 28, 6am (Europe/London)
 *
 * Only those lines are read; the rest of the screen is ignored. A line it does not
 * recognise adds nothing, and text with no recognised line is undefined.
 */
export function parseClaudeUsageText(output: string, nowMs: number): JsonRecord | undefined {
  const limits = output.split(/\r?\n/).map((line) => limitFromUsageLine(line, nowMs)).filter((limit) => limit !== undefined);
  return limits.length > 0 ? { limits } : undefined;
}

/** One `Current …: N% used · … · resets …` line as a `limits` entry, or undefined for any other line. */
function limitFromUsageLine(line: string, nowMs: number): JsonRecord | undefined {
  const match = /^\s*Current (session|week \(([^()]+)\)):\s*(\d{1,3}(?:\.\d+)?)%\s+used\b(.*)$/i.exec(line);
  if (!match) return undefined;
  const percent = Number(match[3]);
  if (!Number.isFinite(percent) || percent > 100) return undefined;
  const resetText = /·\s*resets\s+(.+?)\s*$/i.exec(match[4])?.[1];
  const resetsAt = resetText ? parseClaudeResetText(resetText, nowMs) : undefined;
  const item: JsonRecord = { percent: Math.round(percent), ...(resetsAt ? { resets_at: resetsAt } : {}) };
  if (match[1].toLowerCase() === "session") return { ...item, kind: "session" };
  const scope = match[2].trim();
  if (/^all models$/i.test(scope)) return { ...item, kind: "weekly_all" };
  return { ...item, kind: "weekly_scoped", scope: { model: { display_name: scope } } };
}

/** `claude -p "/usage" --output-format json` run in a scratch directory under the account's config dir, or undefined if it could not be run. */
function runUsageText(bin: string, profile: ClaudeProfile, baseEnv: NodeJS.ProcessEnv | undefined): Promise<string | undefined> {
  if (profile && !claudeProfileDirExists(profile)) return Promise.resolve(undefined);
  let cwd: string;
  try {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-claude-usage-"));
  } catch {
    return Promise.resolve(undefined);
  }
  const plan = spawnableCommand(bin, [...CLAUDE_USAGE_TEXT_ARGS]);
  return new Promise<string | undefined>((resolve) => {
    try {
      let timer: NodeJS.Timeout | undefined;
      const child = execFile(
        plan.command,
        plan.args,
        { cwd, env: claudeControlEnv(profile, baseEnv), maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...plan.options },
        (err, stdout) => {
          if (timer) clearTimeout(timer);
          resolve(err ? undefined : stdout);
        },
      );
      // execFile's own timeout signals the shell a Windows .cmd shim runs under, not the CLI beneath it.
      timer = setTimeout(() => {
        killProcessTree(child);
        setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* already gone */ } }, 1_000).unref();
      }, CLAUDE_CONTROL_TIMEOUT_MS);
      child.stdin?.on("error", () => undefined);
      child.stdin?.end();
    } catch {
      resolve(undefined);
    }
  }).finally(() => {
    fs.rm(cwd, { recursive: true, force: true }, () => undefined);
  });
}

/** What `claude -p "/usage" --output-format json` printed, as `rate_limits`. A local command (`local_command: "usage"`, no turn) with its screen in `result`. */
export function usageFromTextOutput(stdout: string, nowMs: number): JsonRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    // Not the local command, or a model turn: whatever it printed is not the usage screen.
    if (!isRecord(parsed) || parsed.local_command !== "usage" || parsed.num_turns !== 0 || parsed.is_error === true) return undefined;
    return typeof parsed.result === "string" ? parseClaudeUsageText(parsed.result, nowMs) : undefined;
  } catch {
    return undefined;
  }
}

async function readUsageFromText(bin: string, profile: ClaudeProfile, env: NodeJS.ProcessEnv | undefined, nowMs: number): Promise<JsonRecord | undefined> {
  const stdout = await runUsageText(bin, profile, env);
  return stdout ? usageFromTextOutput(stdout, nowMs) : undefined;
}

/** The `rate_limits` of a `get_usage` answer, or undefined when the CLI reports none (not signed in). */
export function rateLimitsFromControlResponse(response: Record<string, unknown>): JsonRecord | undefined {
  return isRecord(response.rate_limits) ? response.rate_limits : undefined;
}

export interface ClaudeUsageReadOptions {
  bin: string;
  /** A named profile's account (FR-071): the CLI runs under its `CLAUDE_CONFIG_DIR`. Null or absent: the default account. */
  profile?: ClaudeProfile;
  env?: NodeJS.ProcessEnv;
  nowMs?: number;
  /** A deliberate refresh: read again whatever is kept or already out. */
  fresh?: boolean;
}

async function readUsage(options: ClaudeUsageReadOptions): Promise<JsonRecord | undefined> {
  const profile = options.profile ?? null;
  const read = await claudeControlRequest({ bin: options.bin, subtype: "get_usage", profile, env: options.env });
  if (read.ok) return rateLimitsFromControlResponse(read.response);
  if (read.reason !== "unsupported") return undefined;
  return readUsageFromText(options.bin, profile, options.env, options.nowMs ?? Date.now());
}

interface UsageReading {
  value: JsonRecord | undefined;
  /** When the CLI was asked: a reading is as old as that, whenever it is handed out. */
  askedAtMs: number;
}

const readings = new Map<string, UsageReading>();
const inFlight = new Map<string, Promise<UsageReading>>();

/** The kept reading for `key` if it is still within its time to live: a minute, or half of that for a failed read. */
function freshReading(key: string, now: number): UsageReading | undefined {
  const cached = readings.get(key);
  if (!cached) return undefined;
  return now - cached.askedAtMs < (cached.value ? CLAUDE_USAGE_TTL_MS : CLAUDE_USAGE_FAILURE_TTL_MS) ? cached : undefined;
}

/** Test seam. */
export function clearClaudeCliUsageCache(): void {
  readings.clear();
  inFlight.clear();
}

/**
 * The account's `rate_limits` as the CLI reports them, with the moment the CLI
 * was asked for them, or undefined when the CLI is missing, cannot be read, is
 * not signed in, or answers with something unrecognised. One CLI start per
 * account per minute however often it is asked, and a start already out is
 * shared; `fresh` asks again whatever is kept. `HUNDREDFOLD_CLAUDE_USAGE_API=off`
 * reads nothing at all.
 *
 * The moment matters to a caller that compares the reading with something it
 * learned since: a limit recorded after the CLI was asked is newer than what
 * the CLI said, however recently the caller was handed it.
 */
export async function readClaudeCliUsageAt(options: ClaudeUsageReadOptions, env: NodeJS.ProcessEnv = process.env): Promise<UsageReading> {
  const childEnv = options.env ?? env;
  const now = options.nowMs ?? Date.now();
  if (childEnv.HUNDREDFOLD_CLAUDE_USAGE_API === "off") return { value: undefined, askedAtMs: now };
  const key = `${options.bin}\n${options.profile?.key ?? ""}`;
  if (!options.fresh) {
    const cached = freshReading(key, now);
    if (cached) return cached;
    const running = inFlight.get(key);
    if (running) return running;
  }
  const next = readUsage({ ...options, env: childEnv })
    .catch(() => undefined)
    .then((value): UsageReading => {
      const reading = { value, askedAtMs: now };
      // A read asked earlier that finishes later (a refresh overtook it) does not replace the newer one kept,
      // unless the newer one failed: a reading beats none, and the asked-at it keeps is its own.
      const kept = readings.get(key);
      if (!kept || kept.askedAtMs <= now || (kept.value === undefined && value !== undefined)) readings.set(key, reading);
      return reading;
    })
    .finally(() => { if (inFlight.get(key) === next) inFlight.delete(key); });
  inFlight.set(key, next);
  return next;
}

export async function readClaudeCliUsage(options: ClaudeUsageReadOptions, env: NodeJS.ProcessEnv = process.env): Promise<JsonRecord | undefined> {
  return (await readClaudeCliUsageAt(options, env)).value;
}
