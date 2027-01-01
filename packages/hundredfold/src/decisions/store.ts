import { randomBytes } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import type { DecisionAnswerer, DecisionOption, DecisionRow, DecisionState, DecisionSurface, DecisionWithdrawReason } from "./types.js";

/**
 * The `decisions` table and its queries.
 *
 * A table of its own, created lazily, never in `REQUIRED_TABLE_SQL`: the boot verifier compares
 * the Todo database's shape byte for byte, so an additive table it does not know about is the
 * only extension an existing database survives (the same reason `work_item_comment_meta` is made
 * this way). There are no foreign keys: a deleted session leaves its decisions readable, and that
 * absence is how "asker gone" is detected.
 *
 * `service.ts` is the only writer. Every exit from `open` is one conditional
 * `UPDATE … WHERE id = ? AND state = 'open'`, so the row that changes is the winner.
 */

const ready = new WeakSet<DatabaseType>();

export function ensureDecisionsTable(db: DatabaseType): void {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS decisions (
    id               TEXT PRIMARY KEY CHECK (id GLOB 'dec_[0-9a-f]*' AND length(id) = 16),
    asker_session_id TEXT NOT NULL,
    asker_employee   TEXT,
    target_kind      TEXT NOT NULL CHECK (target_kind IN ('chat', 'todo')),
    target_key       TEXT NOT NULL,
    work_item_id     TEXT,
    comment_id       TEXT,
    question         TEXT NOT NULL,
    options          TEXT NOT NULL CHECK (json_valid(options) AND json_type(options) = 'array'),
    recommended      INTEGER,
    allow_other      INTEGER NOT NULL CHECK (allow_other IN (0, 1)),
    context          TEXT,
    state            TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'answered', 'withdrawn')),
    answer_option    INTEGER,
    answer_text      TEXT,
    answered_by      TEXT,
    answer_surface   TEXT CHECK (answer_surface IS NULL OR answer_surface IN ('chat', 'todo', 'needs-you', 'voice')),
    answered_at      TEXT,
    answered_behind  TEXT CHECK (answered_behind IS NULL OR json_valid(answered_behind)),
    answered_marks_of TEXT,
    delivered_to     TEXT,
    withdrawn_reason TEXT CHECK (withdrawn_reason IS NULL OR withdrawn_reason IN ('asker', 'todo-moved', 'todo-closed')),
    withdrawn_at     TEXT,
    created_at       TEXT NOT NULL,
    version          INTEGER NOT NULL DEFAULT 1
  );
  CREATE UNIQUE INDEX IF NOT EXISTS decisions_one_open_per_target ON decisions(target_key) WHERE state = 'open';
  CREATE INDEX IF NOT EXISTS decisions_by_work_item ON decisions(work_item_id) WHERE work_item_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS decisions_by_comment ON decisions(comment_id) WHERE comment_id IS NOT NULL;`);
  // A table made before a column was kept gets it; an answer recorded then has none (and its people count as unknown).
  const columns = db.prepare("PRAGMA table_info(decisions)").all() as Array<{ name: string }>;
  const missing = (name: string): boolean => !columns.some((column) => column.name === name);
  if (missing("answered_behind")) db.exec("ALTER TABLE decisions ADD COLUMN answered_behind TEXT CHECK (answered_behind IS NULL OR json_valid(answered_behind))");
  if (missing("answered_marks_of")) db.exec("ALTER TABLE decisions ADD COLUMN answered_marks_of TEXT");
  ready.add(db);
}

interface DecisionSqlRow {
  id: string;
  asker_session_id: string;
  asker_employee: string | null;
  target_kind: "chat" | "todo";
  target_key: string;
  work_item_id: string | null;
  comment_id: string | null;
  question: string;
  options: string;
  recommended: number | null;
  allow_other: number;
  context: string | null;
  state: DecisionState;
  answer_option: number | null;
  answer_text: string | null;
  answered_by: string | null;
  answer_surface: DecisionSurface | null;
  answered_at: string | null;
  answered_behind?: string | null;
  answered_marks_of?: string | null;
  delivered_to: string | null;
  withdrawn_reason: DecisionWithdrawReason | null;
  withdrawn_at: string | null;
  created_at: string;
  version: number;
}

function toRow(row: DecisionSqlRow): DecisionRow {
  return {
    id: row.id,
    askerSessionId: row.asker_session_id,
    askerEmployee: row.asker_employee,
    targetKind: row.target_kind,
    targetKey: row.target_key,
    workItemId: row.work_item_id,
    commentId: row.comment_id,
    question: row.question,
    options: JSON.parse(row.options) as DecisionOption[],
    recommended: row.recommended,
    allowOther: row.allow_other === 1,
    context: row.context,
    state: row.state,
    answerOption: row.answer_option,
    answerText: row.answer_text,
    answeredBy: row.answered_by as DecisionAnswerer | null,
    answerSurface: row.answer_surface,
    answeredAt: row.answered_at,
    answeredBehind: row.answered_behind ? (JSON.parse(row.answered_behind) as string[]) : null,
    answeredMarksOf: row.answered_marks_of ?? null,
    deliveredTo: row.delivered_to,
    withdrawnReason: row.withdrawn_reason,
    withdrawnAt: row.withdrawn_at,
    createdAt: row.created_at,
    version: row.version,
  };
}

export function newDecisionId(): string {
  return `dec_${randomBytes(6).toString("hex")}`;
}

export function targetKeyOf(target: { kind: "chat"; sessionId: string } | { kind: "todo"; workItemId: string }): string {
  return target.kind === "chat" ? `chat:${target.sessionId}` : `todo:${target.workItemId}`;
}

export function insertDecision(db: DatabaseType, row: Omit<DecisionRow, "state" | "answerOption" | "answerText" | "answeredBy" | "answerSurface" | "answeredAt" | "answeredBehind" | "answeredMarksOf" | "deliveredTo" | "withdrawnReason" | "withdrawnAt" | "version">): void {
  ensureDecisionsTable(db);
  db.prepare(
    `INSERT INTO decisions (id, asker_session_id, asker_employee, target_kind, target_key, work_item_id, comment_id, question, options, recommended, allow_other, context, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id, row.askerSessionId, row.askerEmployee, row.targetKind, row.targetKey, row.workItemId, row.commentId, row.question,
    JSON.stringify(row.options), row.recommended, row.allowOther ? 1 : 0, row.context, row.createdAt,
  );
}

