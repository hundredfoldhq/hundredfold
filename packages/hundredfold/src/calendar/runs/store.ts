import type { Database as DatabaseType } from "better-sqlite3";
import { TOOLS_NOT_ATTACHED } from "../../sessions/held/handover.js";
import { newId } from "../placement-store.js";

/** Reads and writes of `calendar_runs`, and of the flag that says a calendar is owed a run. */

export type RunTrigger = "hourly" | "time_off" | "busy" | "override" | "sync" | "edit" | "manual" | "hook";
export type RunStatus = "skipped" | "refused" | "running" | "applied" | "failed" | "interrupted" | "undone";
export type SkipReason =
  "unchanged" | "daily_cap" | "monthly_cost_cap" | "concurrency" | "engine_unavailable" | "disabled" | "config_problem" |
  "unpriced_model";
/** As stored. `fail_reason` is CHECKed in homes already released, so a reason added later is read out of the summary. */
export type StoredFailReason = "deadline" | "no_submit" | "session_error";
/** `tools_missing`: the engine never got the run's two tools, so it was stopped before its model was asked anything. */
export type FailReason = StoredFailReason | "tools_missing";

/** A run's reason for failing as it is read: one that failed because its tools never came says so. */
export const FAIL_REASON_SQL = `CASE WHEN fail_reason = 'session_error' AND summary = '${TOOLS_NOT_ATTACHED.replace(/'/g, "''")}'
  THEN 'tools_missing' ELSE fail_reason END`;

export interface Span { start: string; end: string }

/** One thing a run did to the calendar. */
export interface AppliedChange {
  op: "place" | "move" | "remove" | "estimate";
  todoId: string;
  blockId: string | null;
  /** A block's times; for an estimate, the estimate and its mark. */
  before: Span | EstimateImage | null;
  after: Span | EstimateImage | null;
  why: string;
}

export interface EstimateImage { estimateMin: number | null; estimateKind: string | null }

export interface ProposedChange {
  op: AppliedChange["op"];
  todoId: string;
  blockId?: string;
  start?: string;
  end?: string;
  estimateMin?: number;
  why: string;
}

export interface RejectedChange { change: ProposedChange; rule: string; reason: string }

export interface CalendarRun {
  id: string;
  owner: string;
  trigger: RunTrigger;
  status: RunStatus;
  skipReason: SkipReason | null;
  failReason: FailReason | null;
  deadlineAt: string | null;
  fingerprint: string;
  sessionId: string | null;
  employee: string | null;
  engine: string | null;
  model: string | null;
  effort: string | null;
  costUsd: number | null;
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
  changes: AppliedChange[];
  rejected: RejectedChange[];
  atRisk: Array<{ kind: string; todoId: string } & Record<string, unknown>>;
}

/** A run's cost, once its session has come to rest: read from the session, whose last turn may be counted after that. */
const COST = `CASE WHEN cost_usd IS NULL THEN NULL
  ELSE MAX(cost_usd, COALESCE((SELECT total_cost FROM sessions WHERE sessions.id = calendar_runs.session_id), 0)) END`;

const SELECT = `SELECT id, owner, "trigger" AS "trigger", status, skip_reason AS skipReason, ${FAIL_REASON_SQL} AS failReason,
  deadline_at AS deadlineAt, fingerprint, session_id AS sessionId, employee, engine, model, effort, ${COST} AS costUsd,
  started_at AS startedAt, ended_at AS endedAt, summary, changes, rejected, at_risk AS atRisk FROM calendar_runs`;

type Row = Omit<CalendarRun, "changes" | "rejected" | "atRisk"> & { changes: string; rejected: string; atRisk: string };

const runOf = (row: Row): CalendarRun => ({
  ...row,
  changes: JSON.parse(row.changes) as CalendarRun["changes"],
  rejected: JSON.parse(row.rejected) as CalendarRun["rejected"],
  atRisk: JSON.parse(row.atRisk) as CalendarRun["atRisk"],
});

