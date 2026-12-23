import fs from "node:fs";
import path from "node:path";
import { ACCOUNT_BOOST_FILE } from "./paths.js";

/**
 * The temporary account boost, and the file it lives in.
 *
 * A boost makes one Claude account the default for every session that starts while
 * it lasts. It is runtime state, deliberately not configuration: it survives a restart
 * (a file under the instance's `state/` directory) and never touches `config.yaml` or
 * an agent's file, so there is nothing to remember to undo. Every record carries the
 * moment it ends, so a record can never outlive its window because a sweeper did not
 * run: a reader asks `activeAccountBoost` and an ended boost reads as none.
 */

export interface AccountBoost {
  /** The account key the boost makes the default (`claude`, or `claude:<profile key>`). */
  account: string;
  /** ISO. When the operator turned it on. */
  startedAt: string;
  /** ISO. When it stops by itself. */
  endsAt: string;
  /** `reset`: the end is the account's own reset time; `custom`: the operator picked it. */
  endsAtSource: "reset" | "custom";
  /** With `reset`: the usage window whose reset it is (`5h`, `7d`). */
  window?: string;
}

function isIso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isSource(value: unknown): value is AccountBoost["endsAtSource"] {
  return value === "reset" || value === "custom";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The record as the file holds it, or undefined for anything that is not a whole one. */
function parsed(raw: unknown): AccountBoost | undefined {
  if (!isRecord(raw)) return undefined;
  const { account, startedAt, endsAt, endsAtSource, window } = raw;
  if (typeof account !== "string" || !account || !isIso(startedAt) || !isIso(endsAt) || !isSource(endsAtSource)) return undefined;
  return { account, startedAt, endsAt, endsAtSource, ...(typeof window === "string" && window ? { window } : {}) };
}

/** The stored boost, ended or not; undefined when there is none or the file is unreadable. */
export function readStoredAccountBoost(file: string = ACCOUNT_BOOST_FILE): AccountBoost | undefined {
  try {
    return parsed(JSON.parse(fs.readFileSync(file, "utf-8")));
  } catch {
    return undefined;
  }
}

/** The boost that is on now: stored, and not past its end. */
export function activeAccountBoost(now: Date = new Date(), file: string = ACCOUNT_BOOST_FILE): AccountBoost | undefined {
  const boost = readStoredAccountBoost(file);
  return boost && Date.parse(boost.endsAt) > now.getTime() ? boost : undefined;
}

/** Writes the boost whole (a temp file renamed over it), so a crash never leaves half of one. */
export function writeAccountBoost(boost: AccountBoost, file: string = ACCOUNT_BOOST_FILE): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(boost, null, 2), "utf-8");
  fs.renameSync(tmp, file);
}

/** Turns the boost off. Nothing to do when there is none. */
export function clearAccountBoost(file: string = ACCOUNT_BOOST_FILE): void {
  fs.rmSync(file, { force: true });
}
