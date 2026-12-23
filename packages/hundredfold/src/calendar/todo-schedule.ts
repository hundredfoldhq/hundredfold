import type { Database as DatabaseType } from "better-sqlite3";
import { notifyDispatchScheduleChanged } from "../work-items/dispatch-schedule-changes.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import type { WorkItem } from "../work-items/store.js";
import { HUMAN_ASSIGNEE_EXPR_SQL } from "../work-items/todo-people.js";
import { OPERATOR_SLOT_SQL } from "./operator-mode.js";
import { dateOnlyFields, readDateOnly } from "./precision.js";
import { readPreferredTime, writePreferredTime, type PreferredFlexMin } from "./preferred-time.js";
import { hasPeriodEndDue } from "./series-due.js";
import { zoneConfig } from "./start-instant.js";
import { ownerTimeZone, ownsSchedule } from "./store.js";

/** `todo_schedule`: a Todo's scheduling fields, held beside it. */

export type EstimateKind = "confirmed" | "suggested" | "default";
export type DeadlineKind = "soft" | "hard";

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
  /** `HH:MM` the placer aims the Todo's block at, in its calendar's zone; held beside the row (preferred-time.ts). Never with a fixed time. */
  preferredTime: string | null;
  /** How far from `preferredTime` the block may start, in minutes; 1440 is any time that day. Set whenever `preferredTime` is. */
  preferredFlexMin: number | null;
}

/** What a Todo with no row has. */
const UNSCHEDULED: ScheduleFields = {
  owner: null, estimateMin: null, estimateKind: null, progressMin: 0, autoSchedule: false, minChunkMin: null,
  noChunks: false, scheduleId: null, deadlineKind: "soft", fixedStart: null, fixedDurationMin: null,
  seriesId: null, dailyCapMin: null, preferredTime: null, preferredFlexMin: null,
};

/** The fields of `todo_schedule` itself; the preferred time is held in a table of its own. */
const COLUMNS: Readonly<Record<Exclude<keyof ScheduleFields, "preferredTime" | "preferredFlexMin">, string>> = {
  owner: "owner", estimateMin: "estimate_min", estimateKind: "estimate_kind", progressMin: "progress_min",
  autoSchedule: "auto_schedule", minChunkMin: "min_chunk_min", noChunks: "no_chunks", scheduleId: "schedule_id",
  deadlineKind: "deadline_kind", fixedStart: "fixed_start", fixedDurationMin: "fixed_duration_min",
  seriesId: "series_id", dailyCapMin: "daily_cap_min",
};

const STORED_COLUMNS = Object.keys(COLUMNS) as Array<keyof typeof COLUMNS>;

/** Every field a Todo's scheduling is made of, the preferred time's two included. */
export const SCHEDULE_COLUMNS = [...STORED_COLUMNS, "preferredTime", "preferredFlexMin"] as Array<keyof ScheduleFields>;

export function readScheduleFields(db: DatabaseType, todoId: string): ScheduleFields {
  const select = STORED_COLUMNS.map((key) => `${COLUMNS[key]} AS "${key}"`).join(", ");
  const row = db.prepare(`SELECT ${select} FROM todo_schedule WHERE todo_id = ?`).get(todoId) as
    (Omit<ScheduleFields, "autoSchedule" | "noChunks" | "preferredTime" | "preferredFlexMin"> & { autoSchedule: number; noChunks: number }) | undefined;
  const preferred = readPreferredTime(db, todoId);
  const held = { preferredTime: preferred?.time ?? null, preferredFlexMin: preferred?.flexMin ?? null };
  return row ? { ...row, autoSchedule: row.autoSchedule === 1, noChunks: row.noChunks === 1, ...held } : { ...UNSCHEDULED, ...held };
}

export function writeScheduleFields(db: DatabaseType, todoId: string, fields: ScheduleFields, at: string): void {
  // One time of its own, never two: a fixed time is where the Todo is, a preferred time is only where it is aimed.
  if (fields.fixedStart !== null && fields.preferredTime !== null) throw new Error("A Todo has a fixed time or a preferred time, not both");
  if ((fields.preferredTime === null) !== (fields.preferredFlexMin === null)) throw new Error("A preferred time and how far it may move go together");
  const values = STORED_COLUMNS.map((key) => {
    const value = fields[key];
    return typeof value === "boolean" ? Number(value) : value;
  });
  const columns = STORED_COLUMNS.map((key) => COLUMNS[key]);
  db.prepare(
    `INSERT INTO todo_schedule (todo_id, ${columns.join(", ")}, updated_at) VALUES (?, ${columns.map(() => "?").join(", ")}, ?)
     ON CONFLICT(todo_id) DO UPDATE SET ${[...columns, "updated_at"].map((column) => `${column} = excluded.${column}`).join(", ")}`,
  ).run(todoId, ...values, at);
  writePreferredTime(db, todoId, fields.preferredTime === null
    ? null
    : { time: fields.preferredTime, flexMin: fields.preferredFlexMin as PreferredFlexMin });
  notifyDispatchScheduleChanged();
}

/**
 * Whose calendar a Todo is on, before the operator's own account is folded into `@operator` (call C60). It is the
 * same order in both `scheduleOwnerOf` and its SQL twin, so each reads it from here.
 */
const CHOSEN_CALENDAR_SQL = `COALESCE(ts.owner, ${HUMAN_ASSIGNEE_EXPR_SQL}, '${OPERATOR_ASSIGNEE}')`;

/**
 * `scheduleOwnerOf` as SQL, for a query on `work_items` left-joined to `todo_schedule` as `ts`. The two are one rule
 * and are held together by `todo-schedule-owner.test.ts`: a change to one that the other lacks puts a Todo's blocks on
 * a calendar its reads do not look at.
 */
export const CALENDAR_OF_TODO_SQL =
  `(CASE WHEN ${CHOSEN_CALENDAR_SQL} = ${OPERATOR_SLOT_SQL} THEN '${OPERATOR_ASSIGNEE}' ELSE ${CHOSEN_CALENDAR_SQL} END)`;

/** Whether a person slot stands for the operator. The gateway sets it at boot, as `readZoneConfig` does its zone. */
let standsForOperator: (slot: string) => boolean = () => false;

export function readOperatorAccount(stands: (slot: string) => boolean): void {
  standsForOperator = stands;
}

/**
 * Whose calendar a Todo is on: the one chosen for it, else its person's, else the operator's. The operator's own
 * account is `@operator` in the answer, whichever of the three named it, so a calendar chosen on the Todo itself folds
 * in too. A personal board's owner joins this order once boards can be personal.
 */
export function scheduleOwnerOf(fields: Pick<ScheduleFields, "owner">, item: Pick<WorkItem, "humanAssignee">): string {
  const owner = fields.owner ?? item.humanAssignee ?? OPERATOR_ASSIGNEE;
  return standsForOperator(owner) ? OPERATOR_ASSIGNEE : owner;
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
  // A repeat's period end is no deadline of anybody's (C66): the Todo made with it is on track for nothing a person set.
  const dueFromRepeat = hasPeriodEndDue(db, item.id, ownerTimeZone(db, owner, zoneConfig()));
  const state = deadlineOf(db, item.id);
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
    preferredTime: fields.preferredTime,
    preferredFlexMin: fields.preferredFlexMin,
    seriesId: fields.seriesId,
    ...dateOnlyFields(item, readDateOnly(db, item.id)),
    ...(dueFromRepeat && state.deadlineState === "on_track" ? { ...state, deadlineState: null } : state),
    /** Its due date is the end of its repeat's period, and nobody changed it. */
    dueFromRepeat,
    version: item.version,
  };
}
