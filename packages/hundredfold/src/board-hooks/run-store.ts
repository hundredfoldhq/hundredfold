import { randomUUID } from "node:crypto";
import { initDb } from "../shared/db.js";
import { calendarChainOfFire, calendarRunRowOf, lastCalendarRunOf, type CalendarRunRow } from "../calendar/hooks/run-store.js";
import { boardMemberIdOf } from "../calendar/privacy/readable.js";
import type { ActionOutcome, HookRun, HookRunAction, HookRunStatus } from "./types.js";

/** Rows older than this, and rows beyond the newest {@link RETENTION_ROWS}, are pruned. */
export const RETENTION_MS = 30 * 24 * 60 * 60_000;
export const RETENTION_ROWS = 10_000;
/** Pruning runs at write time, at most this often per process. */
const PRUNE_INTERVAL_MS = 60 * 60_000;
let lastPruneMs = 0;

interface RunRow {
  id: string; fire_id: string; hook: string; event: string; event_id: string; todo_id: string;
  action: HookRunAction; status: HookRunStatus; session_id: string | null; exit_code: number | null;
  error: string | null; output: string | null; payload: string; chain: string;
  started_at: string; finished_at: string | null; started_ms: number;
}

export interface NewRun {
  fireId: string;
  hook: string;
  event: string;
  eventId: string;
  todoId: string;
  action: HookRunAction;
  status: HookRunStatus;
  payload: unknown;
  chain: string[];
  error?: string;
}

function rowToRun(row: RunRow, detail: boolean): HookRun {
  const run: HookRun = {
    kind: "todo", owner: null,
    id: row.id, fireId: row.fire_id, hook: row.hook, event: row.event, eventId: row.event_id, todoId: row.todo_id,
    action: row.action, status: row.status, sessionId: row.session_id, exitCode: row.exit_code, error: row.error,
    chain: JSON.parse(row.chain) as string[], startedAt: row.started_at, finishedAt: row.finished_at, startedMs: row.started_ms,
  };
  if (!detail) return run;
  return { ...run, output: row.output, payload: JSON.parse(row.payload) as unknown };
}

/** Delete rows past retention. Running rows stay: their action will still write its outcome. */
export function pruneRuns(nowMs: number): void {
  const db = initDb();
  db.prepare("DELETE FROM board_hook_runs WHERE status <> 'running' AND started_ms < ?").run(nowMs - RETENTION_MS);
  db.prepare(
    `DELETE FROM board_hook_runs WHERE status <> 'running' AND rowid NOT IN
       (SELECT rowid FROM board_hook_runs ORDER BY started_ms DESC, rowid DESC LIMIT ?)`,
  ).run(RETENTION_ROWS);
}

function pruneIfDue(nowMs: number): void {
  if (nowMs - lastPruneMs < PRUNE_INTERVAL_MS) return;
  lastPruneMs = nowMs;
  pruneRuns(nowMs);
}

/** Test seam: let the next write prune regardless of when the last one did. */
export function __resetBoardHookPruneForTest(): void {
  lastPruneMs = 0;
}

export function insertRun(run: NewRun, nowMs = Date.now()): string {
  const id = `bhr_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const now = new Date(nowMs).toISOString();
  const finished = run.status === "running" ? null : now;
  initDb().prepare(
    `INSERT INTO board_hook_runs
       (id, fire_id, hook, event, event_id, todo_id, action, status, error, payload, chain, started_at, finished_at, started_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, run.fireId, run.hook, run.event, run.eventId, run.todoId, run.action, run.status, run.error ?? null,
    JSON.stringify(run.payload), JSON.stringify(run.chain), now, finished, nowMs,
  );
  pruneIfDue(nowMs);
  return id;
}

/** Record how a running action ended. A row that is not running any more is left alone. */
export function finishRun(id: string, outcome: ActionOutcome): HookRunStatus | undefined {
  const result = initDb().prepare(
    `UPDATE board_hook_runs SET status = ?, session_id = COALESCE(?, session_id), exit_code = ?, error = ?, output = ?, finished_at = ?
     WHERE id = ? AND status = 'running'`,
  ).run(outcome.status, outcome.sessionId ?? null, outcome.exitCode ?? null, outcome.error ?? null, outcome.output ?? null, new Date().toISOString(), id);
  return result.changes > 0 ? outcome.status : undefined;
}

/** At boot: whatever a previous process left `running` can no longer finish. */
export function interruptLeftoverRuns(): number {
  const result = initDb().prepare(
    `UPDATE board_hook_runs SET status = 'interrupted', finished_at = ?, error = COALESCE(error, 'the gateway stopped before this action finished')
     WHERE status = 'running'`,
  ).run(new Date().toISOString());
  return result.changes;
}

export interface RunFilter {
  hook?: string;
  status?: HookRunStatus;
  todo?: string;
  limit?: number;
  before?: string;
}

export const RUN_PAGE_DEFAULT = 50;
export const RUN_PAGE_MAX = 200;

