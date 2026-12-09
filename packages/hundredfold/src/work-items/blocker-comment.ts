import { initDb } from '../shared/db.js';
import type { WorkItemComment } from './comments.js';
import { withCommentMeta } from './comment-meta.js';

/**
 * The blocker a move to `blocked` stands on is an ordinary Todo comment, posted
 * before the move. These are the refusals the status route and the MCP tool
 * share, so an agent reads the same instruction wherever it is stopped.
 */
export const BLOCKED_NOTE_RETIRED =
  'a move to blocked takes no note: post the blocker first with comment_work_item { id, body } (what is needed, from whom, your recommendation; @mention the operator when the decision is theirs), then move the Todo to blocked';

export const BLOCKED_NEEDS_COMMENT =
  'post the blocker before moving to blocked: comment_work_item { id, body } saying what is needed, from whom and your recommendation (@mention the operator when the decision is theirs), then retry this move';

/** Who is making the move, as a comment's author identity: the session behind it, the employee it works as, or the operator. */
export interface BlockerMover {
  sessionId?: string;
  employee?: string;
  operator?: boolean;
}

function rowToComment(row: Record<string, unknown>): WorkItemComment {
  return {
    id: row.id as string,
    workItemId: row.work_item_id as string,
    parentCommentId: (row.parent_comment_id as string) ?? null,
    authorKind: row.author_kind as WorkItemComment['authorKind'],
    author: row.author as string,
    body: row.body as string,
    createdAt: row.created_at as string,
    editedAt: (row.edited_at as string) ?? null,
    deletedAt: (row.deleted_at as string) ?? null,
  };
}

/** When the Todo last changed status, or when it was created if it never has. */
function windowStart(workItemId: string): string {
  const db = initDb();
  const move = db
    .prepare("SELECT created_at FROM work_item_events WHERE work_item_id = ? AND kind = 'status_change' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .pluck()
    .get(workItemId) as string | undefined;
  if (move) return move;
  return (db.prepare('SELECT created_at FROM work_items WHERE id = ?').pluck().get(workItemId) as string | undefined) ?? '';
}

function isMover(comment: WorkItemComment, mover: BlockerMover): boolean {
  if (mover.operator) return comment.authorKind === 'operator';
  if (mover.sessionId && comment.sessionId === mover.sessionId) return true;
  return Boolean(mover.employee) && comment.authorKind === 'employee' && comment.author === mover.employee;
}

/**
 * The newest live comment the mover wrote on the Todo since its last status
 * change: the blocker a move to `blocked` rests on. Identity is the
 * (kind, author) pair or the verified session, never a bare author string, so
 * an employee whose slug is "operator" is not the operator.
 */
export function blockerCommentFor(workItemId: string, mover: BlockerMover): WorkItemComment | undefined {
  const db = initDb();
  const rows = db
    .prepare('SELECT * FROM work_item_comments WHERE work_item_id = ? AND deleted_at IS NULL AND created_at >= ? ORDER BY created_at DESC, rowid DESC')
    .all(workItemId, windowStart(workItemId)) as Record<string, unknown>[];
  const comments = withCommentMeta(db, rows.map(rowToComment));
  return comments.find((comment) => isMover(comment, mover));
}
