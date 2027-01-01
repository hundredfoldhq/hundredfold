import { decisionOfComment, decisionsTableExists } from '../decisions/store.js';
import { recordText, type TextWriters } from '../notes/human/authors.js';
import { initDb } from '../shared/db.js';
import { listCommentAttachments, type WorkItemAttachmentHandle } from './comment-attachments.js';
import { parseTodoId } from './id.js';
import type { WriteOrigin } from './origin.js';
import { recordCommentEditor, withCommentMeta } from './comment-meta.js';
import { appendWorkItemEvent } from './store.js';

/**
 * Work-item comments — the mutable human/agent discussion layer of the Todos
 * ledger (Todos v2 slice 2). `work_item_events` stays pure machine audit; every
 * comment mutation here records its audit event in the same transaction.
 *
 * Semantics (design decisions, locked):
 * - Threading is single-level: a comment is top-level or replies to a TOP-LEVEL
 *   comment. Replying to a reply re-parents to the thread root (Slack model).
 * - Delete = tombstone: body is cleared and `deleted_at` stamped; the row and
 *   the thread shape survive. Tombstones cannot be edited; replying to one is
 *   fine.
 * - Authority: anyone identified may comment; edit/tombstone is author-only,
 *   plus the operator surface for any comment.
 * - `comment_added` bumps the Todo version (activity resorts lists);
 *   `comment_edited`/`comment_deleted` are audit-only.
 */

export interface WorkItemComment {
  id: string; // wic_<12hex>
  workItemId: string;
  parentCommentId: string | null;
  authorKind: 'operator' | 'employee' | 'system';
  author: string;
  /** '' when tombstoned. */
  body: string;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  /** The session that wrote it, when a session did (`comment-meta.ts`). */
  sessionId?: string;
  /** The comment it replied to before flattening, when it was a reply. */
  repliedToId?: string;
  /** Who edited it, when that was not the hand that wrote it (`comment-meta.ts`): the identity as stored, `operator` or `user:<id>`. */
  editedBy?: string;
}

export interface AddCommentInput {
  workItemId: string;
  body: string;
  author: string;
  authorKind: WorkItemComment['authorKind'];
  parentCommentId?: string | null;
  /** The writer's session, from its verified caller identity. */
  sessionId?: string;
  /** The session named beside the gateway's token, unproven: it authors nothing, and its private marks go with what the comment wakes (FR-078). */
  marksOf?: string;
  /** The signed-in account whose request wrote the comment, from the request's verified identity. Kept apart from
   *  the comment itself (`comment-meta.ts`); a session it wakes is attributed to it. */
  userId?: string;
  /** The surface the write was issued from, when the request declared one. */
  origin?: WriteOrigin;
  /** Whose doing it tells of, when a service writes it: the person whose Google account a change came from. */
  onBehalfOf?: string;
  /** Stable machine-operation identity. When present, an exact retry returns
   *  the first committed comment and changed input fails closed. */
  idempotencyKey?: string;
  /** Who wrote the words, for the record private notes are guarded by (notes/human/authors.ts); left out, nobody can be named. */
  writers?: TextWriters;
}

/** Who is attempting an edit/tombstone: the derived author identity (string AND
 *  kind — the kind discriminates the operator/system sentinel namespace from
 *  employee slugs, so a slug literally named "operator" never matches the
 *  operator's comments), plus whether the call comes from the authenticated
 *  operator surface. */
export interface CommentEditor {
  author: string;
  authorKind: WorkItemComment['authorKind'];
  operator: boolean;
  /** The editing session, when a session makes the edit: a session editing what it wrote is not "edited by" anybody else. */
  sessionId?: string;
}

/**
 * Who an edit is recorded against: the editor, when a hand (no session) edits what a session wrote, or the operator edits what
 * somebody else wrote. A comment edited by the one who wrote it carries none, and an edit by its writing side clears an older one.
 */
function editorRecordedFor(comment: WorkItemComment, editor: CommentEditor): string | null {
  if (editor.sessionId) return null;
  const operatorOverOther = editor.operator && !(comment.author === 'operator' && comment.authorKind === 'operator');
  if (!operatorOverOther && !comment.sessionId) return null;
  return editor.operator ? 'operator' : editor.author;
}

export type TodoCommentListener = (comment: WorkItemComment) => void | Promise<void>;

let todoCommentListener: TodoCommentListener | null = null;

export function setTodoCommentListener(listener: TodoCommentListener | null): void {
  todoCommentListener = listener;
}

export function notifyTodoComment(comment: WorkItemComment): void {
  if (!todoCommentListener) return;
  try {
    const maybe = todoCommentListener(comment);
    if (maybe && typeof (maybe as Promise<void>).catch === 'function') {
      void (maybe as Promise<void>).catch(() => undefined);
    }
  } catch {
    // Best-effort bridge, same contract as the status-change listener: a
    // workflow that fails to wake must never throw out of a committed write.
  }
}

