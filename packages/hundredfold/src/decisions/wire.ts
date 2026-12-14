import type { Database as DatabaseType } from "better-sqlite3";
import { memberDisplayName, memberIdOf } from "../work-items/member-identity.js";
import type { TextView } from "./text.js";
import {
  AGENTS_CANNOT_ANSWER_REASON, CHAT_ONLY_OPERATOR_REASON, TODO_OWNERS_ONLY_REASON,
  type DecisionReader, type DecisionRow, type DecisionViewer, type DecisionWire,
} from "./types.js";

/**
 * A stored decision as a reader sees it. The server decides `viewer` per reader (clients draw answer
 * controls only when it says so), and a member never sees a raw id: not the asker's session, not the
 * answerer's user id.
 */

/** Who answered, in prose, for the fallback text and the asker's message. */
export function answererName(row: Pick<DecisionRow, "answeredBy">): string {
  const by = row.answeredBy;
  if (!by || by === "operator") return "the operator";
  return memberDisplayName(by);
}

export function viewerOf(row: Pick<DecisionRow, "targetKind">, reader: DecisionReader): DecisionViewer {
  if (reader.kind === "operator") return { canAnswer: true };
  if (reader.kind === "agent") return { canAnswer: false, reason: AGENTS_CANNOT_ANSWER_REASON };
  if (row.targetKind === "chat") return { canAnswer: false, reason: CHAT_ONLY_OPERATOR_REASON };
  return reader.boardOwner ? { canAnswer: true } : { canAnswer: false, reason: TODO_OWNERS_ONLY_REASON };
}

/**
 * A Todo decision whose comment is gone (the Todo or the comment was deleted) can never be answered, so every reader
 * sees it as withdrawn with the Todo. The row itself is only rewritten by the writer that finds it (`service.ts`).
 */
export function orphanedOpenTodoDecision(db: DatabaseType, row: DecisionRow): boolean {
  if (row.state !== "open" || row.targetKind !== "todo" || !row.commentId) return false;
  return db.prepare("SELECT 1 FROM work_item_comments WHERE id = ? AND deleted_at IS NULL").get(row.commentId) === undefined;
}

export function textViewOf(row: DecisionRow): TextView {
  return {
    question: row.question,
    options: row.options,
    recommended: row.recommended,
    allowOther: row.allowOther,
    state: row.state,
    answerOption: row.answerOption,
    answerText: row.answerText,
    answeredAt: row.answeredAt,
    answeredBy: answererName(row),
    withdrawnReason: row.withdrawnReason,
  };
}

/** Who answered, as this reader is told: a member's id only to the operator, never to another member. */
function answererWire(row: DecisionRow, reader: DecisionReader): NonNullable<DecisionWire["answer"]>["by"] {
  const by = row.answeredBy;
  if (!by || by === "operator") return "operator";
  const userId = memberIdOf(by);
  return reader.kind !== "member" && userId ? { userId, name: memberDisplayName(by) } : { name: memberDisplayName(by) };
}

function answerWire(row: DecisionRow, reader: DecisionReader): Pick<DecisionWire, "answer"> {
  if (row.state !== "answered" || !row.answeredAt || !row.answerSurface) return {};
  const option = row.answerOption === null ? undefined : row.options.find((o) => o.n === row.answerOption);
  return { answer: { option: row.answerOption, label: option?.label ?? null, text: row.answerText, by: answererWire(row, reader), surface: row.answerSurface, at: row.answeredAt } };
}

function targetWire(row: DecisionRow): DecisionWire["target"] {
  return row.targetKind === "chat"
    ? { kind: "chat", sessionId: row.askerSessionId }
    : { kind: "todo", workItemId: row.workItemId!, commentId: row.commentId! };
}

export function toWire(db: DatabaseType, source: DecisionRow, reader: DecisionReader): DecisionWire {
  const orphaned = orphanedOpenTodoDecision(db, source);
  const row: DecisionRow = orphaned ? { ...source, state: "withdrawn", withdrawnReason: "todo-closed", withdrawnAt: source.createdAt } : source;
  return {
    id: row.id,
    target: targetWire(row),
    asker: reader.kind !== "member" ? { sessionId: row.askerSessionId, employee: row.askerEmployee } : { employee: row.askerEmployee },
    question: row.question,
    options: row.options.map((option) => ({ n: option.n, label: option.label, ...(option.detail ? { detail: option.detail } : {}) })),
    recommended: row.recommended,
    allowOther: row.allowOther,
    context: row.context,
    state: row.state,
    ...answerWire(row, reader),
    ...(row.state === "withdrawn" && row.withdrawnReason && row.withdrawnAt ? { withdrawn: { reason: row.withdrawnReason, at: row.withdrawnAt } } : {}),
    createdAt: row.createdAt,
    viewer: viewerOf(row, reader),
  };
}

/** The decision a Todo payload carries while one is open on it: the same wire the decision's own routes return, for this reader. */
export function openWireOf(db: DatabaseType, row: DecisionRow, reader: DecisionReader): DecisionWire | undefined {
  if (row.state !== "open" || orphanedOpenTodoDecision(db, row)) return undefined;
  return toWire(db, row, reader);
}
