import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { Employee, Session } from "../shared/types.js";
import { validateBlockEnvelope } from "../shared/blocks.js";
import { claimSessionDelivery, getSession } from "../sessions/registry.js";
import { deliverClaimedSessionDelivery } from "../sessions/callbacks.js";
import { isTerminalSession } from "../terminals/session.js";
import { wakeEmployeeOnTodo, wakeRootOnTodo } from "../gateway/todo-employee-session.js";
import { orgRegistry } from "../gateway/org-registry.js";
import type { ApiContext } from "../gateway/api.js";
import { addCommentSilently } from "../work-items/comment-add.js";
import { notifyTodoComment } from "../work-items/comments.js";
import { liveEmployeeSession } from "../work-items/employee-sessions.js";
import { isExecutionAttempt } from "../work-items/link-role.js";
import { holdLiveSignalsUntilCommit } from "../work-items/live-events.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { parentOwnerSession } from "../work-items/todo-owner-session.js";
import { isDetachedFromTodoOrAncestor, openTodoDetachmentOfSession } from "../work-items/todo-detachments.js";
import { transition, TransitionError } from "../work-items/transitions.js";
import { unlinkedExecutor } from "../work-items/unlinked-executor.js";
import { writeCard, cardEnvelope } from "./cards.js";
import { DecisionInputError, parseAnswer, parseAsk } from "./input.js";
import {
  decisionsTableExists, ensureDecisionsTable, getDecision, insertDecision, markAnswered, markWithdrawn, newDecisionId,
  openDecisionForTarget, setDeliveredTo, targetKeyOf, undeliveredOwnerAnswers,
} from "./store.js";
import { answerDeliveryMessage, answerPhrase, decisionFallbackText, withdrawnPhrase, optionName } from "./text.js";
import type { DecisionAnswerer, DecisionReader, DecisionRow, DecisionWire } from "./types.js";
import { orphanedOpenTodoDecision, textViewOf, toWire } from "./wire.js";

/**
 * Asking, answering and withdrawing a decision. This module is the only writer of the `decisions` table
 * (`todo-hook.ts` writes one row, from inside a Todo's own status write), so first-answer-wins and the
 * Todo's move live in one place.
 *
 * An answer is one conditional `UPDATE … WHERE state = 'open' AND version = ?` in the same transaction as
 * the Todo's move out of `blocked` and the claim of the answer's outbox row. SQLite serialises writers, so the
 * update is the lock: the writer whose update changed the row won, and everyone else reads the row back.
 * The claimed row is sent after the commit; a crash between the two leaves it to the outbox's boot replay.
 */

export type DecisionErrorCode =
  | "decision_invalid" | "decision_session_only" | "decision_not_executing" | "not_found" | "decision_open"
  | "decision_not_asker" | "decision_resolved" | "decision_agents_cannot_answer" | "decision_asker_gone" | "decision_operator_only";

export class DecisionError extends Error {
  constructor(
    readonly status: number,
    readonly code: DecisionErrorCode,
    message: string,
    /** The decision as it now stands, for the refusals that carry it. The route shows it to the reader. */
    readonly row?: DecisionRow,
  ) {
    super(message);
    this.name = "DecisionError";
  }
}

const OPERATOR_READER: DecisionReader = { kind: "operator" };

let contextProvider: (() => ApiContext | undefined) | undefined;

/**
 * The gateway registers how to reach its running context once at boot. Only waking a Todo's owner needs it (it can start
 * a session), and the member route and the operator's route both answer through this module, so neither threads it.
 */
export function setDecisionContextProvider(provider: (() => ApiContext | undefined) | undefined): void {
  contextProvider = provider;
}

// --- Asking -------------------------------------------------------------------------------

/**
 * Whether `session` is the one executing the Todo: the Todo is `executing` and the session is linked to execute it,
 * is the unlinked session working it, or is the owner's session for a Todo its employee owns and is working. A session
 * the operator detached from the Todo is none of these. The same standing lets it move that Todo to `blocked` itself.
 */
