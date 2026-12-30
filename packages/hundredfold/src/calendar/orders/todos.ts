import type { Database as DatabaseType } from "better-sqlite3";
import { HUMAN_ASSIGNEE_EXPR_SQL } from "../../work-items/todo-people.js";
import { scheduleOwnerOf } from "../todo-schedule.js";

/**
 * What orders ask of a Todo, read for many at once. Orders are worked out on every placement and every reply, and one
 * whole Todo row for each end costs more than the placement itself.
 */

export interface OrderTodo {
  id: string;
  title: string;
  status: string;
  closedAt: string | null;
  dueAt: string | null;
  dueDateOnly: boolean;
  /** Whose calendar it is on. */
  calendar: string;
  /** Scheduled automatically, at a fixed time or with a block that has not ended: it takes part in the calendar (FR-038). */
  takesPart: boolean;
  /** It takes part, has had a block or has an estimate: it has time, or work to give time to, of its own. */
  hasWork: boolean;
}

const TODOS_SQL = `
  SELECT work_items.id AS id, work_items.title AS title, work_items.status AS status, work_items.closed_at AS closedAt,
    work_items.due_at AS dueAt,
    EXISTS (SELECT 1 FROM todo_time_precision p WHERE p.todo_id = work_items.id AND p.field = 'due') AS dueDateOnly,
    ts.owner AS owner, ${HUMAN_ASSIGNEE_EXPR_SQL} AS humanAssignee,
    (COALESCE(ts.auto_schedule, 0) = 1 OR ts.fixed_start IS NOT NULL) AS scheduled,
    (SELECT MAX(b."end") FROM calendar_work_blocks b WHERE b.todo_id = work_items.id) AS lastEnd,
    ts.estimate_min IS NOT NULL AS estimated
  FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id
  WHERE work_items.id IN (SELECT value FROM json_each(?))`;

interface Row extends Pick<OrderTodo, "id" | "title" | "status" | "closedAt" | "dueAt"> {
  dueDateOnly: number;
  owner: string | null;
  humanAssignee: string | null;
  scheduled: number;
  lastEnd: string | null;
  estimated: number;
}

function todoOf({ owner, humanAssignee, estimated, scheduled, lastEnd, dueDateOnly, ...row }: Row, now: number): OrderTodo {
  const takesPart = scheduled === 1 || (lastEnd !== null && Date.parse(lastEnd) > now);
  return {
    ...row,
    dueDateOnly: dueDateOnly === 1,
    calendar: scheduleOwnerOf({ owner }, { humanAssignee }),
    takesPart,
    hasWork: takesPart || lastEnd !== null || estimated === 1,
  };
}

export interface Todos {
  /** Read all of these in one go, ahead of asking for each. */
  load(ids: readonly string[]): void;
  get(id: string): OrderTodo | undefined;
}

export function todoReader(db: DatabaseType, now: number): Todos {
  const known = new Map<string, OrderTodo | undefined>();
  const statement = db.prepare(TODOS_SQL);
  const load = (ids: readonly string[]): void => {
    const wanted = [...new Set(ids)].filter((id) => !known.has(id));
    if (wanted.length === 0) return;
    for (const id of wanted) known.set(id, undefined);
    for (const row of statement.all(JSON.stringify(wanted)) as Row[]) known.set(row.id, todoOf(row, now));
  };
  return {
    load,
    get(id) {
      load([id]);
      return known.get(id);
    },
  };
}
