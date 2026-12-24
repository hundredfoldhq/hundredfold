import { projectFilterCondition } from "./project-filter.js";
import { sprintFilterCondition } from "./sprints-schema.js";
import { HUMAN_ASSIGNEE_EXPR_SQL } from "./todo-people.js";

/**
 * The multi-value list filters: `match` (several values per field, is or is not) and the `start` / `due` date
 * filters. The query reader resolves "now", the zone and every day bound, so everything here is plain values and
 * SQL. A condition never evaluates to NULL, so negating it keeps the rows whose column is empty.
 */

export const MATCH_FIELDS = ["assignee", "humanAssignee", "department", "source", "priority", "label", "sprint"] as const;
export type MatchField = (typeof MATCH_FIELDS)[number];

/** Rows whose `field` is any of `values` (`not`: none of them). Values are already validated and normalised. */
export interface MatchFilter {
  /** `project` takes refs (project-filter.ts). It is not in `MATCH_FIELDS`: the routes split `is.project` and
   *  `not.project` themselves (gateway/project-ref-request.ts), ahead of the reader of the other filters. */
  field: MatchField | "project";
  values: string[];
  not: boolean;
}

/** The `none` choice of each field, as the wire spells it. */
export const MATCH_NONE: Record<MatchField, string> = {
  assignee: "@unassigned",
  humanAssignee: "@unassigned",
  department: "@none",
  source: "",
  priority: "",
  label: "@none",
  sprint: "none",
};

/** Where a date falls. A whole day is its UTC date, compared as a `YYYY-MM-DD` day; a time is compared as an instant. */
export interface DateWindow {
  /** Whole days, inclusive. */
  minDay?: string;
  maxDay?: string;
  /** Times: `minInstant` inclusive, `maxInstant` exclusive. */
  minInstant?: string;
  maxInstant?: string;
}

/** `none`: the Todo has no such date. `within`: it has one in the window. `ready` (start only): leaves out only the
 *  backlog Todos whose start lies in `ahead`, the ones a start date holds. */
export type DateFilter =
  | { kind: "none" }
  | { kind: "within"; window: DateWindow }
  | { kind: "ready"; ahead: DateWindow };

export type DateFilterField = "start" | "due";

const START_AT_SQL = "(SELECT sd.start_at FROM work_item_start_dates sd WHERE sd.work_item_id = work_items.id)";
const DATE_SQL: Record<DateFilterField, string> = { start: START_AT_SQL, due: "work_items.due_at" };

type Condition = { sql: string; values: unknown[] };

function listTerms(column: string, values: readonly (string | number)[], none: string | undefined): Condition {
  const named = values.filter((value) => value !== none);
  const terms: string[] = [];
  const out: unknown[] = [];
  if (none !== undefined && values.includes(none)) terms.push(`${column} IS NULL`);
  if (named.length > 0) {
    terms.push(`COALESCE(${column} IN (${named.map(() => "?").join(", ")}), 0)`);
    out.push(...named);
  }
  return { sql: terms.length > 0 ? `(${terms.join(" OR ")})` : "0", values: out };
}

function labelCondition(values: string[]): Condition {
  const terms: string[] = [];
  const out: unknown[] = [];
  const named = values.filter((value) => value !== MATCH_NONE.label);
  if (named.length !== values.length) terms.push("NOT EXISTS (SELECT 1 FROM work_item_labels any_label WHERE any_label.work_item_id = work_items.id)");
  if (named.length > 0) {
    const marks = named.map(() => "?").join(", ");
    terms.push(`EXISTS (SELECT 1 FROM work_item_labels wil JOIN labels l ON l.id = wil.label_id WHERE wil.work_item_id = work_items.id AND (l.id IN (${marks}) OR l.name IN (${marks})))`);
    out.push(...named, ...named);
  }
  return { sql: `(${terms.join(" OR ")})`, values: out };
}

function isCondition({ field, values }: MatchFilter): Condition {
  switch (field) {
    case "assignee":
      return listTerms("work_items.assignee", values, MATCH_NONE.assignee);
    case "humanAssignee":
      return listTerms(HUMAN_ASSIGNEE_EXPR_SQL, values, MATCH_NONE.humanAssignee);
    case "department":
      return listTerms("work_items.department", values, MATCH_NONE.department);
    case "source":
      return listTerms("work_items.source", values, undefined);
    case "priority":
      return listTerms("work_items.priority", values.map(Number) as never, undefined);
    case "sprint":
      return sprintFilterCondition(values);
    case "project":
      return projectFilterCondition(values);
    case "label":
      return labelCondition(values);
  }
}

/** The WHERE conditions of a `match` list: one per entry, ANDed. */
export function matchConditions(match: readonly MatchFilter[]): Condition[] {
  return match.map((entry) => {
    const is = isCondition(entry);
    return entry.not ? { sql: `NOT ${is.sql}`, values: is.values } : is;
  });
}

function windowCondition(field: DateFilterField, window: DateWindow): Condition {
  const instant = `strftime('%Y-%m-%dT%H:%M:%fZ', ${DATE_SQL[field]})`;
  const wholeDay = `EXISTS (SELECT 1 FROM todo_time_precision tp WHERE tp.todo_id = work_items.id AND tp.field = '${field}')`;
  const day: string[] = [];
  const time: string[] = [];
  const values: unknown[] = [];
  const timeValues: unknown[] = [];
  if (window.minDay !== undefined) { day.push(`substr(${instant}, 1, 10) >= ?`); values.push(window.minDay); }
  if (window.maxDay !== undefined) { day.push(`substr(${instant}, 1, 10) <= ?`); values.push(window.maxDay); }
  if (window.minInstant !== undefined) { time.push(`${instant} >= ?`); timeValues.push(window.minInstant); }
  if (window.maxInstant !== undefined) { time.push(`${instant} < ?`); timeValues.push(window.maxInstant); }
  const sql = `(${instant} IS NOT NULL AND CASE WHEN ${wholeDay} THEN ${day.join(" AND ") || "1"} ELSE ${time.join(" AND ") || "1"} END)`;
  return { sql, values: [...values, ...timeValues] };
}

/** The WHERE condition of a `start` or `due` filter. */
export function dateCondition(field: DateFilterField, filter: DateFilter): Condition {
  if (filter.kind === "none") return { sql: `${DATE_SQL[field]} IS NULL`, values: [] };
  if (filter.kind === "within") return windowCondition(field, filter.window);
  const ahead = windowCondition(field, filter.ahead);
  return { sql: `NOT (work_items.status = 'backlog' AND ${ahead.sql})`, values: ahead.values };
}
