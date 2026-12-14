import type { Database as DatabaseType } from "better-sqlite3";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import type { WorkItem } from "../work-items/store.js";
import { HUMAN_ASSIGNEE_EXPR_SQL } from "../work-items/todo-people.js";
import { dateOnlyFields, readDateOnly } from "./precision.js";
import { ownsSchedule } from "./store.js";

/** `todo_schedule`: a Todo's scheduling fields, held beside it. */

export type EstimateKind = "confirmed" | "suggested" | "default";
export type DeadlineKind = "soft" | "hard";

/** What an auto-scheduled Todo with no estimate is given, marked `default` (FR-013). */
export const DEFAULT_ESTIMATE_MIN = 30;

export interface ScheduleFields {
  /** The calendar chosen for the Todo; null while it follows its person. */
  owner: string | null;
  estimateMin: number | null;
  estimateKind: EstimateKind | null;
  progressMin: number;
  autoSchedule: boolean;
  minChunkMin: number | null;
  noChunks: boolean;
  scheduleId: string | null;
  deadlineKind: DeadlineKind;
  fixedStart: string | null;
  fixedDurationMin: number | null;
  seriesId: string | null;
  dailyCapMin: number | null;
}

/** What a Todo with no row has. */
const UNSCHEDULED: ScheduleFields = {
  owner: null, estimateMin: null, estimateKind: null, progressMin: 0, autoSchedule: false, minChunkMin: null,
  noChunks: false, scheduleId: null, deadlineKind: "soft", fixedStart: null, fixedDurationMin: null,
  seriesId: null, dailyCapMin: null,
};

const COLUMNS: Readonly<Record<keyof ScheduleFields, string>> = {
  owner: "owner", estimateMin: "estimate_min", estimateKind: "estimate_kind", progressMin: "progress_min",
  autoSchedule: "auto_schedule", minChunkMin: "min_chunk_min", noChunks: "no_chunks", scheduleId: "schedule_id",
  deadlineKind: "deadline_kind", fixedStart: "fixed_start", fixedDurationMin: "fixed_duration_min",
  seriesId: "series_id", dailyCapMin: "daily_cap_min",
};

export const SCHEDULE_COLUMNS = Object.keys(COLUMNS) as Array<keyof ScheduleFields>;

export function readScheduleFields(db: DatabaseType, todoId: string): ScheduleFields {
  const select = SCHEDULE_COLUMNS.map((key) => `${COLUMNS[key]} AS "${key}"`).join(", ");
  const row = db.prepare(`SELECT ${select} FROM todo_schedule WHERE todo_id = ?`).get(todoId) as
    (Omit<ScheduleFields, "autoSchedule" | "noChunks"> & { autoSchedule: number; noChunks: number }) | undefined;
  return row ? { ...row, autoSchedule: row.autoSchedule === 1, noChunks: row.noChunks === 1 } : { ...UNSCHEDULED };
}

export function writeScheduleFields(db: DatabaseType, todoId: string, fields: ScheduleFields, at: string): void {
  const values = SCHEDULE_COLUMNS.map((key) => {
    const value = fields[key];
    return typeof value === "boolean" ? Number(value) : value;
  });
  const columns = SCHEDULE_COLUMNS.map((key) => COLUMNS[key]);
  db.prepare(
    `INSERT INTO todo_schedule (todo_id, ${columns.join(", ")}, updated_at) VALUES (?, ${columns.map(() => "?").join(", ")}, ?)
     ON CONFLICT(todo_id) DO UPDATE SET ${[...columns, "updated_at"].map((column) => `${column} = excluded.${column}`).join(", ")}`,
  ).run(todoId, ...values, at);
}

/** `scheduleOwnerOf` as SQL, for a query on `work_items` left-joined to `todo_schedule` as `ts`. */
export const CALENDAR_OF_TODO_SQL = `COALESCE(ts.owner, ${HUMAN_ASSIGNEE_EXPR_SQL}, '${OPERATOR_ASSIGNEE}')`;

/**
 * Whose calendar a Todo is on: the one chosen for it, else its person's, else the operator's. A personal
 * board's owner joins this order once boards can be personal.
 */
export function scheduleOwnerOf(fields: Pick<ScheduleFields, "owner">, item: Pick<WorkItem, "humanAssignee">): string {
  return fields.owner ?? item.humanAssignee ?? OPERATOR_ASSIGNEE;
}

/** Null when the Todo has no estimate. Progress past the estimate leaves nothing, not less than nothing. */
export function remainingMinutes(fields: Pick<ScheduleFields, "estimateMin" | "progressMin">): number | null {
  return fields.estimateMin === null ? null : Math.max(0, fields.estimateMin - fields.progressMin);
}

/** What the last placement said of the Todo's deadline; a Todo it has not placed has no state. */
function deadlineOf(db: DatabaseType, todoId: string): { deadlineState: string | null; riskReason: string | null } {
  const row = db.prepare("SELECT state, why FROM calendar_deadline_states WHERE todo_id = ?").get(todoId) as
    { state: string; why: string | null } | undefined;
  return { deadlineState: row?.state ?? null, riskReason: row?.why ?? null };
}

/** The `GET /api/work-items/:id/schedule` body. */
export function scheduleView(db: DatabaseType, item: WorkItem) {
  const fields = readScheduleFields(db, item.id);
  const owner = scheduleOwnerOf(fields, item);
  return {
    todoId: item.id,
    owner,
    estimateMin: fields.estimateMin,
    estimateKind: fields.estimateKind,
    progressMin: fields.progressMin,
    remainingMin: remainingMinutes(fields),
    autoSchedule: fields.autoSchedule,
    minChunkMin: fields.minChunkMin,
    noChunks: fields.noChunks,
    dailyCapMin: fields.dailyCapMin,
    // A schedule of a calendar the Todo has since left reads as the owner's default.
    scheduleId: fields.scheduleId && ownsSchedule(db, owner, fields.scheduleId) ? fields.scheduleId : null,
    deadlineKind: fields.deadlineKind,
    fixedStart: fields.fixedStart,
    fixedDurationMin: fields.fixedDurationMin,
    seriesId: fields.seriesId,
    ...dateOnlyFields(item, readDateOnly(db, item.id)),
    ...deadlineOf(db, item.id),
    version: item.version,
  };
}
