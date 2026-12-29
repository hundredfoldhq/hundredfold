import fs from "node:fs";
import path from "node:path";
import { CLAUDE_WEEKLY_RESET_FILE, CLAUDE_WEEKLY_RESET_LEDGER_FILE } from "./paths.js";

/**
 * What the weekly 5-hour limit reset keeps on disk, in two files on purpose.
 *
 * - The opt-ins: which accounts the operator has switched it on for. Losing it turns the feature off.
 * - The ledger: every attempt, written before the key that could spend a reset. A ledger that exists and cannot be
 *   read is never overwritten and reads as `undefined`, which every caller takes as "do not press": turning the
 *   feature on or off must not be able to erase the record of a press.
 */

export type LimitResetOutcome = "submitting" | "used" | "uncertain" | "needs-person" | "not-offered" | "unrecognised";

export interface LimitResetAttempt {
  /** The account key (`claude`, or `claude:<profile key>`). */
  account: string;
  /** Which Claude account the key signed in as then: two keys may name one. */
  identity: string;
  /** ISO. */
  at: string;
  /** ISO. The reset of the 5-hour window the attempt was made in. */
  windowResetsAt: string;
  outcome: LimitResetOutcome;
  /** ISO. When the CLI or the 7-day rule says another may be offered. */
  nextAvailableAt?: string;
}

export interface LimitResetLedger {
  attempts: LimitResetAttempt[];
  /** Per account key, when the operator was last told the command is not offered, or not in words known here. */
  notOfferedToldAt: Record<string, string>;
}

/** Attempts older than this are dropped, except each account's newest and its newest use. */
const RETENTION_MS = 30 * 86_400_000;

const OUTCOMES: readonly string[] = ["submitting", "used", "uncertain", "needs-person", "not-offered", "unrecognised"];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isIso = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** Every account the feature is switched on for. An unreadable file is none. */
export function readWeeklyResetOptIns(file: string = CLAUDE_WEEKLY_RESET_FILE): Set<string> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
    const accounts = isRecord(parsed) && Array.isArray(parsed.accounts) ? parsed.accounts : [];
    return new Set(accounts.filter(isText));
  } catch {
    return new Set();
  }
}

export function setWeeklyResetOptIn(account: string, enabled: boolean, file: string = CLAUDE_WEEKLY_RESET_FILE): void {
  const accounts = readWeeklyResetOptIns(file);
  if (enabled) accounts.add(account);
  else accounts.delete(account);
  writeDurably(file, { accounts: [...accounts].sort() });
}

function isAttempt(value: unknown): value is LimitResetAttempt {
  if (!isRecord(value)) return false;
  const { account, identity, at, windowResetsAt, outcome, nextAvailableAt } = value;
  if (!isText(account) || !isText(identity) || !isIso(at) || !isIso(windowResetsAt)) return false;
  return OUTCOMES.includes(outcome as string) && (nextAvailableAt === undefined || isIso(nextAvailableAt));
}

function parsedLedger(raw: unknown): LimitResetLedger | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.attempts) || !raw.attempts.every(isAttempt) || !isRecord(raw.notOfferedToldAt)) return undefined;
  const told = Object.entries(raw.notOfferedToldAt).filter((entry): entry is [string, string] => isIso(entry[1]));
  return { attempts: raw.attempts, notOfferedToldAt: Object.fromEntries(told) };
}

/** The ledger; empty when there is none yet, `undefined` when there is one that cannot be read whole. */
export function readWeeklyResetLedger(file: string = CLAUDE_WEEKLY_RESET_LEDGER_FILE): LimitResetLedger | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { attempts: [], notOfferedToldAt: {} } : undefined;
  }
  try {
    return parsedLedger(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function pruned(ledger: LimitResetLedger, now: number): LimitResetLedger {
  const newest = new Map<string, LimitResetAttempt>();
  for (const attempt of ledger.attempts) {
    newest.set(attempt.account, attempt);
    if (attempt.outcome === "used") newest.set(`used:${attempt.account}`, attempt);
  }
  const keep = new Set(newest.values());
  return { ...ledger, attempts: ledger.attempts.filter((attempt) => keep.has(attempt) || now - Date.parse(attempt.at) < RETENTION_MS) };
}

/** Writes the ledger and syncs it to disk. Throws when it cannot: the caller then does not press. */
export function writeWeeklyResetLedger(ledger: LimitResetLedger, file: string = CLAUDE_WEEKLY_RESET_LEDGER_FILE): void {
  writeDurably(file, pruned(ledger, Date.now()));
}

function syncPath(target: string, flags: string): void {
  const fd = fs.openSync(target, flags);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** A temp file synced and renamed over the target, then the directory synced, so a power cut keeps the record. */
export function writeDurably(file: string, value: unknown): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf-8");
  syncPath(tmp, "r+");
  fs.renameSync(tmp, file);
  // Windows cannot open a directory to sync it.
  if (process.platform !== "win32") syncPath(dir, "r");
}

let limitedListener: ((account: string) => void) | undefined;

/** The gateway registers here to hear that a turn found a Claude account at its limit. */
export function onClaudeAccountLimited(listener: ((account: string) => void) | undefined): void {
  limitedListener = listener;
}

export function announceClaudeAccountLimited(account: string): void {
  limitedListener?.(account);
}
