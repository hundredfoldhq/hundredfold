/**
 * The record of a session being detached from a Todo.
 *
 * Additive and standalone, never a column on `sessions` or `work_items`: the
 * exact-shape verifier refuses drift in an existing table. A detachment holds
 * the link the session had (the Todo and the role) while the session's own
 * live link is cleared. A row is kept when the session is re-attached
 * (`reattached_at` is set) so the history survives; it is deleted with the
 * session only. Open means `reattached_at IS NULL`. A leaf module, so the Todo
 * schema can apply it without importing the session registry.
 */
export const WORK_ITEM_SESSION_DETACHMENTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS work_item_session_detachments (
  id             TEXT PRIMARY KEY,
  work_item_id   TEXT NOT NULL,
  session_id     TEXT NOT NULL,
  role           TEXT NOT NULL,
  employee       TEXT,
  created_at     TEXT NOT NULL,
  created_by     TEXT NOT NULL,
  stop_requested INTEGER NOT NULL DEFAULT 0,
  stopped        INTEGER NOT NULL DEFAULT 0,
  reattached_at  TEXT,
  reattached_by  TEXT
)`;

export const WORK_ITEM_SESSION_DETACHMENTS_DDL = `
${WORK_ITEM_SESSION_DETACHMENTS_TABLE_DDL};
CREATE UNIQUE INDEX IF NOT EXISTS idx_wi_session_detachments_open
  ON work_item_session_detachments(work_item_id, session_id) WHERE reattached_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_wi_session_detachments_session
  ON work_item_session_detachments(session_id, reattached_at);
`;

/** The `error` text of a run a detach closed (outcome `abandoned`: the outcome CHECK admits no new word). */
export const DETACHED_RUN_ERROR = "detached";

/** The dead-letter reason of a Todo delivery a Todo detachment withdrew or refused. */
export const TODO_DETACHED_DELIVERY_REASON = "todo-detached";

/** The delivery kind of a `~` session tag in a Todo comment: a deliberate message to one named session, which
 *  reaches it whether or not the operator detached it from the Todo, so the detachment gates stand aside for it. */
export const TODO_SESSION_TAG_DELIVERY_KIND = "todo-session-tag";

/** The refusal code for linking, or acting as, a session the operator detached from a Todo. */
export const SESSION_DETACHED_FROM_TODO = "SESSION_DETACHED_FROM_TODO";

/** A link, or a write, a Todo detachment forbids. The code is the HTTP answer's `code`. */
export class SessionDetachedFromTodoError extends Error {
  readonly code = SESSION_DETACHED_FROM_TODO;
  readonly workItemId: string;
  constructor(sessionId: string, workItemId: string, message?: string) {
    super(message ?? `session ${sessionId} is detached from Todo ${workItemId}, so it cannot be linked to it or to a Todo below it; re-attach it first`);
    this.name = "SessionDetachedFromTodoError";
    this.workItemId = workItemId;
  }
}

/** The refusal code for moving a Todo that has a linked session under a Todo that session is detached from. */
export const REPARENT_SESSION_DETACHED = "REPARENT_SESSION_DETACHED";

/** A re-parent that would put a linked session's Todo under one it is detached from. `workItemId` is that Todo. */
export class ReparentSessionDetachedError extends Error {
  readonly code = REPARENT_SESSION_DETACHED;
  constructor(readonly sessionId: string, readonly workItemId: string, movedTodo: string, newParent: string) {
    super(`${movedTodo} cannot become a sub-task of ${newParent}: session ${sessionId}, which works it, is detached from ${workItemId}, at or above that parent; detach it from the Todo it works (${movedTodo} or below) first`);
    this.name = "ReparentSessionDetachedError";
  }
}

/**
 * The Todo and every Todo above it, as a recursive CTE named `todo_ancestry(id)`
 * over a bound Todo id (`?`). Bounded so a corrupt parent cycle cannot spin.
 */
export const TODO_ANCESTRY_CTE_SQL = `WITH RECURSIVE todo_ancestry(id, depth) AS (
  SELECT id, 0 FROM work_items WHERE id = ?
  UNION
  SELECT w.id, a.depth + 1 FROM work_items w JOIN work_items child ON child.parent_id = w.id
    JOIN todo_ancestry a ON a.id = child.id WHERE a.depth < 32
)`;

/** The Todo and every Todo below it, as `todo_subtree(id)`, over a bound Todo id (`?`). */
export const TODO_SUBTREE_CTE_SQL = `WITH RECURSIVE todo_subtree(id, depth) AS (
  SELECT id, 0 FROM work_items WHERE id = ?
  UNION
  SELECT w.id, s.depth + 1 FROM work_items w JOIN todo_subtree s ON w.parent_id = s.id WHERE s.depth < 32
)`;

/**
 * The (Todo, cost) rows of sessions an open detachment still holds to a Todo:
 * the live link is cleared, the detachment is the link of record, and spend
 * follows it. A session carries its spend under the NEWEST open detachment
 * only, and under no detachment once it is linked to a Todo again (that link
 * counts it), so nothing is counted twice.
 */
export const DETACHED_SPEND_ROWS_SQL = `SELECT d.work_item_id AS work_item_id, s.total_cost AS total_cost
  FROM work_item_session_detachments d
  JOIN sessions s ON s.id = d.session_id
 WHERE d.reattached_at IS NULL AND s.work_item_id IS NULL
   AND d.rowid = (SELECT d2.rowid FROM work_item_session_detachments d2
                   WHERE d2.session_id = d.session_id AND d2.reattached_at IS NULL
                   ORDER BY d2.created_at DESC, d2.rowid DESC LIMIT 1)`;
