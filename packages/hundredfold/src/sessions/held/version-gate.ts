import { initDb } from "../../shared/db.js";
import { ATTEMPTS_COMPLETE, attemptsHash } from "./check/attempts.js";

/**
 * Engines update themselves, so a held turn runs only on a version that has passed the check, under the revision of the
 * hold and the list of attempts it passed it for, and only while that list is complete. Until it has, held chats
 * answer "being checked" and held runs wait (a run does not wait while the list is not finished); if it failed,
 * "not available on this version". The check itself is made by the gateway (check/run-check.ts).
 */

/** Changes whenever a release changes the hold, so that every version is tried again under it. */
export const HOLD_REVISION = "1";

/** What a pass is kept under: the revision of the hold and the list of attempts it passed, so a changed list is tried again. */
export function currentRevision(): string {
  return `${HOLD_REVISION}-${attemptsHash()}`;
}

/**
 * Whether the list of attempts a version is checked against is finished. The one place that says so outside the gate and the check's own
 * start, so that "may a member make an employee" reads it without a copy of the constant.
 */
export const attemptsComplete = (): boolean => ATTEMPTS_COMPLETE;

export type GateStatus = "unchecked" | "checking" | "passed" | "failed";

export interface GateEntry {
  engine: string;
  version: string;
  status: GateStatus;
  detail: string | null;
  /** When the row was last written, ISO; absent for a version never tried. */
  checkedAt?: string;
}

interface GateRow { engine: string; version: string; status: GateStatus; detail: string | null; checked_at: string }

export function readGate(engine: string, version: string, revision: string = currentRevision()): GateEntry {
  const row = initDb().prepare("SELECT engine, version, status, detail, checked_at FROM held_engine_checks WHERE engine = ? AND version = ? AND revision = ?")
    .get(engine, version, revision) as GateRow | undefined;
  return row ? { engine: row.engine, version: row.version, status: row.status, detail: row.detail, checkedAt: row.checked_at } : { engine, version, status: "unchecked", detail: null };
}

/**
 * A check that could not be finished stores no pass and no failure: the version goes back to unchecked, with how many
 * checks in a row were unfinished and why, so that the next one waits longer.
 */
const UNFINISHED = /^unfinished:(\d+):/;

export function unfinishedChecks(entry: GateEntry): number {
  const match = entry.status === "unchecked" ? UNFINISHED.exec(entry.detail ?? "") : null;
  return match ? Number(match[1]) : 0;
}

/** Puts the version back to unchecked, as the `count`th unfinished check in a row. */
export function writeUnfinished(engine: string, version: string, reason: string, count: number, now: string = new Date().toISOString()): void {
  writeGate(engine, version, "unchecked", `unfinished:${count}:${reason}`, { now });
}

const FIRST_RETRY_MS = 60_000;
const LONGEST_RETRY_MS = 60 * 60_000;

/** How long after an unfinished check the next may start: a minute, then twice as long each time, at most an hour. */
export function retryDelayMs(unfinished: number): number {
  return unfinished <= 0 ? 0 : Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** (unfinished - 1));
}

export function mayTryAgain(entry: GateEntry, now: number = Date.now()): boolean {
  const count = unfinishedChecks(entry);
  if (count === 0 || !entry.checkedAt) return true;
  return now >= Date.parse(entry.checkedAt) + retryDelayMs(count);
}

/**
 * How long until a version that is not being checked may be tried again: what is left of the wait after an unfinished check, 0 when it may be tried
 * now, and undefined while a check is running and for a version that failed (nothing is waited for).
 */
export function waitLeftMs(entry: GateEntry, now: number = Date.now()): number | undefined {
  if (entry.status === "checking" || entry.status === "failed") return undefined;
  const count = unfinishedChecks(entry);
  if (count === 0 || !entry.checkedAt) return 0;
  return Math.max(0, Date.parse(entry.checkedAt) + retryDelayMs(count) - now);
}

export function writeGate(engine: string, version: string, status: GateStatus, detail: string | null = null, when: { revision?: string; now?: string } = {}): void {
  const { revision = currentRevision(), now = new Date().toISOString() } = when;
  initDb().prepare(`INSERT INTO held_engine_checks (engine, version, revision, status, detail, checked_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(engine, version, revision) DO UPDATE SET status = excluded.status, detail = excluded.detail, checked_at = excluded.checked_at`)
    .run(engine, version, revision, status, detail, now);
}

/**
 * An owner's way to have a version that failed the check tried again: its row goes back to unchecked, and the next
 * held message or run starts the check. Only failed rows move; a pass is never made this way.
 */
export function retryFailedChecks(engine?: string): number {
  const db = initDb();
  const changed = engine
    ? db.prepare("UPDATE held_engine_checks SET status = 'unchecked', detail = NULL WHERE status = 'failed' AND engine = ?").run(engine)
    : db.prepare("UPDATE held_engine_checks SET status = 'unchecked', detail = NULL WHERE status = 'failed'").run();
  return changed.changes;
}

/** A check found "checking" when the gateway started was cut off by it: it is tried again. */
export function forgetInterruptedChecks(): void {
  initDb().prepare("UPDATE held_engine_checks SET status = 'unchecked' WHERE status = 'checking'").run();
}

/** Who is told when a check ends, however it ends: a member's scheduler run that waited for it (calendar/runs/service.ts). `unfinished` is how many in a row. */
export type GateSettledListener = (engine: string, version: string, status: "passed" | "failed" | "unfinished", unfinished: number) => void;
const settledListeners = new Set<GateSettledListener>();

export function onGateSettled(listener: GateSettledListener): () => void {
  settledListeners.add(listener);
  return () => { settledListeners.delete(listener); };
}

export function announceGateSettled(engine: string, version: string, status: "passed" | "failed" | "unfinished", unfinished = 0): void {
  for (const listener of settledListeners) {
    try { listener(engine, version, status, unfinished); } catch { /* one listener's trouble is not the check's */ }
  }
}

export const BEING_CHECKED = "This assistant is being checked and cannot answer yet. Try again in a few minutes.";
export const NOT_AVAILABLE = "This assistant is not available on this version of its engine.";

export type GateVerdict = { ok: true } | { ok: false; waits: boolean; message: string };

/**
 * Whether a turn may run on `engine` at `version`; a version nobody has tried is started on by `startCheck`.
 * A version marked failed runs nothing. While the list of attempts is not finished, a chat waits and a run does not:
 * a run is held exactly as a chat is. Once the list is finished, both wait for a version to pass.
 */
export function gateVerdict(
  engine: string,
  version: string | undefined,
  startCheck?: (engine: string, version: string) => void,
  who: { run?: boolean } = {},
): GateVerdict {
  if (!version) return { ok: false, waits: false, message: NOT_AVAILABLE };
  const entry = readGate(engine, version);
  if (entry.status === "failed") return { ok: false, waits: false, message: NOT_AVAILABLE };
  if (!ATTEMPTS_COMPLETE) return who.run ? { ok: true } : { ok: false, waits: true, message: BEING_CHECKED };
  if (entry.status === "passed") return { ok: true };
  if (entry.status === "unchecked") startCheck?.(engine, version);
  return { ok: false, waits: true, message: BEING_CHECKED };
}