function sessionExecutes(item: WorkItem, session: Session): boolean {
  if (item.status !== "executing") return false;
  if (isDetachedFromTodoOrAncestor(session.id, item.id)) return false;
  if (session.workItemId === item.id && isExecutionAttempt(session)) return true;
  if (unlinkedExecutor(item)?.session.id === session.id) return true;
  return !!item.assignee && session.employee === item.assignee && parentOwnerSession(item, item.assignee)?.id === session.id;
}

function resolvedRefusal(row: DecisionRow): DecisionError {
  if (row.state === "withdrawn") return new DecisionError(409, "decision_resolved", `This decision was ${withdrawnPhrase(row.withdrawnReason ?? "asker")}`, row);
  const view = textViewOf(row);
  return new DecisionError(409, "decision_resolved", `Already answered: ${answerPhrase(view)}, by ${view.answeredBy}, at ${row.answeredAt}`, row);
}

/** The block a card would put in a chat is what a chat carries, so text it cannot carry is refused with the ask. */
function assertCardCarries(wire: DecisionWire, version: number): void {
  const checked = validateBlockEnvelope(cardEnvelope("put", wire, version));
  if (!checked.ok) throw new DecisionError(400, "decision_invalid", `a decision cannot carry this text: ${checked.error}`);
}

export interface AskResult {
  row: DecisionRow;
}

/**
 * Ask a decision from `askerSessionId` (already verified by the route). With no Todo it goes to the asker's own chat;
 * with one, the asker must be the session executing it, and the Todo moves to `blocked` on the decision's comment in
 * the same transaction (`needs_input`, the operator the addressee), so every reader of a blocked Todo reads it as it
 * does any other stop.
 */
export function askDecision(askerSessionId: string, body: Record<string, unknown>): AskResult {
  let parsed;
  try {
    parsed = parseAsk(body);
  } catch (error) {
    if (error instanceof DecisionInputError) throw new DecisionError(400, "decision_invalid", error.message);
    throw error;
  }
  const asker = getSession(askerSessionId);
  if (!asker) throw new DecisionError(403, "decision_session_only", "only a verified agent session can ask a decision");
  const db = initDb();
  ensureDecisionsTable(db);
  const todoId = parsed.workItemId;
  const targetKey = targetKeyOf(todoId ? { kind: "todo", workItemId: todoId } : { kind: "chat", sessionId: askerSessionId });
  const run = db.transaction((): { row: DecisionRow; comment?: ReturnType<typeof addCommentSilently>["comment"] } => {
    let item: WorkItem | undefined;
    if (todoId) {
      item = getWorkItem(todoId);
      if (!item) throw new DecisionError(404, "not_found", `Todo ${todoId} not found`);
    }
    // Only the asker is told which decision is open: another session learns nothing of it, and the Todo is not its to block anyway.
    const open = openDecisionForTarget(db, targetKey);
    if (open && open.askerSessionId === askerSessionId) {
      throw new DecisionError(409, "decision_open", `${todoId ? `this Todo already has` : "this chat already has"} an open decision ${open.id}; withdraw it first`, open);
    }
    if (item && !sessionExecutes(item, asker)) {
      throw new DecisionError(403, "decision_not_executing", `only the session executing ${item.id} can ask on it`);
    }
    if (open) throw new DecisionError(409, "decision_open", "this target already has an open decision");
    const id = newDecisionId();
    const createdAt = new Date().toISOString();
    const base = {
      id, askerSessionId, askerEmployee: asker.employee ?? null,
      targetKind: item ? "todo" as const : "chat" as const, targetKey, workItemId: item?.id ?? null, commentId: null as string | null,
      question: parsed.question, options: parsed.options, recommended: parsed.recommended, allowOther: parsed.allowOther, context: parsed.context, createdAt,
    };
    let comment: ReturnType<typeof addCommentSilently>["comment"] | undefined;
    if (item) {
      const stub: DecisionRow = { ...base, state: "open", answerOption: null, answerText: null, answeredBy: null, answerSurface: null, answeredAt: null, deliveredTo: null, withdrawnReason: null, withdrawnAt: null, version: 1 };
      comment = addCommentSilently({
        workItemId: item.id,
        body: decisionFallbackText(textViewOf(stub)),
        author: asker.employee ?? `session:${askerSessionId}`,
        authorKind: "employee",
        sessionId: askerSessionId,
      }).comment;
      base.commentId = comment.id;
    }
    insertDecision(db, base);
    const row = getDecision(db, id)!;
    assertCardCarries(toWire(db, row, OPERATOR_READER), row.version);
    if (item) {
      try {
        transition(item.id, "blocked", `session:${askerSessionId}`, {
          agent: true,
          callerSessionId: askerSessionId,
          blockKind: "needs_input",
          decision: id,
          stopCause: { unblockHint: { what: parsed.question, who: "@operator" } },
          detail: { blockerCommentId: comment!.id, decision: id, ...(asker.employee ? { actorEmployee: asker.employee } : {}) },
        });
      } catch (error) {
        if (error instanceof TransitionError) throw new DecisionError(403, "decision_not_executing", error.message);
        throw error;
      }
    }
    return { row, comment };
  });
  let committed;
  try {
    committed = holdLiveSignalsUntilCommit(() => run.immediate());
  } catch (error) {
    // The partial unique index is the arbiter when two asks race for one target.
    if (error instanceof Error && /UNIQUE constraint failed: decisions\.target_key/.test(error.message)) {
      const open = openDecisionForTarget(db, targetKey);
      throw new DecisionError(409, "decision_open", "this target already has an open decision", open);
    }
    throw error;
  }
  if (committed.comment) notifyTodoComment(committed.comment);
  writeCard("put", toWire(db, committed.row, OPERATOR_READER), committed.row.version);
  return { row: committed.row };
}

