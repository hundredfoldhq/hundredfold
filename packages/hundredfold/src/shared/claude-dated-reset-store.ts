import fs from "node:fs";
import { writeDurably } from "./claude-weekly-reset-store.js";
import { logger } from "./logger.js";
import { CLAUDE_DATED_RESET_FILE } from "./paths.js";

/**
 * One-off limit resets with a use-by date (docs/usage-limits.md): what is held, per local Claude account, and every
 * attempt to use one. Runtime state, not config.
 *
 * One file, written whole and synced before it replaces the old one. A file that exists and cannot be read is never
 * overwritten and reads as `undefined`, which every caller takes as "do nothing": no change to the list may be able
 * to erase the record of a use.
 */

export const DATED_RESET_KINDS = ["five_hour", "weekly", "fable", "full"] as const;
export type DatedResetKind = (typeof DATED_RESET_KINDS)[number];

const STATES = ["held", "used", "expired", "uncertain", "needs-person"] as const;
export type DatedResetState = (typeof STATES)[number];

const OUTCOMES = ["submitting", "used", "uncertain"] as const;
export type DatedAttemptOutcome = (typeof OUTCOMES)[number];

export interface DatedReset {
  id: string;
  /** The account key (`claude`, or `claude:<profile key>`). */
  account: string;
  kind: DatedResetKind;
  /** ISO. */
  useBy: string;
  source: "entered" | "claude";
  /** Claude Code said it can only be used once a limit is reached. */
  needsLimit?: boolean;
  state: DatedResetState;
  /** ISO. */
  addedAt: string;
  /** The reminders already delivered. */
  reminded: string[];
}

export interface DatedAttempt {
  account: string;
  /** Which Claude account the key signed in as then: two keys may name one. */
  identity: string;
  resetId: string;
  kind: DatedResetKind;
  /** ISO. */
  useBy: string;
  /** ISO. */
  at: string;
  outcome: DatedAttemptOutcome;
}

export interface DatedAccount {
  /** The operator's opt-in to automatic use. */
  autoUse?: boolean;
  /** Whether Claude Code offered one-off resets on this login when last looked. */
  offered?: "yes" | "no";
  /** ISO. When that was. */
  checkedAt?: string;
  /** ISO. When a terminal was last opened for this account, whatever came of it. */
  ranAt?: string;
  /** ISO. When Claude Code last printed something where a reset was due, instead of asking. */
  refusedAt?: string;
}

export interface DatedResetRecord {
  resets: DatedReset[];
  attempts: DatedAttempt[];
  accounts: Record<string, DatedAccount>;
}

/** What is over is kept this long past its use-by date. */
const RETENTION_MS = 30 * 86_400_000;

const emptyRecord = (): DatedResetRecord => ({ resets: [], attempts: [], accounts: {} });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isIso = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const oneOf = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);
const optional = (value: unknown, is: (given: unknown) => boolean): boolean => value === undefined || is(value);
const isBoolean = (value: unknown): boolean => typeof value === "boolean";

function isReset(value: unknown): value is DatedReset {
  if (!isRecord(value) || !Array.isArray(value.reminded) || !value.reminded.every(isText)) return false;
  return [
    isText(value.id), isText(value.account), oneOf(DATED_RESET_KINDS, value.kind), isIso(value.useBy), isIso(value.addedAt),
    oneOf(["entered", "claude"], value.source), oneOf(STATES, value.state), optional(value.needsLimit, isBoolean),
  ].every(Boolean);
}

function isAttempt(value: unknown): value is DatedAttempt {
  if (!isRecord(value)) return false;
  return [
    isText(value.account), isText(value.identity), isText(value.resetId), oneOf(DATED_RESET_KINDS, value.kind),
    isIso(value.useBy), isIso(value.at), oneOf(OUTCOMES, value.outcome),
  ].every(Boolean);
}

function isAccount(value: unknown): value is DatedAccount {
  if (!isRecord(value)) return false;
  return [
    optional(value.autoUse, isBoolean), optional(value.offered, (given) => oneOf(["yes", "no"], given)),
    optional(value.checkedAt, isIso), optional(value.ranAt, isIso), optional(value.refusedAt, isIso),
  ].every(Boolean);
}

function parsed(raw: unknown): DatedResetRecord | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.resets) || !Array.isArray(raw.attempts) || !isRecord(raw.accounts)) return undefined;
  if (!raw.resets.every(isReset) || !raw.attempts.every(isAttempt) || !Object.values(raw.accounts).every(isAccount)) return undefined;
  return { resets: raw.resets, attempts: raw.attempts, accounts: raw.accounts as Record<string, DatedAccount> };
}

/** The record; empty when there is none yet, `undefined` when there is one that cannot be read whole. */
export function readDatedResets(file: string = CLAUDE_DATED_RESET_FILE): DatedResetRecord | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? emptyRecord() : undefined;
  }
  try {
    return parsed(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function pruned(record: DatedResetRecord, now: number): DatedResetRecord {
  const recent = (useBy: string): boolean => now - Date.parse(useBy) < RETENTION_MS;
  return {
    ...record,
    resets: record.resets.filter((reset) => reset.state === "held" || recent(reset.useBy)),
    attempts: record.attempts.filter((attempt) => attempt.outcome === "submitting" || recent(attempt.useBy)),
  };
}

/**
 * Reads the record, lets `change` edit it, and writes it back, all without yielding. False, with nothing written, when
 * the record cannot be read, the write fails, or `change` answers false.
 */
export function changeDatedResets(change: (record: DatedResetRecord) => boolean | void, file: string = CLAUDE_DATED_RESET_FILE): boolean {
  const record = readDatedResets(file);
  if (!record || change(record) === false) return false;
  try {
    writeDurably(file, pruned(record, Date.now()));
    return true;
  } catch (error) {
    logger.warn(`Claude one-off resets: could not write the record: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
