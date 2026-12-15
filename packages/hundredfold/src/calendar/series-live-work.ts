import type { Database as DatabaseType } from "better-sqlite3";
import { getSession } from "../sessions/registry.js";
import { isExecutionAttempt } from "../work-items/link-role.js";
import { SELF_STARTED_META_KEY, type WorkItemStatus } from "../work-items/store.js";
import { startedForTodo } from "./privacy/started-for.js";

/**
 * Plan call C39: skipping an occurrence cancels its Todo, so neither the calendar nor an agent session skips one that
 * somebody is in the middle of, or that waits on the operator's review. A person may skip any.
 */

export type LiveWork = "in_review" | "executing";

/**
 * Whether a Todo has an open sub-Todo, at any depth. Nobody can close it then, a person included, so whatever work is
 * going on below it is safe from every kind of skip.
 */
export function hasOpenBelow(db: DatabaseType, todoId: string): boolean {
  return db.prepare(
    `WITH RECURSIVE below(id, status) AS (
       SELECT id, status FROM work_items WHERE parent_id = @id
       UNION SELECT w.id, w.status FROM work_items w JOIN below b ON w.parent_id = b.id)
     SELECT 1 FROM below WHERE status NOT IN ('done', 'cancelled') LIMIT 1`,
  ).get({ id: todoId }) !== undefined;
}

/**
 * Whether the gateway gave this session the Todo to work: by dispatching or delegating it. As in call C31, a link the
 * session made for itself by starting the Todo grants nothing.
 */
function worksOn(sessionId: string, todoId: string): boolean {
  if (startedForTodo(sessionId, todoId)) return true;
  const session = getSession(sessionId);
  const selfStarted = (session?.transportMeta as Record<string, unknown> | null | undefined)?.[SELF_STARTED_META_KEY] === todoId;
  return session?.workItemId === todoId && isExecutionAttempt(session) && !selfStarted;
}

/** The live work that skipping this Todo would cancel, or undefined. A session's own executing Todo is not in its way. */
export function liveWorkOn(db: DatabaseType, todoId: string, sessionId?: string): LiveWork | undefined {
  const status = db.prepare("SELECT status FROM work_items WHERE id = ?").pluck().get(todoId) as WorkItemStatus | undefined;
  if (status === "in_review") return "in_review";
  return status === "executing" && !(sessionId && worksOn(sessionId, todoId)) ? "executing" : undefined;
}

export const LIVE_WORK_REFUSALS: Readonly<Record<LiveWork, { code: string; message: string }>> = {
  in_review: { code: "calendar_occurrence_in_review", message: "That occurrence is in review, and closing it is the operator's decision" },
  executing: { code: "calendar_occurrence_executing", message: "That occurrence is being worked on by somebody else, and skipping it would cancel their work" },
};
