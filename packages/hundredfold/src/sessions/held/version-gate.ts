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

export type GateStatus = "unchecked" | "checking" | "passed" | "failed";

export interface GateEntry {
  engine: string;
  version: string;
  status: GateStatus;
  detail: string | null;
}

interface GateRow { engine: string; version: string; status: GateStatus; detail: string | null }

export function readGate(engine: string, version: string, revision: string = currentRevision()): GateEntry {
  const row = initDb().prepare("SELECT engine, version, status, detail FROM held_engine_checks WHERE engine = ? AND version = ? AND revision = ?")
    .get(engine, version, revision) as GateRow | undefined;
  return row ?? { engine, version, status: "unchecked", detail: null };
}

export function writeGate(engine: string, version: string, status: GateStatus, detail: string | null = null, when: { revision?: string; now?: string } = {}): void {
  const { revision = currentRevision(), now = new Date().toISOString() } = when;
  initDb().prepare(`INSERT INTO held_engine_checks (engine, version, revision, status, detail, checked_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(engine, version, revision) DO UPDATE SET status = excluded.status, detail = excluded.detail, checked_at = excluded.checked_at`)
    .run(engine, version, revision, status, detail, now);
}

/** A check found "checking" when the gateway started was cut off by it: it is tried again. */
export function forgetInterruptedChecks(): void {
  initDb().prepare("DELETE FROM held_engine_checks WHERE status = 'checking'").run();
}

export const BEING_CHECKED = "This assistant is being checked and cannot answer yet. Try again in a few minutes.";
export const NOT_AVAILABLE = "This assistant is not available on this version of its engine.";

export type GateVerdict = { ok: true } | { ok: false; waits: boolean; message: string };

/**
 * Whether a turn may run on `engine` at `version`; a version nobody has tried is started on by `startCheck`.
 * A version marked failed runs nothing. While the list of attempts is not finished, a chat waits and a run does not:
 * a run is held as strictly as a chat, which is stricter than a run on its own was. Once the list is finished, both
 * wait for a version to pass.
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
