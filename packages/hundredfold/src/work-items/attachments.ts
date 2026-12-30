import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { initDb } from '../shared/db.js';
import { fsyncBestEffort } from '../shared/durable-write.js';
import { hashAndSize } from './attachment-bytes.js';
import { ATTACHMENT_ITEM_MAX_BYTES, ATTACHMENT_MAX_BYTES, attachmentRelativePath } from './attachment-layout.js';
import { announceAttachment } from './comment-attachments.js';
import { ATTACHMENTS_DIR } from '../shared/paths.js';
import { parseTodoId } from './id.js';
import { appendWorkItemEvent } from './store.js';

/**
 * Work-item attachments — content-addressed files on Todos and comments
 * (Todos v2 slice 5). Bytes live at `<instance>/attachments/<sha[0:2]>/<sha>`;
 * the DB row carries the original filename, mime, and the RELATIVE storage
 * path. The read surface returns the gateway's absolute `storagePath`; agents on
 * another host read the MCP-mapped `localPath` or the download URL instead
 * (mcp/work-item-attachments.ts).
 *
 * Semantics (design decisions, locked):
 * - Content-addressed: identical content dedupes to ONE file. Removing a row
 *   never deletes the file while another row references the same hash
 *   (refcount by query, not by column); the LAST removal unlinks it.
 * - `comment_id` NULL = attached to the Todo; set = attached to that comment,
 *   which must belong to the same item and be live (not tombstoned) at attach
 *   time. Tombstoning a comment later does NOT delete its attachment rows.
 * - Authority: any identified caller attaches to an item or to their OWN
 *   comment (pair-matched on author + authorKind, operator overrides);
 *   removal is uploader-or-operator.
 * - Caps: 25 MB per file, 200 MB per item (sum of its rows' bytes, comment
 *   rows included — dedup does not discount the budget, and neither do
 *   superseded versions: they hold real bytes until someone removes them).
 * - One CURRENT file per name: among a Todo's item-level rows (`comment_id`
 *   NULL) the newest row of a filename — the last one COMMITTED, i.e. highest
 *   rowid, so the order cannot disagree with a timestamp stamped before a slow
 *   hash/store step — is current; the older rows of that name are superseded
 *   by it. Nothing is stored for this — it is derived on read, so
 *   re-attaching a revised file needs no migration, never deletes the earlier
 *   bytes (removal stays uploader-or-operator) and also tidies lists that
 *   already carry same-name duplicates. Superseded rows stay downloadable by id
 *   and are listed on request (`includeSuperseded`). Removing the current row
 *   makes the previous version current again (the web UI lists the earlier
 *   versions, so Remove there is visibly "revert to the previous one"). A
 *   re-attach reports the row it replaced as `supersedes` on its result, so a
 *   caller can tell a revision from a different file that shares a name.
 *   Comment rows are never superseded: each comment is its own record.
 *   Filenames compare exactly.
 * - Replace (`replaces` on an upload) is a targeted revision: the named
 *   CURRENT item-level row gets a new version under its own filename, or under a
 *   new one — then the whole same-name chain is renamed with it, so the earlier
 *   versions stay reachable under the new name. Nothing is deleted, and every
 *   check runs before the content is stored, so a refused replace leaves the
 *   attachment as it was. Authority matches removal (uploader or operator), not
 *   a plain re-attach, because it names a specific file and can rename a chain.
 * - `attachment_added` bumps the Todo version (new material resorts lists);
 *   `attachment_removed` is audit-only.
 */

export { ATTACHMENT_ITEM_MAX_BYTES, ATTACHMENT_MAX_BYTES } from './attachment-layout.js';

export interface WorkItemAttachment {
  id: string; // wia_<12hex>
  workItemId: string;
  commentId: string | null;
  filename: string;
  mime: string;
  bytes: number;
  sha256: string;
  /** Absolute on-disk path ON THE GATEWAY. The DB stores the relative form
   *  (spec §3.2); remote agents use the MCP-mapped `localPath`. */
  storagePath: string;
  uploadedBy: string;
  createdAt: string;
  /** Id of the newer same-name attachment that replaced this one on the Todo;
   *  null for a current row (and always null for a comment row). Set ONLY by
   *  `listAttachments` — a row read by id (`getAttachment`) does not know. */
  supersededBy?: string | null;
  /** Set only on the result of `addAttachment`: the id of the same-name row
   *  this upload just replaced as the current one. */
  supersedes?: string;
  /** On a current row: ids of the earlier same-name versions, oldest first.
   *  Absent when there are none. Set by `listAttachments`. */
  earlierVersions?: string[];
}