export type WorkItemCommentErrorCode = 'comment-not-found' | 'comment-forbidden' | 'comment-deleted' | 'decision-open' | 'decision-comment';

export class WorkItemCommentError extends Error {
  readonly code: WorkItemCommentErrorCode;

  constructor(code: WorkItemCommentErrorCode, message: string) {
    super(message);
    this.name = 'WorkItemCommentError';
    this.code = code;
  }
}

/** Comments returned per page: default when the caller passes no limit, and the
 *  hard per-page ceiling. */
export const COMMENT_PAGE_DEFAULT_LIMIT = 50;
export const COMMENT_PAGE_MAX_LIMIT = 500;
/** Comments included in the Todo detail payload's tail. */
export const COMMENT_TAIL_DEFAULT = 10;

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

function getCommentRow(db: ReturnType<typeof initDb>, id: string): WorkItemComment | undefined {
  const row = db.prepare('SELECT * FROM work_item_comments WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? withCommentMeta(db, [rowToComment(row)])[0] : undefined;
}

export function getComment(id: string): WorkItemComment | undefined {
  return getCommentRow(initDb(), id);
}

export { addComment } from './comment-add.js';

/** The earliest live operator comment on `todoId` written inside the window
 *  `(after, until)` — how a parked `todo-comment` Wait node learns the operator
 *  replied while it was still listening.
 *
 *  Identity is the (kind, author) PAIR, never the string alone: an employee
 *  whose slug is literally "operator" writes `author = 'operator'` too, and the
 *  `comment_added` audit row keeps only that string. Reading the comments table
 *  is what keeps such a slug from resuming a run the operator never answered.
 *
 *  Both bounds are strict. A comment written in the same millisecond as the park
 *  is not an answer to a question it could not have seen, and the deadline
 *  instant belongs to the timeout — that is where the node stops waiting, so a
 *  reply from there on cannot be one the run was still open to. Without the
 *  upper bound a restart hours late would answer an expired park. */
/** The operator's reply as a parked Wait consumes it: the words, plus handles
 *  for whatever was attached to that comment. A screenshot is half the answer. */
export interface OperatorReply extends Pick<WorkItemComment, 'id' | 'body' | 'createdAt'> {
  attachments: WorkItemAttachmentHandle[];
}

export function firstOperatorCommentAfter(
  workItemId: string,
  after: string,
  until: string,
): OperatorReply | undefined {
  const db = initDb();
  const row = db.prepare(
    `SELECT id, body, created_at FROM work_item_comments
     WHERE work_item_id = ? AND author_kind = 'operator' AND author = 'operator'
       AND deleted_at IS NULL AND created_at > ? AND created_at < ?
     ORDER BY created_at, rowid LIMIT 1`,
  ).get(parseTodoId(workItemId), after, until) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  const id = row.id as string;
  return { id, body: row.body as string, createdAt: row.created_at as string,
    attachments: listCommentAttachments(id) };
}

/**
 * A decision comment is the Todo's blocker while its decision is open, and its body is generated from the decision.
 * So it cannot be edited at any state, and cannot be deleted until the decision is answered or withdrawn: deleting it
 * would leave the Todo blocked on a blocker nobody can see and the decision without a card.
 */
function assertNotHeldByDecision(db: ReturnType<typeof initDb>, id: string, action: 'edit' | 'delete'): void {
  if (!decisionsTableExists(db)) return;
  const decision = decisionOfComment(db, id);
  if (!decision) return;
  if (action === 'edit') throw new WorkItemCommentError('decision-comment', 'This comment is generated from a decision and cannot be edited');
  if (decision.state === 'open') throw new WorkItemCommentError('decision-open', 'Withdraw or answer the decision first');
}

function requireEditable(db: ReturnType<typeof initDb>, id: string, editor: CommentEditor, action: string): WorkItemComment {
  const comment = getCommentRow(db, id);
  if (!comment) throw new WorkItemCommentError('comment-not-found', `comment ${id} not found`);
  // Author identity is (author, authorKind) as a PAIR — the string alone would
  // let an employee slug that collides with a sentinel ("operator"/"system")
  // claim another principal's comments.
  if (!editor.operator && (editor.author !== comment.author || editor.authorKind !== comment.authorKind)) {
    throw new WorkItemCommentError('comment-forbidden', `only the comment author (or the operator) may ${action} it`);
  }
  return comment;
}

/** Edit a comment's body. Author-or-operator; tombstones cannot be edited. */
export function editComment(id: string, body: string, editor: CommentEditor, writers?: TextWriters): WorkItemComment {
  const db = initDb();
  if (!body || !body.trim()) throw new Error('comment body must not be empty');
  const txn = db.transaction((): WorkItemComment => {
    const comment = requireEditable(db, id, editor, 'edit');
    if (comment.deletedAt) {
      throw new WorkItemCommentError('comment-deleted', `comment ${id} was deleted and cannot be edited`);
    }
    assertNotHeldByDecision(db, id, 'edit');
    const now = new Date().toISOString();
    db.prepare('UPDATE work_item_comments SET body = ?, edited_at = ? WHERE id = ?').run(body, now, id);
    recordText(db, { kind: 'comment', ref: id }, [comment.body], [body], writers);
    const editedBy = editorRecordedFor(comment, editor);
    recordCommentEditor(db, id, editedBy);
    appendWorkItemEvent({
      workItemId: comment.workItemId,
      kind: 'comment_edited',
      actor: editor.operator ? 'operator' : editor.author,
      detail: { commentId: id },
      versionEffect: 'audit', // wordsmithing never churns the Todo version
    });
    const { editedBy: _earlier, ...rest } = comment;
    return { ...rest, body, editedAt: now, ...(editedBy ? { editedBy } : {}) };
  });
  return txn();
}

/** Tombstone a comment: body cleared, `deleted_at` stamped, row and thread shape
 *  retained. Author-or-operator. Idempotent — deleting a tombstone is a no-op.
 *
 *  `origin` is the surface the deletion was issued from, same audit colour as
 *  `addComment`'s: taking a comment back is itself a declared-surface write, and an
 *  audit that labels the add but not its reversal tells half the story. */
export function tombstoneComment(id: string, editor: CommentEditor, origin?: WriteOrigin): WorkItemComment {
  const db = initDb();
  const txn = db.transaction((): WorkItemComment => {
    const comment = requireEditable(db, id, editor, 'delete');
    if (comment.deletedAt) return comment;
    assertNotHeldByDecision(db, id, 'delete');
    const now = new Date().toISOString();
    // Words written somewhere that kept no record still count for a chat that could have read them.
    recordText(db, { kind: 'comment', ref: id }, [comment.body], [comment.body]);
    db.prepare("UPDATE work_item_comments SET body = '', deleted_at = ? WHERE id = ?").run(now, id);
    appendWorkItemEvent({
      workItemId: comment.workItemId,
      kind: 'comment_deleted',
      actor: editor.operator ? 'operator' : editor.author,
      detail: { commentId: id, ...(origin ? { origin } : {}) },
      versionEffect: 'audit',
    });
    return { ...comment, body: '', deletedAt: now };
  });
  return txn();
}

export interface CommentPage {
  comments: WorkItemComment[];
  /** Exact per-item comment count, before LIMIT/OFFSET. */
  total: number;
}

/** List a Todo's comments chronologically (oldest first) with LIMIT/OFFSET
 *  paging. An unknown Todo simply reads as empty — existence 404s belong to the
 *  route layer. */
export function listComments(workItemId: string, opts?: { limit?: number; offset?: number }): CommentPage {
  const db = initDb();
  const id = parseTodoId(workItemId);
  const limit = Math.min(
    COMMENT_PAGE_MAX_LIMIT,
    typeof opts?.limit === 'number' && Number.isFinite(opts.limit) ? Math.max(0, Math.floor(opts.limit)) : COMMENT_PAGE_DEFAULT_LIMIT,
  );
  const offset = typeof opts?.offset === 'number' && Number.isFinite(opts.offset) ? Math.max(0, Math.floor(opts.offset)) : 0;
  const rows = db
    .prepare('SELECT * FROM work_item_comments WHERE work_item_id = ? ORDER BY created_at, rowid LIMIT ? OFFSET ?')
    .all(id, limit, offset) as Record<string, unknown>[];
  const total = Number(db.prepare('SELECT COUNT(*) FROM work_item_comments WHERE work_item_id = ?').pluck().get(id));
  return { comments: withCommentMeta(db, rows.map(rowToComment)), total };
}

/** The last `n` comments (default 10) in chronological order, with the exact
 *  total — the capped tail the Todo detail payload embeds. */
export function commentsTail(workItemId: string, n = COMMENT_TAIL_DEFAULT): CommentPage {
  const db = initDb();
  const id = parseTodoId(workItemId);
  const limit = Math.min(COMMENT_PAGE_MAX_LIMIT, Math.max(0, Math.floor(n)));
  const rows = db
    .prepare('SELECT * FROM work_item_comments WHERE work_item_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(id, limit) as Record<string, unknown>[];
  const total = Number(db.prepare('SELECT COUNT(*) FROM work_item_comments WHERE work_item_id = ?').pluck().get(id));
  return { comments: withCommentMeta(db, rows.map(rowToComment).reverse()), total };
}