export function getDecision(db: DatabaseType, id: string): DecisionRow | undefined {
  ensureDecisionsTable(db);
  const row = db.prepare("SELECT * FROM decisions WHERE id = ?").get(id) as DecisionSqlRow | undefined;
  return row ? toRow(row) : undefined;
}

export function openDecisionForTarget(db: DatabaseType, targetKey: string): DecisionRow | undefined {
  ensureDecisionsTable(db);
  const row = db.prepare("SELECT * FROM decisions WHERE target_key = ? AND state = 'open'").get(targetKey) as DecisionSqlRow | undefined;
  return row ? toRow(row) : undefined;
}

/** The newest decision this session has open, on its chat or on a Todo: what a call attached to the session has to read out. */
export function newestOpenDecisionOfAsker(db: DatabaseType, sessionId: string): DecisionRow | undefined {
  ensureDecisionsTable(db);
  const row = db
    .prepare("SELECT * FROM decisions WHERE asker_session_id = ? AND state = 'open' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(sessionId) as DecisionSqlRow | undefined;
  return row ? toRow(row) : undefined;
}

/** The decision a Todo comment is, if it is one. */
export function decisionOfComment(db: DatabaseType, commentId: string): DecisionRow | undefined {
  ensureDecisionsTable(db);
  const row = db.prepare("SELECT * FROM decisions WHERE comment_id = ?").get(commentId) as DecisionSqlRow | undefined;
  return row ? toRow(row) : undefined;
}

/** The decisions behind a page of comments, by comment id. */
export function decisionsOfComments(db: DatabaseType, commentIds: readonly string[]): Map<string, DecisionRow> {
  ensureDecisionsTable(db);
  const found = new Map<string, DecisionRow>();
  if (commentIds.length === 0) return found;
  const rows = db
    .prepare(`SELECT * FROM decisions WHERE comment_id IN (${commentIds.map(() => "?").join(", ")})`)
    .all(...commentIds) as DecisionSqlRow[];
  for (const row of rows) found.set(row.comment_id!, toRow(row));
  return found;
}

/** The decision open on a Todo, if one is. */
export function openDecisionOfTodo(db: DatabaseType, workItemId: string): DecisionRow | undefined {
  return openDecisionForTarget(db, targetKeyOf({ kind: "todo", workItemId }));
}

/** Whether any decision table exists yet: a reader on an install that never asked one has nothing to read. */
export function decisionsTableExists(db: DatabaseType): boolean {
  if (ready.has(db)) return true;
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'decisions'").get() !== undefined;
}

/** `open → answered`. True only for the writer whose update changed the row. */
export function markAnswered(
  db: DatabaseType,
  fields: { id: string; version: number; option: number | null; text: string | null; by: DecisionAnswerer; behind?: readonly string[]; marksOf?: string; surface: DecisionSurface; at: string; deliveredTo: string | null },
): boolean {
  ensureDecisionsTable(db);
  return db
    .prepare(
      `UPDATE decisions
          SET state = 'answered', answer_option = ?, answer_text = ?, answered_by = ?, answer_surface = ?, answered_at = ?, answered_behind = ?, answered_marks_of = ?, delivered_to = ?, version = version + 1
        WHERE id = ? AND state = 'open' AND version = ?`,
    )
    .run(fields.option, fields.text, fields.by, fields.surface, fields.at, fields.behind ? JSON.stringify(fields.behind) : null, fields.marksOf ?? null, fields.deliveredTo, fields.id, fields.version).changes === 1;
}

/** `open → withdrawn`. True only for the writer whose update changed the row. */
export function markWithdrawn(db: DatabaseType, id: string, reason: DecisionWithdrawReason, at: string): boolean {
  ensureDecisionsTable(db);
  return db
    .prepare("UPDATE decisions SET state = 'withdrawn', withdrawn_reason = ?, withdrawn_at = ?, version = version + 1 WHERE id = ? AND state = 'open'")
    .run(reason, at, id).changes === 1;
}

/** `withdrawn → open`, for a decision a Todo's close withdrew. Undefined when it is not one, or its Todo has another decision open. */
export function markReopened(db: DatabaseType, id: string): DecisionRow | undefined {
  ensureDecisionsTable(db);
  const changed = db
    .prepare(
      `UPDATE decisions SET state = 'open', withdrawn_reason = NULL, withdrawn_at = NULL, version = version + 1
        WHERE id = ? AND state = 'withdrawn' AND withdrawn_reason = 'todo-closed'
          AND NOT EXISTS (SELECT 1 FROM decisions other WHERE other.target_key = decisions.target_key AND other.state = 'open')`,
    )
    .run(id).changes;
  return changed === 1 ? getDecision(db, id) : undefined;
}

/** Record which session an answer went to, once a wake that could not be claimed in the answer's own transaction has found one. */
export function setDeliveredTo(db: DatabaseType, id: string, sessionId: string): void {
  ensureDecisionsTable(db);
  db.prepare("UPDATE decisions SET delivered_to = ? WHERE id = ? AND state = 'answered' AND delivered_to IS NULL").run(sessionId, id);
}

/**
 * Mark an answer as one that will not be delivered (its Todo closed, or too much time passed), so the boot sweep stops
 * retrying it. `delivered_to` holds a session id otherwise; this value is never one.
 */
export function stampOwnerAnswerSkipped(db: DatabaseType, id: string, reason: "todo-closed" | "expired"): void {
  setDeliveredTo(db, id, `skipped:${reason}`);
}

/** Answered Todo decisions that no session has taken yet: their owner's wake was still to come when the gateway stopped. */
export function undeliveredOwnerAnswers(db: DatabaseType): DecisionRow[] {
  ensureDecisionsTable(db);
  return (db.prepare("SELECT * FROM decisions WHERE state = 'answered' AND target_kind = 'todo' AND delivered_to IS NULL").all() as DecisionSqlRow[]).map(toRow);
}