const select = (db: DatabaseType, where: string, ...values: unknown[]): CalendarRun[] =>
  (db.prepare(`${SELECT} ${where}`).all(...values) as Row[]).map(runOf);

export const readRun = (db: DatabaseType, id: string): CalendarRun | undefined => select(db, "WHERE id = ?", id)[0];

export const listRuns = (db: DatabaseType, owner: string, limit: number): CalendarRun[] =>
  select(db, "WHERE owner = ? ORDER BY started_at DESC, rowid DESC LIMIT ?", owner, limit);

export const runningRun = (db: DatabaseType, owner: string): CalendarRun | undefined =>
  select(db, "WHERE owner = ? AND status = 'running'", owner)[0];

export const runningRuns = (db: DatabaseType): CalendarRun[] => select(db, "WHERE status = 'running' ORDER BY started_at");

export const runsOfSession = (db: DatabaseType, sessionId: string): CalendarRun[] => select(db, "WHERE session_id = ?", sessionId);

/** The last run whose result stands on the calendar, or was taken back off it: what the next one is compared with. */
export const lastSettledRun = (db: DatabaseType, owner: string): CalendarRun | undefined =>
  select(db, "WHERE owner = ? AND status IN ('applied', 'undone') ORDER BY ended_at DESC, rowid DESC LIMIT 1", owner)[0];

export const lastAppliedRun = (db: DatabaseType, owner: string): CalendarRun | undefined =>
  select(db, "WHERE owner = ? AND status = 'applied' ORDER BY ended_at DESC, rowid DESC LIMIT 1", owner)[0];

export type NewRun = Pick<CalendarRun, "owner" | "trigger" | "status" | "fingerprint" | "startedAt"> &
  Partial<Pick<CalendarRun, "skipReason" | "deadlineAt" | "employee" | "engine" | "model" | "effort" | "endedAt" | "summary">>;