/** Both logs as one list, ordered by start time (milliseconds), then calendar runs after Todo runs, then insertion order. */
const CALENDAR_MS = "(CAST(strftime('%s', started_at) AS INTEGER) * 1000 + CAST(substr(started_at, 21, 3) AS INTEGER))";
const MERGED = `(SELECT started_ms AS ms, 0 AS src, rowid AS rid, id, hook, status, todo_id AS todo FROM board_hook_runs
                 UNION ALL
                 SELECT ${CALENDAR_MS} AS ms, 1 AS src, rowid AS rid, id, hook_id AS hook, status, NULL AS todo FROM calendar_hook_runs)`;

function filterClause(filter: RunFilter): { where: string; args: unknown[] } {
  const conditions: string[] = [];
  const args: unknown[] = [];
  for (const [column, value] of [["hook", filter.hook], ["status", filter.status], ["todo", filter.todo]] as const) {
    if (value === undefined) continue;
    conditions.push(`${column} = ?`);
    args.push(value);
  }
  if (filter.before) {
    const cursor = initDb().prepare(`SELECT ms, src, rid FROM ${MERGED} WHERE id = ?`).get(filter.before) as { ms: number; src: number; rid: number } | undefined;
    // An unknown cursor (pruned since the page was served) ends the listing rather than restarting it.
    conditions.push(cursor ? "(ms, src, rid) < (?, ?, ?)" : "0");
    if (cursor) args.push(cursor.ms, cursor.src, cursor.rid);
  }
  return { where: conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "", args };
}

/** A calendar run's row for the log. Its words are the hook's own: of a member's calendar the hook was told whose it is, what happened and how many changes (FR-054, C41). */
function calendarRunToRun(row: CalendarRunRow, detail: boolean): HookRun {
  const memberOwned = boardMemberIdOf(initDb(), row.owner) !== undefined;
  const run: HookRun = {
    kind: "calendar", owner: row.owner,
    id: row.id, fireId: row.id, hook: row.hook_id, event: row.event, eventId: "", todoId: "",
    action: row.action, status: row.status, sessionId: null, exitCode: null,
    // What a failed action said can repeat what it was given or what its session answered; for a member's calendar that is not shown.
    error: row.status === "error" && memberOwned ? "the action failed (its message is not shown for a member's calendar)" : row.error,
    chain: JSON.parse(row.chain) as string[], startedAt: row.started_at, finishedAt: row.ended_at, startedMs: Date.parse(row.started_at),
  };
  return detail ? { ...run, output: null, payload: null } : run;
}

/** Newest first, from both logs. `nextBefore` is the cursor for the next page, or null at the end. List rows carry no payload or output. */
export function listRuns(filter: RunFilter): { runs: HookRun[]; nextBefore: string | null } {
  const limit = Math.min(RUN_PAGE_MAX, Math.max(1, Math.floor(filter.limit ?? RUN_PAGE_DEFAULT)));
  const { where, args } = filterClause(filter);
  const db = initDb();
  const keys = db.prepare(`SELECT id, src FROM ${MERGED} ${where} ORDER BY ms DESC, src DESC, rid DESC LIMIT ?`).all(...args, limit + 1) as Array<{ id: string; src: number }>;
  const page = keys.slice(0, limit);
  const runs = page.flatMap(({ id, src }) => {
    const run = src === 1 ? runOfCalendar(id, false) : runOfBoard(id, false);
    return run ? [run] : [];
  });
  return { runs, nextBefore: keys.length > limit ? page[page.length - 1].id : null };
}

function runOfBoard(id: string, detail: boolean): HookRun | undefined {
  const row = initDb().prepare("SELECT * FROM board_hook_runs WHERE id = ?").get(id) as RunRow | undefined;
  return row ? rowToRun(row, detail) : undefined;
}

function runOfCalendar(id: string, detail: boolean): HookRun | undefined {
  const row = calendarRunRowOf(id);
  return row ? calendarRunToRun(row, detail) : undefined;
}

export function getRun(id: string): HookRun | undefined {
  return runOfBoard(id, true) ?? runOfCalendar(id, true);
}

/** The newest run a hook wrote, on a Todo or a calendar event, for the hooks list. */
export function lastRunOf(hook: string): { startedAt: string; status: HookRunStatus } | undefined {
  const row = initDb().prepare(
    "SELECT started_at AS startedAt, status FROM board_hook_runs WHERE hook = ? ORDER BY started_ms DESC, rowid DESC LIMIT 1",
  ).get(hook) as { startedAt: string; status: HookRunStatus } | undefined;
  const calendar = lastCalendarRunOf(hook);
  if (!row || !calendar) return row ?? calendar;
  return calendar.startedAt > row.startedAt ? calendar : row;
}

/** The chain a hook's spawn recorded, found by the fire id its session's `sourceRef` carries (a calendar hook's run id too). */
export function chainOfFire(fireId: string): string[] {
  const row = initDb().prepare(
    "SELECT chain FROM board_hook_runs WHERE fire_id = ? AND action = 'spawn' ORDER BY started_ms DESC, rowid DESC LIMIT 1",
  ).get(fireId) as { chain: string } | undefined;
  return row ? (JSON.parse(row.chain) as string[]) : calendarChainOfFire(fireId);
}