/** Who is uploading/removing: the comments identity model — the author string
 *  ('operator' | employee slug | `session:<uuid>`) plus its kind, so a slug
 *  colliding with a sentinel can never claim another principal's comments
 *  (the org boundary also reserves those names — belt and suspenders). */
export interface AttachmentActor {
  author: string;
  authorKind: 'operator' | 'employee' | 'system';
  operator: boolean;
}

export interface AddAttachmentInput {
  workItemId: string;
  /** NULL/absent = attached to the Todo itself; set = attached to that comment. */
  commentId?: string | null;
  /** Required unless `replaces` is set, where it defaults to the target's own
   *  filename (a replace keeps the name; a different one renames the chain). */
  filename?: string;
  /** Id of the CURRENT item-level attachment this upload replaces (uploader or
   *  operator). Cannot be combined with `commentId`. */
  replaces?: string;
  /** Falls back to the replaced file's type on a replace, else application/octet-stream — mime sniffing from the original
   *  filename is the upload boundary's job (route/MCP), not the store's. */
  mime?: string;
  /** Staged temp file the store CONSUMES: renamed into the content-addressed
   *  location, or deleted when the content already exists (dedup). */
  stagedPath: string;
  uploader: AttachmentActor;
}

export type WorkItemAttachmentErrorCode =
  | 'attachment-not-found'
  | 'attachment-forbidden'
  | 'attachment-too-large'
  | 'attachment-item-budget'
  | 'attachment-unchanged'
  | 'attachment-not-replaceable'
  | 'attachment-name-taken'
  | 'replace-target-not-found'
  | 'comment-not-found'
  | 'comment-deleted';

export class WorkItemAttachmentError extends Error {
  readonly code: WorkItemAttachmentErrorCode;

  constructor(code: WorkItemAttachmentErrorCode, message: string) {
    super(message);
    this.name = 'WorkItemAttachmentError';
    this.code = code;
  }
}

/** Absolute content-addressed path for a stored hash. */
export function attachmentPath(sha256: string): string {
  return path.join(ATTACHMENTS_DIR, attachmentRelativePath(sha256));
}

/** Write a buffer to the staging area (same filesystem as the store, so the
 *  content-addressed move is an atomic rename). Upload boundaries stage here
 *  before calling addAttachment. */