// --- Withdrawing --------------------------------------------------------------------------

/** The asker withdraws its own open decision; a Todo blocked on it goes back to `executing`. */
export function withdrawDecision(id: string, callerSessionId: string): DecisionRow {
  const db = initDb();
  ensureDecisionsTable(db);
  const run = db.transaction((): DecisionRow => {
    const row = getDecision(db, id);
    if (!row) throw new DecisionError(404, "not_found", `decision ${id} not found`);
    if (row.askerSessionId !== callerSessionId) throw new DecisionError(403, "decision_not_asker", "only the session that asked a decision can withdraw it");
    if (row.state !== "open") throw resolvedRefusal(row);
    const at = new Date().toISOString();
    if (!markWithdrawn(db, id, "asker", at)) throw resolvedRefusal(getDecision(db, id)!);
    if (row.workItemId) {
      const item = getWorkItem(row.workItemId);
      if (item?.status === "blocked") {
        transition(item.id, "executing", `session:${callerSessionId}`, { agent: true, callerSessionId, decision: id, detail: { decision: id, withdrawn: true } });
      }
    }
    return getDecision(db, id)!;
  });
  const row = holdLiveSignalsUntilCommit(() => run.immediate());
  writeCard("patch", toWire(db, row, OPERATOR_READER), row.version);
  return row;
}

// --- Answering ----------------------------------------------------------------------------

export type DecisionAnswerCaller = { kind: "operator" } | { kind: "member"; userId: string };

/** Whether the asker can no longer be told: deleted, archived, in error or detached. A session the operator only stopped is not gone. */
function askerIsGone(row: DecisionRow, asker: Session | undefined): boolean {
  if (!asker || asker.archivedAt || asker.status === "error" || asker.sessionKey?.startsWith("archived:") || isTerminalSession(asker)) return true;
  // A chat has no Todo to be detached from, so any detachment the operator made of this session cuts it off; on a Todo it is that Todo's (or an ancestor's).
  return row.workItemId ? isDetachedFromTodoOrAncestor(asker.id, row.workItemId) : openTodoDetachmentOfSession(asker.id) !== undefined;
}

/** The employee that owns a Todo, as the roster knows them; undefined for an operator-held, unassigned or system-held Todo. */
function ownerEmployee(context: ApiContext | undefined, item: WorkItem): Employee | undefined {
  if (!item.assignee || !context) return undefined;
  const employee = orgRegistry(context.getConfig()).get(item.assignee);
  return employee && !employee.system ? employee : undefined;
}

