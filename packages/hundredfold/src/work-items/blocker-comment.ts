import { standsSql } from './event-log.js';
import { initDb } from '../shared/db.js';
import type { WorkItemComment } from './comments.js';
import { reviewHandoffCommentId } from './review-handoff.js';
import { withCommentMeta } from './comment-meta.js';

/**
 * The blocker a move to `blocked` stands on is an ordinary Todo comment, posted
 * before the move. These are the refusals the status route and the MCP tool
 * share, so an agent reads the same instruction wherever it is stopped.
 */
export const BLOCKED_NOTE_RETIRED =
  'a move to blocked takes no note: post the blocker first with comment_work_item { id, body } (what is needed, from whom, your recommendation; tag the person it waits on: the person responsible get_work_item shows, else @operator), then move the Todo to blocked';

export const BLOCKED_NEEDS_COMMENT =
  'post the blocker before moving to blocked: comment_work_item { id, body } saying what is needed, from whom and your recommendation (tag the person it waits on: the person responsible get_work_item shows, else @operator), then retry this move. If you are executing the Todo and it is a choice between 2 to 4 options for the operator, call ask_decision { question, options, recommended, todo } instead, which posts the comment and blocks the Todo itself';

/**
 * The refusal for a blocker comment that does not tag the person the Todo waits on.
 * It names the exact tag, so the agent can repost the blocker with it and retry.
 */
export function blockedNeedsTag(addressee: { tag: string; label: string }): string {
  return `the blocker comment must tag who the Todo waits on: ${addressee.tag} (${addressee.label}). `
    + `Post the blocker again with ${addressee.tag} in it (outside a code span), then retry this move`;
}

/**
 * How recent the comment a move to `blocked` rests on must be. A comment older
 * than this (a plan posted when work started, an approval from yesterday) is
 * not the reason for a stop made now, so it is neither required nor linked.
 * The same bound limits how long after an operator's move from the web the
 * first comment they write is read as its reason (see `blockerFollows`).
 */
export const BLOCKER_COMMENT_WINDOW_MS = 15 * 60_000;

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

/** The Todo's status moves, newest last: when it last changed status (or was created) and the comments the moves
 *  themselves posted, which are summaries handed over with a move and not a reason to stop. */
function movesOf(workItemId: string): { since: string; ownComments: Set<string> } {
  const db = initDb();
  const moves = db
    .prepare(`SELECT id, created_at, ${standsSql()} AS stands FROM work_item_events WHERE work_item_id = ? AND kind IN ('status_change', 'escalated') ORDER BY created_at, rowid`)
    .all(workItemId) as Array<{ id: string; created_at: string; stands: number }>;
  const ownComments = new Set(moves.map((move) => reviewHandoffCommentId(move.id)));
  const last = moves.filter((move) => move.stands === 1).at(-1)?.created_at;
  if (last) return { since: last, ownComments };
  return { since: (db.prepare('SELECT created_at FROM work_items WHERE id = ?').pluck().get(workItemId) as string | undefined) ?? '', ownComments };
}

function isMover(comment: WorkItemComment, mover: BlockerMover): boolean {
  // A remote connector with the operator's standing moves on the operator lane
  // but writes its comments as its own session, so it is matched by session too.
  if (mover.sessionId && comment.sessionId === mover.sessionId) return true;
  if (mover.operator) return comment.authorKind === 'operator';
  return Boolean(mover.employee) && comment.authorKind === 'employee' && comment.author === mover.employee;
}

function later(a: string, b: string): string {
  return a > b ? a : b;
}

/**
 * The newest live comment the mover wrote on the Todo since its last status
 * change, and within {@link BLOCKER_COMMENT_WINDOW_MS} of now: the blocker a
 * move to `blocked` rests on. Identity is the
 * (kind, author) pair or the verified session, never a bare author string, so
 * an employee whose slug is "operator" is not the operator. The summary a move
 * to review posted as a comment is not a blocker, even though it lands just after
 * that move.
 */
export function blockerCommentFor(workItemId: string, mover: BlockerMover, now: number = Date.now()): WorkItemComment | undefined {
  const db = initDb();
  const moves = movesOf(workItemId);
  const since = later(moves.since, new Date(now - BLOCKER_COMMENT_WINDOW_MS).toISOString());
  const { ownComments } = moves;
  const rows = db
    .prepare('SELECT * FROM work_item_comments WHERE work_item_id = ? AND deleted_at IS NULL AND created_at >= ? ORDER BY created_at DESC, rowid DESC')
    .all(workItemId, since) as Record<string, unknown>[];
  const comments = withCommentMeta(db, rows.map(rowToComment));
  return comments.find((comment) => !ownComments.has(comment.id) && isMover(comment, mover));
}

/**
 * The operator's first live comment on the Todo after `after`, within
 * {@link BLOCKER_COMMENT_WINDOW_MS} of it. The web blocks first and then puts
 * the operator in the comment box, so for a move recorded with
 * `blockerFollows` the comment written straight after it is the reason.
 */
export function operatorCommentAfter(workItemId: string, after: string): WorkItemComment | undefined {
  const start = Date.parse(after);
  if (!Number.isFinite(start)) return undefined;
  const until = new Date(start + BLOCKER_COMMENT_WINDOW_MS).toISOString();
  const row = initDb()
    .prepare("SELECT * FROM work_item_comments WHERE work_item_id = ? AND author_kind = 'operator' AND deleted_at IS NULL AND created_at > ? AND created_at <= ? AND parent_comment_id IS NULL AND trim(body) <> '' ORDER BY created_at, rowid LIMIT 1")
    .get(workItemId, after, until) as Record<string, unknown> | undefined;
  return row ? rowToComment(row) : undefined;
}