export function stageAttachmentBuffer(buffer: Buffer): string {
  const dir = path.join(ATTACHMENTS_DIR, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  const staged = path.join(dir, `stage-${randomUUID()}`);
  fs.writeFileSync(staged, buffer);
  return staged;
}

function rowToAttachment(row: Record<string, unknown>): WorkItemAttachment {
  return {
    id: row.id as string,
    workItemId: row.work_item_id as string,
    commentId: (row.comment_id as string) ?? null,
    filename: row.filename as string,
    mime: row.mime as string,
    bytes: row.bytes as number,
    sha256: row.sha256 as string,
    storagePath: path.join(ATTACHMENTS_DIR, row.storage_path as string),
    uploadedBy: row.uploaded_by as string,
    createdAt: row.created_at as string,
  };
}

export function getAttachment(id: string): WorkItemAttachment | undefined {
  const row = initDb().prepare('SELECT * FROM work_item_attachments WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToAttachment(row) : undefined;
}

/** A Todo's attachment rows — item-level and per-comment — oldest first. By
 *  default only CURRENT rows: an item-level row replaced by a newer attachment of
 *  the same filename is left out (see the module header). `includeSuperseded`
 *  lists every row, each marked with `supersededBy`. A current row that
 *  replaced earlier ones names them in `earlierVersions`. */
export function listAttachments(workItemId: string, options: { includeSuperseded?: boolean } = {}): WorkItemAttachment[] {
  const id = parseTodoId(workItemId);
  const raw = initDb()
    .prepare('SELECT *, rowid AS commit_order FROM work_item_attachments WHERE work_item_id = ? ORDER BY created_at, rowid')
    .all(id) as Record<string, unknown>[];
  const rows = raw.map((row) => ({ ...rowToAttachment(row), supersededBy: null as string | null }));
  // Current = last committed (highest rowid) per filename among item-level rows.
  const commitOrder = new Map<string, number>(rows.map((row, index) => [row.id, raw[index].commit_order as number]));
  const byCommit = rows.filter((row) => row.commentId === null).sort((a, b) => commitOrder.get(a.id)! - commitOrder.get(b.id)!);
  const current = new Map<string, WorkItemAttachment>(); // filename → newest item-level row
  const earlier = new Map<string, WorkItemAttachment[]>();
  for (const row of byCommit) {
    const previous = current.get(row.filename);
    if (previous) (earlier.get(row.filename) ?? earlier.set(row.filename, []).get(row.filename)!).push(previous);
    current.set(row.filename, row);
  }
  for (const [filename, versions] of earlier) {
    const newest = current.get(filename)!;
    for (const version of versions) version.supersededBy = newest.id;
    newest.earlierVersions = versions.map((version) => version.id);
  }
  return options.includeSuperseded ? rows : rows.filter((row) => row.supersededBy === null);
}

/** Sum of every attachment row's bytes on the item — comment rows included,
 *  dedup NOT discounted (the budget is per row, decision 1). */
export function itemBytesUsed(workItemId: string): number {
  const id = parseTodoId(workItemId);
  return Number(
    initDb().prepare('SELECT COALESCE(SUM(bytes), 0) FROM work_item_attachments WHERE work_item_id = ?').pluck().get(id),
  );
}

/** Move staged content into the content-addressed location: hash → rename into
 *  `<sha[0:2]>/<sha>`, fsync'd best-effort. When the destination already
 *  exists it is VERIFIED against the expected size/hash before the staged copy
 *  is discarded (review F4): a corrupted blob is atomically replaced by the
 *  known-good staged file, so a valid re-upload restores availability instead
 *  of pointing new rows at bad bytes. Returns the hash and size. */
function storeStagedContent(stagedPath: string): { sha256: string; bytes: number } {
  const { sha256, bytes } = hashAndSize(stagedPath);
  const destination = attachmentPath(sha256);
  const existingHealthy = ((): boolean => {
    try {
      const stat = fs.statSync(destination);
      if (!stat.isFile() || stat.size !== bytes) return false;
      return hashAndSize(destination).sha256 === sha256;
    } catch {
      return false; // absent or unreadable — (re)write from staged
    }
  })();
  if (existingHealthy) {
    fs.unlinkSync(stagedPath); // dedup — the content is already stored intact
  } else {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fsyncBestEffort(stagedPath);
    fs.renameSync(stagedPath, destination); // atomic create-or-replace
    fsyncBestEffort(path.dirname(destination));
  }
  return { sha256, bytes };
}

type Db = ReturnType<typeof initDb>;

interface ReplaceTarget {
  id: string;
  filename: string;
  mime: string;
}

interface ReplaceCheck {
  workItemId: string;
  targetId: string;
  requestedName: string | undefined;
  stagedSha: string;
  uploader: AttachmentActor;
}

/** The target row of a replace: on this Todo, Todo-level, owned by the caller
 *  (the removal rule: uploaded_by is the author string, and the org boundary
 *  reserves the operator/system/session namespaces) and still current. */
function loadReplaceTarget(db: Db, check: ReplaceCheck): Record<string, unknown> {
  const { workItemId, targetId, uploader } = check;
  const row = db.prepare('SELECT *, rowid AS commit_order FROM work_item_attachments WHERE id = ? AND work_item_id = ?').get(targetId, workItemId) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new WorkItemAttachmentError('replace-target-not-found', `attachment ${targetId} not found on Todo ${workItemId}`);
  if (row.comment_id !== null) {
    throw new WorkItemAttachmentError(
      'attachment-not-replaceable',
      `attachment ${targetId} belongs to a comment, and comment attachments are not versioned — remove it and attach the new file to the comment`,
    );
  }
  if (!uploader.operator && uploader.author !== row.uploaded_by) {
    throw new WorkItemAttachmentError('attachment-forbidden', `only the uploader (or the operator) may replace attachment ${targetId}`);
  }
  const newer = db
    .prepare('SELECT id FROM work_item_attachments WHERE work_item_id = ? AND comment_id IS NULL AND filename = ? AND rowid > ? ORDER BY rowid DESC LIMIT 1')
    .pluck()
    .get(workItemId, row.filename, row.commit_order as number) as string | undefined;
  if (newer) {
    throw new WorkItemAttachmentError('attachment-not-replaceable', `attachment ${targetId} was already replaced by ${newer} — replace that one`);
  }
  return row;
}

/** Every refusal a replace can meet, read under the write lock and before any
 *  content is stored: the target is replaceable by this caller, the file
 *  actually differs, and a rename does not land on another file's name. */
function checkReplaceTarget(db: Db, check: ReplaceCheck): ReplaceTarget {
  const row = loadReplaceTarget(db, check);
  const filename = row.filename as string;
  const newName = check.requestedName ?? filename;
  if (newName === filename && check.stagedSha === row.sha256) {
    throw new WorkItemAttachmentError('attachment-unchanged', `the new file is identical to attachment ${check.targetId} — nothing to replace`);
  }
  const taken =
    newName !== filename &&
    db.prepare('SELECT 1 FROM work_item_attachments WHERE work_item_id = ? AND comment_id IS NULL AND filename = ?').get(check.workItemId, newName);
  if (taken) {
    throw new WorkItemAttachmentError(
      'attachment-name-taken',
      `Todo ${check.workItemId} already has a file named "${newName}" — attach it normally to supersede that one, or pick another name`,
    );
  }
  return { id: check.targetId, filename, mime: row.mime as string };
}

/** The comment a file is attached to must be on this Todo, live, and the
 *  uploader's own (or the uploader is the operator). */
function assertCommentTarget(db: Db, commentId: string, workItemId: string, uploader: AttachmentActor): void {
  const comment = db
    .prepare('SELECT work_item_id, author, author_kind, deleted_at FROM work_item_comments WHERE id = ?')
    .get(commentId) as
    | { work_item_id: string; author: string; author_kind: string; deleted_at: string | null }
    | undefined;
  if (!comment) {
    throw new WorkItemAttachmentError('comment-not-found', `comment ${commentId} not found`);
  }
  if (comment.work_item_id !== workItemId) {
    throw new WorkItemAttachmentError('comment-not-found', `comment ${commentId} belongs to a different Todo (${comment.work_item_id})`);
  }
  if (comment.deleted_at !== null) {
    throw new WorkItemAttachmentError('comment-deleted', `comment ${commentId} was deleted — attachments can only be added to a live comment`);
  }
  // Author identity is (author, authorKind) as a PAIR — same rationale as
  // comment edit authority: a sentinel-colliding slug must never qualify.
  const own = uploader.author === comment.author && uploader.authorKind === comment.author_kind;
  if (!uploader.operator && !own) {
    throw new WorkItemAttachmentError('attachment-forbidden', `only the comment author (or the operator) may attach files to comment ${commentId}`);
  }
}

function assertItemBudget(db: Db, workItemId: string, incoming: number): void {
  const used = Number(
    db.prepare('SELECT COALESCE(SUM(bytes), 0) FROM work_item_attachments WHERE work_item_id = ?').pluck().get(workItemId),
  );
  if (used + incoming > ATTACHMENT_ITEM_MAX_BYTES) {
    throw new WorkItemAttachmentError(
      'attachment-item-budget',
      `Todo ${workItemId} already carries ${used} attachment bytes — adding ${incoming} would exceed the 200 MB per-item cap (${ATTACHMENT_ITEM_MAX_BYTES} bytes)`,
    );
  }
}

/** Size of the staged file, refusing (and consuming it) when it is missing, empty or over the per-file cap. */
function stagedSizeOrRefuse(stagedPath: string): number {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(stagedPath);
  } catch {
    throw new WorkItemAttachmentError('attachment-not-found', `staged upload file not found: ${stagedPath}`);
  }
  const refuse = (message: string): never => {
    discardStagedFile(stagedPath);
    throw new WorkItemAttachmentError('attachment-too-large', message);
  };
  if (stat.size <= 0) refuse('attachment must not be empty');
  if (stat.size > ATTACHMENT_MAX_BYTES) {
    refuse(`attachment is ${stat.size} bytes — the per-file cap is 25 MB (${ATTACHMENT_MAX_BYTES} bytes)`);
  }
  return stat.size;
}

function discardStagedFile(stagedPath: string): void {
  try {
    fs.unlinkSync(stagedPath);
  } catch {
    /* already consumed */
  }
}

/** Hash of the staged file, for the replace check that the file actually differs. */
function stagedHashOrRefuse(stagedPath: string): string {
  try {
    return hashAndSize(stagedPath).sha256;
  } catch {
    discardStagedFile(stagedPath);
    throw new WorkItemAttachmentError('attachment-not-found', `staged upload file not found: ${stagedPath}`);
  }
}

/** A replace under a new filename carries the whole same-name chain with it, so the earlier versions follow. */
function renameChain(db: Db, workItemId: string, from: string, to: string): void {
  if (from === to) return;
  db.prepare('UPDATE work_item_attachments SET filename = ? WHERE work_item_id = ? AND comment_id IS NULL AND filename = ?').run(to, workItemId, from);
}

function insertAttachmentRow(db: Db, attachment: WorkItemAttachment): void {
  db.prepare(
    `INSERT INTO work_item_attachments (id, work_item_id, comment_id, filename, mime, bytes, sha256, storage_path, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    attachment.id,
    attachment.workItemId,
    attachment.commentId,
    attachment.filename,
    attachment.mime,
    attachment.bytes,
    attachment.sha256,
    attachmentRelativePath(attachment.sha256),
    attachment.uploadedBy,
    attachment.createdAt,
  );
}

/** The row a new item-level attachment replaces: the newest earlier row of the
 *  same filename (read inside the write lock, so concurrent uploads chain). */
function findSuperseded(db: Db, attachment: WorkItemAttachment): string | undefined {
  if (attachment.commentId) return undefined;
  return db
    .prepare(
      'SELECT id FROM work_item_attachments WHERE work_item_id = ? AND comment_id IS NULL AND filename = ? AND id <> ? ORDER BY rowid DESC LIMIT 1',
    )
    .pluck()
    .get(attachment.workItemId, attachment.filename, attachment.id) as string | undefined;
}

function attachmentAddedDetail(attachment: WorkItemAttachment, supersedes: string | undefined, replaced: ReplaceTarget | undefined): Record<string, unknown> {
  return {
    attachmentId: attachment.id,
    filename: attachment.filename,
    bytes: attachment.bytes,
    sha256: attachment.sha256,
    ...(attachment.commentId ? { commentId: attachment.commentId } : {}),
    ...(supersedes ? { supersedes } : {}),
    ...(replaced ? { replaces: replaced.id } : {}),
    ...(replaced && attachment.filename !== replaced.filename ? { renamedFrom: replaced.filename } : {}),
  };
}

/** Attach a staged file to a Todo (or to one of its live comments), or — with
 *  `replaces` — revise a named current file. The staged file is consumed on
 *  success AND on refusal (nothing is left behind). */
export function addAttachment(input: AddAttachmentInput): WorkItemAttachment {
  const db = initDb();
  const workItemId = parseTodoId(input.workItemId);
  const size = stagedSizeOrRefuse(input.stagedPath);
  if (input.replaces && input.commentId) {
    discardStagedFile(input.stagedPath);
    throw new Error('replaces cannot be combined with commentId: only a Todo-level attachment can be replaced');
  }
  const requestedName = input.filename?.trim() || undefined;
  const stagedSha = input.replaces ? stagedHashOrRefuse(input.stagedPath) : undefined;

  // Validate the target under the write lock BEFORE touching the content store,
  // so a refusal leaves no orphaned file behind. Every replace refusal is
  // among these checks: nothing is changed until the replacement has landed.
  const validate = db.transaction((): ReplaceTarget | undefined => {
    if (!db.prepare('SELECT 1 FROM work_items WHERE id = ?').get(workItemId)) throw new Error(`Todo ${workItemId} not found`);
    if (input.commentId) assertCommentTarget(db, input.commentId, workItemId, input.uploader);
    assertItemBudget(db, workItemId, size);
    if (!input.replaces) return undefined;
    return checkReplaceTarget(db, { workItemId, targetId: input.replaces, requestedName, stagedSha: stagedSha!, uploader: input.uploader });
  });
  let target: ReplaceTarget | undefined;
  try {
    target = validate();
  } catch (err) {
    discardStagedFile(input.stagedPath);
    throw err;
  }

  // Content first, row second: a crash between the two leaves an inert orphaned
  // file (no GC by design), never a row pointing at missing bytes.
  const stored = storeStagedContent(input.stagedPath);
  const attachment = newAttachmentRow(input, workItemId, stored, target);
  const txn = db.transaction((): WorkItemAttachment => {
    // The caps + comment target were validated above, but re-run under THIS
    // write transaction — the content move happened outside any lock.
    const locked = validate();
    // The target was renamed by another replace in between: refuse rather than
    // version a different chain than the caller named.
    if (locked && locked.filename !== target!.filename) {
      throw new WorkItemAttachmentError('attachment-not-replaceable', `attachment ${locked.id} changed while the replacement was being stored — try again`);
    }
    return commitAttachment(db, attachment, locked);
  });
  return announceAttachment(txn());
}

function newAttachmentRow(
  input: AddAttachmentInput,
  workItemId: string,
  stored: { sha256: string; bytes: number },
  target: ReplaceTarget | undefined,
): WorkItemAttachment {
  return {
    id: `wia_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    workItemId,
    commentId: input.commentId ?? null,
    filename: input.filename?.trim() || target?.filename || 'attachment',
    mime: input.mime?.trim() || target?.mime || 'application/octet-stream',
    bytes: stored.bytes,
    sha256: stored.sha256,
    storagePath: attachmentPath(stored.sha256),
    uploadedBy: input.uploader.author,
    createdAt: new Date().toISOString(),
  };
}

/** Write the row (carrying the replaced chain to its new name first), and record it. Runs inside the write transaction. */
function commitAttachment(db: Db, attachment: WorkItemAttachment, replaced: ReplaceTarget | undefined): WorkItemAttachment {
  if (replaced) renameChain(db, attachment.workItemId, replaced.filename, attachment.filename);
  insertAttachmentRow(db, attachment);
  const supersedes = findSuperseded(db, attachment);
  appendWorkItemEvent({
    workItemId: attachment.workItemId,
    kind: 'attachment_added',
    actor: attachment.uploadedBy,
    detail: attachmentAddedDetail(attachment, supersedes, replaced),
    versionEffect: 'state', // new material resorts activity-ordered lists
  });
  return supersedes ? { ...attachment, supersedes } : attachment;
}

/** Remove an attachment row (uploader or operator). The stored file is
 *  unlinked only when no other row references the same content hash. Returns
 *  false for an unknown id. */
export function removeAttachment(id: string, remover: AttachmentActor): boolean {
  const db = initDb();
  const result = db.transaction((): { removed: boolean; unlink?: string } => {
    const row = db.prepare('SELECT * FROM work_item_attachments WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return { removed: false };
    const attachment = rowToAttachment(row);
    // uploaded_by stores the author string only; the org boundary reserves the
    // operator/system/session:* namespaces, so string equality cannot be
    // spoofed by an employee slug.
    if (!remover.operator && remover.author !== attachment.uploadedBy) {
      throw new WorkItemAttachmentError(
        'attachment-forbidden',
        `only the uploader (or the operator) may remove attachment ${id}`,
      );
    }
    db.prepare('DELETE FROM work_item_attachments WHERE id = ?').run(id);
    appendWorkItemEvent({
      workItemId: attachment.workItemId,
      kind: 'attachment_removed',
      actor: remover.operator ? 'operator' : remover.author,
      detail: { attachmentId: id, filename: attachment.filename, sha256: attachment.sha256 },
      versionEffect: 'audit',
    });
    const others = db
      .prepare('SELECT COUNT(*) FROM work_item_attachments WHERE sha256 = ?')
      .pluck()
      .get(attachment.sha256) as number;
    return { removed: true, ...(others === 0 ? { unlink: attachment.storagePath } : {}) };
  })();
  if (result.unlink) {
    try {
      fs.unlinkSync(result.unlink);
    } catch {
      // Best-effort — a leftover content file is inert (no row references it).
    }
  }
  return result.removed;
}