export function insertRun(db: DatabaseType, run: NewRun): string {
  const id = newId("run");
  db.prepare(
    `INSERT INTO calendar_runs (id, owner, "trigger", status, skip_reason, deadline_at, fingerprint, employee, engine,
       model, effort, started_at, ended_at, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, run.owner, run.trigger, run.status, run.skipReason ?? null, run.deadlineAt ?? null, run.fingerprint,
    run.employee ?? null, run.engine ?? null, run.model ?? null, run.effort ?? null, run.startedAt, run.endedAt ?? null, run.summary ?? null);
  return id;
}

export type RunPatch = Partial<Pick<CalendarRun,
  "status" | "fingerprint" | "sessionId" | "engine" | "model" | "effort" | "costUsd" | "endedAt" | "summary" |
  "changes" | "rejected" | "atRisk"> & { failReason: StoredFailReason | null }>;

const COLUMNS: Readonly<Record<keyof RunPatch, string>> = {
  status: "status", failReason: "fail_reason", fingerprint: "fingerprint", sessionId: "session_id", engine: "engine",
  model: "model", effort: "effort", costUsd: "cost_usd", endedAt: "ended_at", summary: "summary", changes: "changes",
  rejected: "rejected", atRisk: "at_risk",
};

export function updateRun(db: DatabaseType, id: string, patch: RunPatch): void {
  const keys = Object.keys(patch) as Array<keyof RunPatch>;
  const values = keys.map((key) => {
    const value = patch[key];
    return Array.isArray(value) ? JSON.stringify(value) : value;
  });
  db.prepare(`UPDATE calendar_runs SET ${keys.map((key) => `${COLUMNS[key]} = ?`).join(", ")} WHERE id = ?`).run(...values, id);
}

/** Sessions started for this calendar since `since`: what the daily cap counts. */
export const startedCount = (db: DatabaseType, owner: string, since: string): number =>
  db.prepare("SELECT COUNT(*) FROM calendar_runs WHERE owner = ? AND started_at >= ? AND status NOT IN ('skipped', 'refused')")
    .pluck().get(owner, since) as number;

/**
 * What this calendar's runs since `since` have cost, for the monthly limit. The turn ledger (engine-spend.ts) is asked
 * as well as the run: a stopped turn is counted after its run has closed, and a deleted session gives nothing back.
 */
export const costSince = (db: DatabaseType, owner: string, since: string): number =>
  db.prepare(
    `WITH run AS (SELECT session_id, cost_usd FROM calendar_runs WHERE owner = ? AND started_at >= ?),
       spent AS (SELECT session_id, SUM(cost) AS cost FROM engine_spend WHERE session_id IN (SELECT session_id FROM run) GROUP BY session_id)
     SELECT COALESCE(SUM(MAX(COALESCE(run.cost_usd, 0), COALESCE(spent.cost, 0))), 0) FROM run LEFT JOIN spent USING (session_id)`,
  ).pluck().get(owner, since) as number;

/** Whether a run was skipped for this reason since `since`. A skipped run that carries its own words (a member's allowance) is not one of them. */
export const skippedSince = (db: DatabaseType, owner: string, reason: SkipReason, since: string): boolean =>
  db.prepare("SELECT 1 FROM calendar_runs WHERE owner = ? AND skip_reason = ? AND started_at >= ? AND summary IS NULL").get(owner, reason, since) !== undefined;

/* ── What a run's words can name (FR-078) ───────────────────────────────────── */

export function recordRunTodos(db: DatabaseType, runId: string, todoIds: readonly string[]): void {
  const record = db.prepare("INSERT OR IGNORE INTO calendar_run_todos (run_id, todo_id) VALUES (?, ?)");
  for (const todoId of todoIds) record.run(runId, todoId);
}

/** Run `to` was given words of run `from`'s, so its own can name whatever those could. */
export function recordWordsGiven(db: DatabaseType, from: string, to: string): void {
  db.prepare("INSERT OR IGNORE INTO calendar_run_words (run_id, from_run_id) VALUES (?, ?)").run(to, from);
}

/** What is recorded of run after run, each statement prepared once: a calendar's runs can go back for years. */
export function runWordsReader(db: DatabaseType) {
  const shown = db.prepare("SELECT todo_id FROM calendar_run_todos WHERE run_id = ?").pluck();
  const given = db.prepare("SELECT from_run_id FROM calendar_run_words WHERE run_id = ?").pluck();
  return {
    /** The Todos a run was itself shown; none for a run from before they were recorded. */
    shownTo: (runId: string) => shown.all(runId) as string[],
    /** The runs whose words it was given. */
    givenTo: (runId: string) => given.all(runId) as string[],
  };
}

/* ── The owed run (FR-055) ──────────────────────────────────────────────────── */

export function setRunRequested(db: DatabaseType, owner: string, at: string | null): void {
  db.prepare("UPDATE calendar_owners SET run_requested_at = ? WHERE owner = ?").run(at, owner);
}

/** Calendars owed a run, the longest waiting first. */
export const requestedOwners = (db: DatabaseType): string[] =>
  db.prepare("SELECT owner FROM calendar_owners WHERE run_requested_at IS NOT NULL AND enabled = 1 ORDER BY run_requested_at, owner")
    .pluck().all() as string[];

export const enabledOwners = (db: DatabaseType): string[] =>
  db.prepare("SELECT owner FROM calendar_owners WHERE enabled = 1 ORDER BY owner").pluck().all() as string[];

/**
 * A block as it goes back on a calendar. A run's words go back only with the run, which says who may read them (FR-078):
 * when that is not known, the block says `instead`.
 */
export function withItsRun<T extends { reason: string; runId?: string | null }>(db: DatabaseType, block: T, instead: string): T & { runId: string | null } {
  if (block.runId === null || (block.runId && readRun(db, block.runId))) return { ...block, runId: block.runId };
  return { ...block, reason: instead, runId: null };
}
