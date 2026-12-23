import { randomUUID } from "node:crypto";
import { initDb } from "../../shared/db.js";
import type { ActionOutcome, HookRunAction, HookRunStatus } from "../../board-hooks/types.js";
import type { CalendarHookEvent } from "../../shared/board-hooks-config.js";

/** Rows of `calendar_hook_runs`, the calendar events' share of the hook run log. The payload is never kept, only its digest. */

/** Rows older than this are pruned when a run is written. */
export const CALENDAR_HOOK_RETENTION_MS = 30 * 24 * 60 * 60_000;

export const newRunId = (): string => `chf_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

export interface NewCalendarHookRun {
  id: string;
  hookId: string;
  event: CalendarHookEvent;
  owner: string;
  payloadDigest: string;
  action: HookRunAction;
  status: HookRunStatus;
  chain: readonly string[];
  error?: string | null;
}

export function insertRun(run: NewCalendarHookRun, now = Date.now()): void {
  const db = initDb();
  db.prepare("DELETE FROM calendar_hook_runs WHERE status <> 'running' AND started_at < ?").run(new Date(now - CALENDAR_HOOK_RETENTION_MS).toISOString());
  db.prepare(
    `INSERT INTO calendar_hook_runs (id, hook_id, event, owner, payload_digest, action, status, chain, started_at, ended_at, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(run.id, run.hookId, run.event, run.owner, run.payloadDigest, run.action, run.status, JSON.stringify(run.chain),
    new Date(now).toISOString(), run.status === "running" ? null : new Date(now).toISOString(), run.error ?? null);
}

/** Record how an action ended; the status it settled on, or undefined when the row is gone or already settled. */
export function finishRun(id: string, outcome: ActionOutcome): HookRunStatus | undefined {
  const status: HookRunStatus = outcome.status;
  const changed = initDb().prepare("UPDATE calendar_hook_runs SET status = ?, error = ?, ended_at = ? WHERE id = ? AND status = 'running'")
    .run(status, outcome.error ?? null, new Date().toISOString(), id).changes;
  return changed > 0 ? status : undefined;
}

/** At boot: what was running in a process that is gone did not finish. */
export function interruptLeftoverRuns(): number {
  return initDb().prepare(
    "UPDATE calendar_hook_runs SET status = 'interrupted', ended_at = ?, error = COALESCE(error, 'the gateway stopped before this action finished') WHERE status = 'running'",
  ).run(new Date().toISOString()).changes;
}

/** The newest run a hook wrote on a calendar event. */
export function lastCalendarRunOf(hook: string): { startedAt: string; status: HookRunStatus } | undefined {
  return initDb().prepare(
    "SELECT started_at AS startedAt, status FROM calendar_hook_runs WHERE hook_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1",
  ).get(hook) as { startedAt: string; status: HookRunStatus } | undefined;
}

/** The chain a calendar hook's spawn recorded, found by the run id its session's `sourceRef` carries. */
export function calendarChainOfFire(fireId: string): string[] {
  const row = initDb().prepare("SELECT chain FROM calendar_hook_runs WHERE id = ? AND action = 'spawn'").get(fireId) as { chain: string } | undefined;
  return row ? (JSON.parse(row.chain) as string[]) : [];
}

export interface CalendarRunRow {
  id: string; hook_id: string; event: CalendarHookEvent; owner: string; action: HookRunAction; status: HookRunStatus;
  chain: string; started_at: string; ended_at: string | null; error: string | null;
}

/** One run as stored, without its digest (which tells two runs apart and is no use to a reader). */
export function calendarRunRowOf(id: string): CalendarRunRow | undefined {
  return initDb().prepare(
    "SELECT id, hook_id, event, owner, action, status, chain, started_at, ended_at, error FROM calendar_hook_runs WHERE id = ?",
  ).get(id) as CalendarRunRow | undefined;
}
