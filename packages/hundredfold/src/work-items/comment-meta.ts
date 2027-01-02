import type { Database as DatabaseType } from 'better-sqlite3';

/**
 * What a comment row cannot say about itself: the session that wrote it, and
 * the comment a reply actually answered.
 *
 * Replies are flattened to the thread root on write (`comment-add.ts`), so a
 * reply to a reply is stored against the root and the comment it answered is
 * lost; it is recorded here before that happens. The session comes from the
 * caller's verified identity, never from the agent.
 *
 * It also records the account that wrote the comment (`userId`): the signed-in owner whose request wrote it. A session
 * the comment wakes is attributed to that account, or to the writing session's own when a session wrote it. The
 * account is read only through {@link commentAccountId}; it is not part of a comment's outward shape, so a reader of
 * the thread never learns which account an id belongs to.
 *
 * A table of its own, created lazily, never a column on `work_item_comments`
 * and never in `REQUIRED_TABLE_SQL`: the boot verifier compares the Todo DB's
 * shape byte for byte, so an additive table it does not know about is the only
 * extension an existing database survives. A comment written before this table
 * existed simply has no row.
 */

export interface CommentMeta {
  /** The session that wrote the comment, when a session did. */
  sessionId?: string;
  /** The comment this one replied to, before flattening to the thread root. */
  repliedToId?: string;
  /** The account the comment was written under; absent for the bearer token, a session or a system write. */
  userId?: string;
  /** Who edited the comment, when that was not the hand that wrote it: the member or the operator who edited what an employee wrote. */
  editedBy?: string;
}

/** What is recorded of a new comment: its meta, and the sessions whose words it holds though none of them wrote it as itself
 *  (the one the gateway's token came with, or those whose move notes a gateway comment repeats), and whose private marks go
 *  with wherever the comment is handed on. The last is read through {@link markedWritersOf} alone. */
export type NewCommentMeta = CommentMeta & {
  marksOf?: string | readonly string[];
  /** An app's page wrote it with the operator's sign-in, so they typed none of it. Read through {@link commentFromAppPage} alone. */
  fromAppPage?: boolean;
};

const ready = new WeakSet<DatabaseType>();

function ensureCommentMetaTable(db: DatabaseType): void {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS work_item_comment_meta (
    comment_id    TEXT PRIMARY KEY REFERENCES work_item_comments(id) ON DELETE CASCADE,
    session_id    TEXT,
    replied_to_id TEXT,
    user_id       TEXT
  )`);
  // A table made before a column was recorded gains it in place; its rows read as having none.
  const columns = db.prepare('PRAGMA table_info(work_item_comment_meta)').all() as Array<{ name: string }>;
  for (const name of ['user_id', 'edited_by', 'marks_of', 'from_app_page'] as const) {
    if (!columns.some((column) => column.name === name)) addTextColumn(db, name);
  }
  // Remembered only outside a transaction: inside one the ALTER can still be rolled back, and the handle would then be trusted without the column.
  if (!db.inTransaction) ready.add(db);
}

function addTextColumn(db: DatabaseType, name: 'user_id' | 'edited_by' | 'marks_of' | 'from_app_page'): void {
  try {
    db.exec(`ALTER TABLE work_item_comment_meta ADD COLUMN ${name} TEXT`);
  } catch (err) {
    // Another process opened the same old table first and added it.
    if (!/duplicate column name/i.test(err instanceof Error ? err.message : String(err))) throw err;
  }
}

/** Records who edited a comment, or clears it (null) when its own writer edited it again. Creates the row when the comment has none. */
export function recordCommentEditor(db: DatabaseType, commentId: string, editedBy: string | null): void {
  ensureCommentMetaTable(db);
  if (editedBy === null) {
    db.prepare('UPDATE work_item_comment_meta SET edited_by = NULL WHERE comment_id = ?').run(commentId);
    return;
  }
  db.prepare(
    'INSERT INTO work_item_comment_meta (comment_id, edited_by) VALUES (?, ?) ON CONFLICT(comment_id) DO UPDATE SET edited_by = excluded.edited_by',
  ).run(commentId, editedBy);
}

/** Record a new comment's meta. Writes nothing when there is nothing to say. */
export function recordCommentMeta(db: DatabaseType, commentId: string, meta: NewCommentMeta): void {
  // Session ids hold no spaces, so several are kept in the one column.
  const marksOf = [meta.marksOf ?? []].flat().join(' ') || null;
  if (![meta.sessionId, meta.repliedToId, meta.userId, marksOf, meta.fromAppPage].some(Boolean)) return;
  ensureCommentMetaTable(db);
  db.prepare('INSERT OR IGNORE INTO work_item_comment_meta (comment_id, session_id, replied_to_id, user_id, marks_of, from_app_page) VALUES (?, ?, ?, ?, ?, ?)')
    .run(commentId, meta.sessionId ?? null, meta.repliedToId ?? null, meta.userId ?? null, marksOf, meta.fromAppPage ? '1' : null);
}

/** The sessions whose private marks go with what a comment wakes or is quoted to (FR-078): the one that wrote it, and
 *  those recorded for it. */
export function markedWritersOf(db: DatabaseType, comment: { id: string; sessionId?: string }): string[] {
  ensureCommentMetaTable(db);
  const named = db.prepare('SELECT marks_of FROM work_item_comment_meta WHERE comment_id = ?').pluck().get(comment.id) as string | null | undefined;
  return [...new Set([...(comment.sessionId ? [comment.sessionId] : []), ...(named ? named.split(' ') : [])])];
}

/** Whether an app's page wrote the comment with the operator's sign-in. */
export function commentFromAppPage(db: DatabaseType, commentId: string): boolean {
  ensureCommentMetaTable(db);
  return db.prepare('SELECT from_app_page FROM work_item_comment_meta WHERE comment_id = ?').pluck().get(commentId) === '1';
}

/** The account a comment was written under, or undefined when none was recorded (the bearer token, a session, a comment from before accounts were recorded). */
export function commentAccountId(db: DatabaseType, commentId: string): string | undefined {
  ensureCommentMetaTable(db);
  const row = db.prepare('SELECT user_id FROM work_item_comment_meta WHERE comment_id = ?').get(commentId) as { user_id: string | null } | undefined;
  return row?.user_id ?? undefined;
}

/** The same comments with their meta merged in. A comment with no meta row is
 *  returned as it was, so its shape is unchanged. */
export function withCommentMeta<T extends { id: string }>(db: DatabaseType, comments: T[]): Array<T & CommentMeta> {
  if (comments.length === 0) return comments;
  ensureCommentMetaTable(db);
  const rows = db
    .prepare(`SELECT comment_id, session_id, replied_to_id, edited_by FROM work_item_comment_meta WHERE comment_id IN (${comments.map(() => '?').join(', ')})`)
    .all(...comments.map((comment) => comment.id)) as Array<{ comment_id: string; session_id: string | null; replied_to_id: string | null; edited_by: string | null }>;
  if (rows.length === 0) return comments;
  const byId = new Map(rows.map((row) => [row.comment_id, row]));
  return comments.map((comment) => {
    const row = byId.get(comment.id);
    if (!row) return comment;
    return {
      ...comment,
      ...(row.session_id ? { sessionId: row.session_id } : {}),
      ...(row.replied_to_id ? { repliedToId: row.replied_to_id } : {}),
      ...(row.edited_by ? { editedBy: row.edited_by } : {}),
    };
  });
}