function answererOf(caller: DecisionAnswerCaller): DecisionAnswerer {
  return caller.kind === "operator" ? "operator" : `user:${caller.userId}`;
}

interface AnswerTxn {
  row: DecisionRow;
  /** The outbox row to send now, when the answer was claimed for a live session. */
  claimedDeliveryId?: string;
  /** The answer is recorded but its Todo's owner still has to be woken, because none of its sessions is live. */
  wakeOwner?: boolean;
}

export interface AnswerResult {
  row: DecisionRow;
}

/**
 * Record an answer (first one wins), move the Todo back to `executing`, claim the delivery, and send it once committed.
 * A chat decision whose asker is gone is refused 410 and stays open; a Todo decision is delivered to the Todo's owner.
 */
export function answerDecision(
  id: string,
  caller: DecisionAnswerCaller,
  body: Record<string, unknown>,
): AnswerResult {
  const context = contextProvider?.();
  let answer;
  try {
    answer = parseAnswer(body);
  } catch (error) {
    if (error instanceof DecisionInputError) throw new DecisionError(400, "decision_invalid", error.message);
    throw error;
  }
  const db = initDb();
  ensureDecisionsTable(db);
  const run = db.transaction((): AnswerTxn => {
    const row = getDecision(db, id);
    if (!row) throw new DecisionError(404, "not_found", `decision ${id} not found`);
    if (caller.kind === "member" && row.targetKind !== "todo") {
      throw new DecisionError(403, "decision_operator_only", "Only the operator can answer chat decisions", row);
    }
    if (row.state !== "open") throw resolvedRefusal(row);
    // A Todo decision whose comment or Todo is gone can never be answered: record it as closed with the Todo.
    const item = row.workItemId ? getWorkItem(row.workItemId) : undefined;
    if (row.targetKind === "todo" && (!item || item.status !== "blocked" || orphanedOpenTodoDecision(db, row))) {
      markWithdrawn(db, id, item ? "todo-moved" : "todo-closed", new Date().toISOString());
      return { row: getDecision(db, id)!, claimedDeliveryId: undefined };
    }
    if (answer.option !== null && !row.options.some((option) => option.n === answer.option)) {
      throw new DecisionError(400, "decision_invalid", `option: there is no option ${answer.option}; choose 1 to ${row.options.length}`);
    }
    if (answer.text !== null && !row.allowOther) throw new DecisionError(400, "decision_invalid", "text: this decision does not allow another answer; pick an option");
    const asker = getSession(row.askerSessionId);
    const gone = askerIsGone(row, asker);
    if (gone && row.targetKind === "chat") {
      throw new DecisionError(410, "decision_asker_gone", "The session that asked this is gone", row);
    }
    // Where it is delivered: the asker, else (a Todo decision) a live session of the Todo's owner, else a wake after the commit.
    let target: Session | undefined = gone ? undefined : asker;
    const owner = item && gone ? ownerEmployee(context, item) : undefined;
    if (item && gone && owner) target = liveEmployeeSession(item.id, owner.name);
    const at = new Date().toISOString();
    const by = answererOf(caller);
    if (!markAnswered(db, { id, version: row.version, option: answer.option, text: answer.text, by, surface: answer.surface, at, deliveredTo: target?.id ?? null })) {
      throw resolvedRefusal(getDecision(db, id)!);
    }
    if (item) {
      transition(item.id, "executing", by === "operator" ? "operator" : by, { decision: id, detail: { decision: id, answeredBy: by, surface: answer.surface } });
    }
    const answered = getDecision(db, id)!;
    assertCardCarries(toWire(db, answered, OPERATOR_READER), answered.version);
    if (!target) return { row: answered, wakeOwner: true };
    const wire = toWire(db, answered, OPERATOR_READER);
    const view = textViewOf(answered);
    const message = answerDeliveryMessage(view, id, answer.surface, view.answeredBy, gone && item ? `You own ${item.id}; its asker session is gone.` : undefined);
    const claim = claimSessionDelivery({
      targetSessionId: target.id,
      sourceKind: row.targetKind === "todo" ? "work-item" : "session",
      sourceId: row.targetKind === "todo" ? row.workItemId! : row.askerSessionId,
      sourceAttempt: `decision:${id}`,
      sourceOutcome: "decision-answer",
      sourceVersion: 1,
      deliveryKind: "decision-answer",
      payload: {
        message,
        displayMessage: `Decision answered: ${answer.option !== null ? optionName(answered.options.find((o) => o.n === answer.option)!) : `"${answer.text}"`}`,
        reachRunningTurn: true,
        block: cardEnvelope("patch", wire, answered.version),
      },
    });
    if (claim.delivery.status === "dead_letter") throw new Error(`the answer to decision ${id} could not be claimed for delivery: ${claim.delivery.lastError ?? "refused"}`);
    return { row: answered, claimedDeliveryId: claim.claimed ? claim.delivery.id : undefined };
  });
  const done = holdLiveSignalsUntilCommit(() => run.immediate());
  const row = done.row;
  writeCard("patch", toWire(db, row, OPERATOR_READER), row.version);
  if (row.state === "withdrawn") throw resolvedRefusal(row);
  if (done.claimedDeliveryId) {
    deliverClaimedSessionDelivery(done.claimedDeliveryId).catch((error) => {
      logger.warn(`decision ${id}: the answer could not be sent yet (the outbox retries it): ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  if (done.wakeOwner && context) deliverAnswerToOwner(context, row);
  return { row };
}

// --- Delivery to a Todo's owner -----------------------------------------------------------

/**
 * Deliver an answered Todo decision to the Todo's owner when its asker could not take it (D2): the owner's live
 * session, else a new one linked to the Todo, else the org root's. Safe to repeat: the delivery's attempt key is
 * `decision:<id>`, so the outbox accepts it once.
 */
export function deliverAnswerToOwner(context: ApiContext, row: DecisionRow): string | undefined {
  const item = row.workItemId ? getWorkItem(row.workItemId) : undefined;
  if (!item || row.state !== "answered" || row.answerSurface === null) return undefined;
  const view = textViewOf(row);
  const input = {
    workItemId: item.id,
    role: "execute" as const,
    actor: "operator",
    title: `Decision on ${item.id}: ${item.title}`,
    sourceAttempt: `decision:${row.id}`,
    deliveryKind: "decision-answer",
    message: answerDeliveryMessage(view, row.id, row.answerSurface, view.answeredBy, `You own ${item.id}; its asker session is gone.`),
    displayMessage: `Decision answered: ${answerPhrase(view)}`,
    reachRunningTurn: true as const,
  };
  const employee = ownerEmployee(context, item);
  let sessionId: string | undefined;
  try {
    const woke = employee ? wakeEmployeeOnTodo(context, { ...input, employee }) : wakeRootOnTodo(context, input);
    if (woke.ok) sessionId = woke.session.id;
    else logger.warn(`decision ${row.id}: the Todo's owner could not be woken: ${woke.error}`);
  } catch (error) {
    logger.warn(`decision ${row.id}: the Todo's owner could not be woken: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (sessionId) setDeliveredTo(initDb(), row.id, sessionId);
  return sessionId;
}

/** At boot: an answer recorded for a Todo's owner whose wake never completed is delivered now. */
export function redeliverPendingOwnerAnswers(context: ApiContext): number {
  const db = initDb();
  if (!decisionsTableExists(db)) return 0;
  let delivered = 0;
  for (const row of undeliveredOwnerAnswers(db)) {
    if (deliverAnswerToOwner(context, row)) delivered += 1;
  }
  return delivered;
}

// --- Reading ------------------------------------------------------------------------------

export function readDecision(id: string, reader: DecisionReader): DecisionWire | undefined {
  const db = initDb();
  if (!decisionsTableExists(db)) return undefined;
  const row = getDecision(db, id);
  return row ? toWire(db, row, reader) : undefined;
}
