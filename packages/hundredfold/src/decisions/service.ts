import { addNotePeople, asNoteBehind, joinNoteBehind, NOTE_UNRECORDED, UNKNOWN_BEHIND, UNRECORDED_BEHIND, type Behind, type NoteBehind } from "../calendar/privacy/session-people.js";
import { writersOfSession } from "../notes/human/authors.js";
import { peopleBehindChat } from "../notes/human/chat-people.js";
import type { Database } from "better-sqlite3";
import { canReadDecision, operatorMay, sessionVisibility } from "../calendar/privacy/decision-access.js";
import { deliveryRefused, reachRefusalFor } from "../calendar/privacy/dispatch-refusal.js";
import { NOBODY, type Starter } from "../calendar/privacy/personal-employees.js";
import { personSlots } from "../calendar/privacy/readable.js";
import { inheritMarks, inheritNoteMarks, recordMarks } from "../calendar/privacy/marks.js";
import { privateNoticePrefix } from "../calendar/privacy/notice.js";
import { canReadSession } from "../calendar/privacy/session-access.js";
import { boardsOfTodos } from "../calendar/privacy/todo-boards.js";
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
import { notifyTodoComment, type WorkItemComment } from "../work-items/comments.js";
import { liveEmployeeSession } from "../work-items/employee-sessions.js";
import { isExecutionAttempt } from "../work-items/link-role.js";
import { holdLiveSignalsUntilCommit } from "../work-items/live-events.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { mayAgentlessTakeOn, scopeDepartmentOfItem } from "../work-items/department-scope.js";
import { parentOwnerSession } from "../work-items/todo-owner-session.js";
import { isDetachedFromTodoOrAncestor } from "../work-items/todo-detachments.js";
import { transition, TransitionError } from "../work-items/transitions.js";
import { unlinkedExecutor } from "../work-items/unlinked-executor.js";
import { writeCard, cardEnvelope } from "./cards.js";
import { DecisionInputError, parseAnswer, parseAsk, type ParsedAnswer, type ParsedAsk } from "./input.js";
import {
  decisionsTableExists, ensureDecisionsTable, getDecision, insertDecision, markAnswered, markWithdrawn, newDecisionId,
  openDecisionForTarget, setDeliveredTo, stampOwnerAnswerSkipped, targetKeyOf, undeliveredOwnerAnswers,
} from "./store.js";
import { answerDeliveryMessage, answerPhrase, decisionFallbackText, withdrawnPhrase, optionName } from "./text.js";
import type { DecisionAnswerer, DecisionReader, DecisionRow, DecisionSurface, DecisionWire } from "./types.js";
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
 *
 * A decision on a private board's Todo is that board's content (FR-073): whoever may not read the Todo is answered as for
 * a decision that does not exist, and an answer goes to no session the board is closed to.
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

// --- Shared ---------------------------------------------------------------------------------

function inputRefusal<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof DecisionInputError) throw new DecisionError(400, "decision_invalid", error.message);
    throw error;
  }
}

function resolvedRefusal(row: DecisionRow): DecisionError {
  if (row.state === "withdrawn") return new DecisionError(409, "decision_resolved", `This decision was ${withdrawnPhrase(row.withdrawnReason ?? "asker")}`, row);
  const view = textViewOf(row);
  return new DecisionError(409, "decision_resolved", `Already answered: ${answerPhrase(view)}, by ${view.answeredBy}, at ${row.answeredAt}`, row);
}

/** The block a card would put in a chat is what a chat carries, so text it cannot carry is refused with the ask or the answer. */
function assertCardCarries(db: Database, row: DecisionRow): void {
  const checked = validateBlockEnvelope(cardEnvelope("put", toWire(db, row, OPERATOR_READER), row.version));
  if (!checked.ok) throw new DecisionError(400, "decision_invalid", `a decision cannot carry this text: ${checked.error}`);
}

const unknownDecision = (id: string): DecisionError => new DecisionError(404, "not_found", `decision ${id} not found`);

/** A card on a Todo's decision puts the board's content into the asker's chat, so the asker carries the board from here (FR-078). */
function markAsker(db: Database, row: Pick<DecisionRow, "askerSessionId" | "workItemId">): void {
  if (row.workItemId) recordMarks(db, row.askerSessionId, boardsOfTodos(db, [row.workItemId]));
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

/** The target's refusals, in the order a caller should meet them. Only the asker is told which decision is open. */
function assertMayAsk(db: Database, asker: Session, item: WorkItem | undefined, targetKey: string): void {
  const open = openDecisionForTarget(db, targetKey);
  if (open && open.askerSessionId === asker.id) {
    throw new DecisionError(409, "decision_open", `${item ? "this Todo already has" : "this chat already has"} an open decision ${open.id}; withdraw it first`, open);
  }
  if (item && !sessionExecutes(item, asker)) throw new DecisionError(403, "decision_not_executing", `only the session executing ${item.id} can ask on it`);
  if (open) throw new DecisionError(409, "decision_open", "this target already has an open decision");
}

type NewDecision = Parameters<typeof insertDecision>[1];

/** The decision's comment on the Todo: the plain-text rendering, written as the asker, so the thread reads it as any comment. */
function commentTodoDecision(item: WorkItem, asker: Session, base: NewDecision) {
  const stub: DecisionRow = { ...base, state: "open", answerOption: null, answerText: null, answeredBy: null, answerSurface: null, answeredAt: null, answeredBehind: null, deliveredTo: null, withdrawnReason: null, withdrawnAt: null, version: 1 };
  return addCommentSilently({
    workItemId: item.id,
    body: decisionFallbackText(textViewOf(stub)),
    author: asker.employee ?? `session:${asker.id}`,
    authorKind: "employee",
    sessionId: asker.id,
    // The agent's words, like its other comments: by everybody behind its chat.
    writers: writersOfSession(initDb(), asker.id),
  }).comment;
}

/** Who the Todo waits on: the operator, or on a private board they are not on, the people who may answer there. */
const answerersOf = (item: WorkItem): string => (operatorMay(initDb(), (seen) => seen.canReadTodo(item.id)) ? "@operator" : "an owner of this board");

/** The Todo stops as any `needs_input` block does, on the decision's comment, with the operator the addressee. */
function blockTodoOnDecision(item: WorkItem, asker: Session, row: DecisionRow, commentId: string): void {
  try {
    transition(item.id, "blocked", `session:${asker.id}`, {
      agent: true,
      callerSessionId: asker.id,
      blockKind: "needs_input",
      decision: row.id,
      stopCause: { unblockHint: { what: row.question, who: answerersOf(item) } },
      detail: { blockerCommentId: commentId, decision: row.id, ...(asker.employee ? { actorEmployee: asker.employee } : {}) },
    });
  } catch (error) {
    if (error instanceof TransitionError) throw new DecisionError(403, "decision_not_executing", error.message);
    throw error;
  }
}

type Committed = { row: DecisionRow; comment?: WorkItemComment };

/** Only the operator answers in a chat, so a question in one they may not open would wait for ever. */
function assertChatIsAnswerable(db: Database, asker: Session): void {
  if (operatorMay(db, (seen) => canReadSession(seen, asker))) return;
  throw new DecisionError(403, "decision_operator_only", "only the operator answers a question in a chat, and this session carries private content that the operator may not read; ask on the Todo instead");
}

/** The Todo an ask names (it must exist, for this session) and the key its one open decision is held under. */
function askTarget(db: Database, asker: Session, parsed: ParsedAsk): { item: WorkItem | undefined; targetKey: string } {
  const named = parsed.workItemId ? getWorkItem(parsed.workItemId) : undefined;
  const item = named && sessionVisibility(db, asker.id).canReadTodo(named.id) ? named : undefined;
  if (!parsed.workItemId) assertChatIsAnswerable(db, asker);
  if (parsed.workItemId && !item) throw new DecisionError(404, "not_found", `Todo ${parsed.workItemId} not found`);
  return { item, targetKey: targetKeyOf(item ? { kind: "todo", workItemId: item.id } : { kind: "chat", sessionId: asker.id }) };
}

function newDecision(asker: Session, parsed: ParsedAsk, item: WorkItem | undefined, targetKey: string): NewDecision {
  return {
    id: newDecisionId(), askerSessionId: asker.id, askerEmployee: asker.employee ?? null,
    targetKind: item ? "todo" : "chat", targetKey, workItemId: item?.id ?? null, commentId: null,
    question: parsed.question, options: parsed.options, recommended: parsed.recommended, allowOther: parsed.allowOther, context: parsed.context,
    createdAt: new Date().toISOString(),
  };
}

function recordAsk(db: Database, asker: Session, parsed: ParsedAsk): Committed {
  const { item, targetKey } = askTarget(db, asker, parsed);
  assertMayAsk(db, asker, item, targetKey);
  const base = newDecision(asker, parsed, item, targetKey);
  const comment = item ? commentTodoDecision(item, asker, base) : undefined;
  insertDecision(db, { ...base, commentId: comment?.id ?? null });
  const row = getDecision(db, base.id)!;
  assertCardCarries(db, row);
  if (item && comment) blockTodoOnDecision(item, asker, row, comment.id);
  markAsker(db, row);
  return { row, comment };
}

/** The partial unique index is the arbiter when two asks race for one target. */
function askRace(db: Database, error: unknown, targetOf: () => string): DecisionError | undefined {
  if (!(error instanceof Error) || !/UNIQUE constraint failed: decisions\.target_key/.test(error.message)) return undefined;
  return new DecisionError(409, "decision_open", "this target already has an open decision", openDecisionForTarget(db, targetOf()));
}

/**
 * Ask a decision from `askerSessionId` (already verified by the route). With no Todo it goes to the asker's own chat;
 * with one, the asker must be the session executing it, and the Todo moves to `blocked` on the decision's comment in
 * the same transaction (`needs_input`, the operator the addressee), so every reader of a blocked Todo reads it as it
 * does any other stop.
 */
export function askDecision(askerSessionId: string, body: Record<string, unknown>): { row: DecisionRow } {
  const parsed = inputRefusal(() => parseAsk(body));
  const asker = getSession(askerSessionId);
  if (!asker) throw new DecisionError(403, "decision_session_only", "only a verified agent session can ask a decision");
  const db = initDb();
  ensureDecisionsTable(db);
  let committed: Committed;
  try {
    committed = holdLiveSignalsUntilCommit(() => db.transaction(() => recordAsk(db, asker, parsed)).immediate());
  } catch (error) {
    throw askRace(db, error, () => targetKeyOf(parsed.workItemId ? { kind: "todo", workItemId: parsed.workItemId } : { kind: "chat", sessionId: askerSessionId })) ?? error;
  }
  if (committed.comment) notifyTodoComment(committed.comment);
  writeCard("put", toWire(db, committed.row, OPERATOR_READER), committed.row.version);
  return { row: committed.row };
}

// --- Withdrawing --------------------------------------------------------------------------

/** The open decision a session may withdraw: its own, and none it may not read. */
function decisionToWithdraw(db: Database, id: string, callerSessionId: string): DecisionRow {
  const row = getDecision(db, id);
  if (!row || !canReadDecision(sessionVisibility(db, callerSessionId), row)) throw unknownDecision(id);
  if (row.askerSessionId !== callerSessionId) throw new DecisionError(403, "decision_not_asker", "only the session that asked a decision can withdraw it");
  // The same standing an ask needs: withdrawing moves the Todo out of blocked, which a session the operator cut off from it may not do.
  if (row.workItemId && isDetachedFromTodoOrAncestor(callerSessionId, row.workItemId)) {
    throw new DecisionError(403, "decision_not_executing", `only the session executing ${row.workItemId} can withdraw a decision on it`);
  }
  return row;
}

/** The asker withdraws its own open decision; a Todo blocked on it goes back to `executing`. */
export function withdrawDecision(id: string, callerSessionId: string): DecisionRow {
  const db = initDb();
  ensureDecisionsTable(db);
  const run = db.transaction((): DecisionRow => {
    const row = decisionToWithdraw(db, id, callerSessionId);
    if (row.state !== "open" || !markWithdrawn(db, id, "asker", new Date().toISOString())) throw resolvedRefusal(getDecision(db, id)!);
    const item = row.workItemId ? getWorkItem(row.workItemId) : undefined;
    if (item?.status === "blocked") {
      transition(item.id, "executing", `session:${callerSessionId}`, { agent: true, callerSessionId, decision: id, detail: { decision: id, withdrawn: true } });
    }
    return getDecision(db, id)!;
  });
  const row = holdLiveSignalsUntilCommit(() => run.immediate());
  writeCard("patch", toWire(db, row, OPERATOR_READER), row.version);
  return row;
}

// --- Answering ----------------------------------------------------------------------------

/** Whether the person asking may read this decision. */
export type SeesDecision = (decision: DecisionRow) => boolean;

/** A member's right to answer is their own route's to settle before it comes here (`accounts/member-decisions.ts`). */
export type DecisionAnswerCaller =
  /** `by` is who is answering, which a person's own employee judges: its question is answered by its person alone (call C83). */
  | { kind: "operator"; sees: SeesDecision; by?: Starter; /** The person who is answering, as `session_people` keeps them (call C85); unknown when it is not said. */ behind?: Behind; noteBehind?: NoteBehind;
      /** The session the gateway's token came with, whose private marks go with the answer it gives. */ namedSession?: string }
  | { kind: "member"; userId: string };

/** An answer whose giver was not said is `unknown`, which counts as somebody else: a way that forgets to say fails shut. */
const saidOrUnknown = (behind: Behind | undefined): Behind => behind ?? UNKNOWN_BEHIND;

/** Who is behind an answer, for notes: who gave it, and everybody behind the chat whose question it quotes. */
function noteBehindAnswer(row: DecisionRow, answerer?: NoteBehind): NoteBehind {
  return joinNoteBehind(answerer ?? noteAnswererOfRecord(row), peopleBehindChat(initDb(), row.askerSessionId));
}

const noteAnswerer = (caller: DecisionAnswerCaller): NoteBehind =>
  caller.kind === "member" ? asNoteBehind([`user:${caller.userId}`]) : caller.noteBehind ?? NOTE_UNRECORDED;

/** The same for an answer already recorded: a member's is stored by their account, and every owner's as the operator. */
function noteAnswererOfRecord(row: DecisionRow): NoteBehind {
  return asNoteBehind(row.answeredBy?.startsWith("user:") ? [row.answeredBy] : behindRecordedAnswer(row));
}

/** Who is behind an answer, for `session_people`: a member's account, or the person the operator's route names. */
function answererBehind(caller: DecisionAnswerCaller): Behind {
  return caller.kind === "member" ? [`user:${caller.userId}`] : caller.behind ?? UNKNOWN_BEHIND;
}

/** Who is behind an answer. A board member is somebody else's, and an answer that names nobody reaches no personal employee. */
function answererStarter(caller: DecisionAnswerCaller): Starter {
  if (caller.kind === "operator") return caller.by ?? NOBODY;
  return { kind: "person", slots: personSlots(initDb(), caller.userId) };
}

/** Whether an answer may be told to this employee's session: any employee's, but a person's own only when its person answers. */
function answerReaches(caller: DecisionAnswerCaller, employee: string | null | undefined): boolean {
  return !employee || reachRefusalFor(initDb(), employee, answererStarter(caller)) === undefined;
}

/** Whether the session may not be told what is on this decision's Todo: its private board is closed to it (FR-070, FR-073). */
function closedTo(row: DecisionRow, session: Session): boolean {
  const item = row.workItemId ? getWorkItem(row.workItemId) : undefined;
  return item !== undefined && deliveryRefused(initDb(), session, item);
}

/** Whether the asker can no longer be told: deleted, archived, in error, detached or off the Todo's private board. A session the operator only stopped is not gone. */
function askerIsGone(row: DecisionRow, asker: Session | undefined): boolean {
  if (!asker || asker.archivedAt || asker.sessionKey?.startsWith("archived:") || isTerminalSession(asker)) return true;
  // Detachment is a Todo's matter (the operator cut the session off from that Todo or an ancestor): a chat decision is not on a Todo, so a session detached from some Todo is still reachable in its chat.
  return row.workItemId ? isDetachedFromTodoOrAncestor(asker.id, row.workItemId) || closedTo(row, asker) : false;
}

/** The employee that owns a Todo, as the roster knows them; undefined for an operator-held, unassigned or system-held Todo. */
function ownerEmployee(context: ApiContext | undefined, item: WorkItem): Employee | undefined {
  if (!item.assignee || !context) return undefined;
  const employee = orgRegistry(context.getConfig()).get(item.assignee);
  return employee && !employee.system ? employee : undefined;
}

interface AnswerTxn {
  row: DecisionRow;
  /** The outbox row to send now, when the answer was claimed for a live session. */
  claimedDeliveryId?: string;
  /** The answer is recorded but its Todo's owner still has to be woken, because none of its sessions is live. */
  wakeOwner?: boolean;
}

/** An answer held against the decision it answers: a known option, or free text where Other is allowed. */
function assertAnswerFits(row: DecisionRow, answer: ParsedAnswer): void {
  if (answer.option !== null && !row.options.some((option) => option.n === answer.option)) {
    throw new DecisionError(400, "decision_invalid", `option: there is no option ${answer.option}; choose 1 to ${row.options.length}`);
  }
  if (answer.text !== null && !row.allowOther) throw new DecisionError(400, "decision_invalid", "text: this decision does not allow another answer; pick an option");
}

/** A Todo decision whose Todo moved on without the hook (or whose comment is gone) can never be answered: it is recorded as closed. */
function settleOrphan(db: Database, row: DecisionRow, item: WorkItem | undefined): DecisionRow | undefined {
  if (row.targetKind !== "todo" || (item && item.status === "blocked" && !orphanedOpenTodoDecision(db, row))) return undefined;
  markWithdrawn(db, row.id, item ? "todo-moved" : "todo-closed", new Date().toISOString());
  return getDecision(db, row.id)!;
}

/** Where the answer goes: the asker, else (a Todo decision) a live session of the Todo's owner, else undefined for a wake after the commit. */
function answerTarget(row: DecisionRow, item: WorkItem | undefined, gone: boolean, asker: Session | undefined): Session | undefined {
  if (!gone) return asker;
  // A chat has no owner to hand an answer to: the operator is told, and the decision stays open.
  if (row.targetKind === "chat") throw new DecisionError(410, "decision_asker_gone", "The session that asked this is gone", row);
  const owner = item ? ownerEmployee(contextProvider?.(), item) : undefined;
  const live = item && owner ? liveEmployeeSession(item.id, owner.name) : undefined;
  return live && !closedTo(row, live) ? live : undefined;
}

function claimAnswer(db: Database, answered: DecisionRow, target: Session, told: { surface: DecisionSurface; ownerNote: string | undefined; behind: Behind; noteBehind: NoteBehind }) {
  const { surface, ownerNote, behind, noteBehind } = told;
  const view = textViewOf(answered);
  const phrase = answered.answerOption === null ? `"${answered.answerText}"` : optionName(answered.options.find((o) => o.n === answered.answerOption)!);
  const claim = claimSessionDelivery({
    behind,
    noteBehind: noteBehindAnswer(answered, noteBehind),
    targetSessionId: target.id,
    sourceKind: answered.targetKind === "todo" ? "work-item" : "session",
    sourceId: answered.targetKind === "todo" ? answered.workItemId! : answered.askerSessionId,
    sourceAttempt: `decision:${answered.id}`,
    sourceOutcome: "decision-answer",
    sourceVersion: 1,
    deliveryKind: "decision-answer",
    payload: {
      message: privateNoticePrefix(db, { todos: answered.workItemId ? [answered.workItemId] : [] })
        + answerDeliveryMessage(view, answered.id, surface, view.answeredBy, ownerNote),
      displayMessage: `Decision answered: ${phrase}`,
      reachRunningTurn: true,
      block: cardEnvelope("patch", toWire(db, answered, OPERATOR_READER), answered.version),
    },
  });
  // The answer quotes the question, the asking chat's words: a chat other than the asker takes its note marks in this same write.
  inheritNoteMarks(db, answered.askerSessionId, target.id);
  if (claim.delivery.status === "dead_letter") throw new Error(`the answer to decision ${answered.id} could not be claimed for delivery: ${claim.delivery.lastError ?? "refused"}`);
  return claim.claimed ? claim.delivery.id : undefined;
}

/** The decision an answer addresses, if it is one this caller may answer and it is still open. */
function openDecisionFor(db: Database, id: string, caller: DecisionAnswerCaller): DecisionRow {
  const row = getDecision(db, id);
  if (!row || (caller.kind === "operator" && !caller.sees(row))) throw unknownDecision(id);
  if (caller.kind === "member" && row.targetKind !== "todo") throw new DecisionError(403, "decision_operator_only", "Only the operator can answer chat decisions", row);
  if (row.state !== "open") throw resolvedRefusal(row);
  return row;
}

const answererOf = (caller: DecisionAnswerCaller): DecisionAnswerer => (caller.kind === "operator" ? "operator" : `user:${caller.userId}`);

/**
 * Who is told the answer. A person's own employee is told only by its person: another's answer is recorded and kept, and
 * wakes nobody (call C83), so the target is dropped and the Todo's owner is not woken for it either.
 */
function answerGoesTo(caller: DecisionAnswerCaller, item: WorkItem | undefined, chosen: Session | undefined): { target: Session | undefined; wakeOwner: boolean; deliveredTo: string | null } {
  const told = chosen ? chosen.employee : (item ? ownerEmployee(contextProvider?.(), item)?.name : undefined);
  const keptApart = !answerReaches(caller, told);
  // An answer kept apart is stamped so the boot sweep never tells it to a person's own employee later.
  const target = keptApart ? undefined : chosen;
  return { target, wakeOwner: !keptApart && chosen === undefined, deliveredTo: target?.id ?? (keptApart ? KEPT_APART : null) };
}

/** What `delivered_to` holds for an answer kept from a person's own employee, which was never to be told it. */
const KEPT_APART = "skipped:kept-apart";

/** Who is behind an answer already recorded: the people kept with it, or `unrecorded` for one recorded before they were kept. */
const behindRecordedAnswer = (row: DecisionRow): Behind => (row.answeredBehind && row.answeredBehind.length > 0 ? row.answeredBehind : UNRECORDED_BEHIND) as Behind;

/**
 * Who an answer already recorded was given by, as a start, for the retry at boot: the people kept with it. Every owner's answer
 * is stored as "operator", which says nothing of which, so it is the people recorded that decide, and an answer with none
 * recorded is from before the records (`unrecorded`: it reaches no personal employee, as an unknown does not).
 */
function starterOfRecordedAnswer(row: DecisionRow): Starter {
  return { kind: "behind", tokens: behindRecordedAnswer(row) };
}

/** The chats an answer is written in, its asker's card and the session told, take the marks of the session that gave it (FR-078). */
function markAnswerGiven(db: Database, caller: DecisionAnswerCaller, chats: ReadonlyArray<Session | undefined>): void {
  const from = caller.kind === "operator" ? caller.namedSession : undefined;
  if (!from) return;
  for (const chat of chats) if (chat && chat.id !== from) inheritMarks(db, from, chat.id);
}

/** The whole of an answer, run in one transaction. */
function recordAnswer(db: Database, id: string, caller: DecisionAnswerCaller, answer: ParsedAnswer): AnswerTxn {
  const row = openDecisionFor(db, id, caller);
  const item = row.workItemId ? getWorkItem(row.workItemId) : undefined;
  const orphan = settleOrphan(db, row, item);
  if (orphan) return { row: orphan };
  assertAnswerFits(row, answer);
  const asker = getSession(row.askerSessionId);
  const gone = askerIsGone(row, asker);
  const { target, wakeOwner, deliveredTo } = answerGoesTo(caller, item, answerTarget(row, item, gone, asker));
  const by = answererOf(caller);
  if (!markAnswered(db, { id, version: row.version, option: answer.option, text: answer.text, by, behind: answererBehind(caller), surface: answer.surface, at: new Date().toISOString(), deliveredTo })) {
    throw resolvedRefusal(getDecision(db, id)!);
  }
  if (item) transition(item.id, "executing", by, { decision: id, detail: { decision: id, answeredBy: by, surface: answer.surface } });
  const answered = getDecision(db, id)!;
  assertCardCarries(db, answered);
  markAnswerGiven(db, caller, [asker, target]);
  if (!target) return { row: answered, wakeOwner };
  const ownerNote = gone && item ? `You own ${item.id}; its asker session is gone.` : undefined;
  const told = { surface: answer.surface, ownerNote, behind: answererBehind(caller), noteBehind: noteAnswerer(caller) };
  return { row: answered, claimedDeliveryId: claimAnswer(db, answered, target, told) };
}

/**
 * The resolved card, in the asker's chat. An asker the Todo's private board is now closed to keeps the question it asked,
 * shown as answered, without the answer.
 */
function showResolved(db: Database, row: DecisionRow, answerer?: NoteBehind): void {
  const wire = toWire(db, row, OPERATOR_READER);
  const asker = getSession(row.askerSessionId);
  if (asker && closedTo(row, asker)) {
    const { answer: _answer, ...question } = wire;
    return writeCard("patch", question, row.version);
  }
  markAsker(db, row);
  // The card puts the answer in the asker's chat, wherever the answer itself is delivered: who gave it is written there first.
  if (asker && answerer) addNotePeople(db, asker.id, answerer);
  writeCard("patch", wire, row.version);
}

/**
 * Record an answer (first one wins), move the Todo back to `executing`, claim the delivery, and send it once committed.
 * A chat decision whose asker is gone is refused 410 and stays open; a Todo decision is delivered to the Todo's owner.
 */
export function answerDecision(id: string, caller: DecisionAnswerCaller, body: Record<string, unknown>): { row: DecisionRow } {
  const answer = inputRefusal(() => parseAnswer(body));
  const db = initDb();
  ensureDecisionsTable(db);
  const done = holdLiveSignalsUntilCommit(() => db.transaction(() => recordAnswer(db, id, caller, answer)).immediate());
  showResolved(db, done.row, done.row.state === "withdrawn" ? undefined : noteAnswerer(caller));
  if (done.row.state === "withdrawn") throw resolvedRefusal(done.row);
  if (done.claimedDeliveryId) {
    deliverClaimedSessionDelivery(done.claimedDeliveryId).catch((error) => {
      logger.warn(`decision ${id}: the answer could not be sent yet (the outbox retries it): ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  const context = contextProvider?.();
  if (done.wakeOwner && context) deliverAnswerToOwner(context, done.row, answererStarter(caller), answererBehind(caller), noteAnswerer(caller));
  return { row: done.row };
}

// --- Delivery to a Todo's owner -----------------------------------------------------------

/** The session a wake told. One that was silenced may not be told, so nobody has the answer yet. */
const toldSession = (woke: { session: Session; silenced?: true }): string | undefined => (woke.silenced ? undefined : woke.session.id);

/** What the session woken with an answer is told about the Todo. The root has no agent, so a dedicated department's is not its own. */
function wakeNote(item: WorkItem, employee: Employee | undefined): string {
  if (employee || mayAgentlessTakeOn(scopeDepartmentOfItem(item, getWorkItem))) return `You own ${item.id}; its asker session is gone.`;
  return `The asker session on ${item.id} is gone. Only its department's own members can work on it: delegate to one of them.`;
}

/**
 * Deliver an answered Todo decision to the Todo's owner when its asker could not take it (D2): the owner's live
 * session, else a new one linked to the Todo, else the org root's. Safe to repeat: the delivery's attempt key is
 * `decision:<id>`, so the outbox accepts it once.
 */
export function deliverAnswerToOwner(context: ApiContext, row: DecisionRow, by: Starter, behind?: Behind, answerer?: NoteBehind): string | undefined {
  const item = row.workItemId ? getWorkItem(row.workItemId) : undefined;
  if (!item || row.state !== "answered" || row.answerSurface === null) return undefined;
  const view = textViewOf(row);
  const employee = ownerEmployee(context, item);
  const ownerNote = wakeNote(item, employee);
  const input = {
    workItemId: item.id,
    role: "execute" as const,
    actor: "operator",
    title: `Decision on ${item.id}: ${item.title}`,
    sourceAttempt: `decision:${row.id}`,
    deliveryKind: "decision-answer",
    message: answerDeliveryMessage(view, row.id, row.answerSurface, view.answeredBy, ownerNote),
    displayMessage: `Decision answered: ${answerPhrase(view)}`,
    reachRunningTurn: true as const,
    by,
    behind: saidOrUnknown(behind),
    noteBehind: noteBehindAnswer(row, answerer),
    // The operator answers, so nothing is judged by a writer; the question is the asking chat's words, and its note marks go with it.
    from: null,
    marksFrom: row.askerSessionId,
  };
  let sessionId: string | undefined;
  try {
    const woke = employee ? wakeEmployeeOnTodo(context, { ...input, employee }) : wakeRootOnTodo(context, input);
    if (woke.ok) sessionId = toldSession(woke);
    else logger.warn(`decision ${row.id}: the Todo's owner could not be woken: ${woke.error}`);
  } catch (error) {
    logger.warn(`decision ${row.id}: the Todo's owner could not be woken: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (sessionId) setDeliveredTo(initDb(), row.id, sessionId);
  return sessionId;
}

/** An answer is not worth waking an owner for after this long: the work has moved on. */
export const OWNER_ANSWER_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Why a recorded answer is no longer to be delivered to its Todo's owner, if it is not. */
function ownerAnswerLapse(row: DecisionRow, now: number): "todo-closed" | "expired" | undefined {
  const item = row.workItemId ? getWorkItem(row.workItemId) : undefined;
  if (!item || item.status === "done" || item.status === "cancelled") return "todo-closed";
  const answeredAt = row.answeredAt ? Date.parse(row.answeredAt) : NaN;
  return Number.isFinite(answeredAt) && now - answeredAt > OWNER_ANSWER_MAX_AGE_MS ? "expired" : undefined;
}

/**
 * At boot: an answer recorded for a Todo's owner whose wake never completed is delivered now, unless its Todo is
 * closed or the answer is a week old. Those are stamped (and logged once) so they are not tried again every boot.
 */
export function redeliverPendingOwnerAnswers(context: ApiContext, now = Date.now()): number {
  const db = initDb();
  if (!decisionsTableExists(db)) return 0;
  let delivered = 0;
  for (const row of undeliveredOwnerAnswers(db)) {
    const lapse = ownerAnswerLapse(row, now);
    if (lapse) {
      stampOwnerAnswerSkipped(db, row.id, lapse);
      logger.info(`decision ${row.id}: its answer is no longer delivered to the Todo's owner (${lapse})`);
    } else if (deliverAnswerToOwner(context, row, starterOfRecordedAnswer(row), behindRecordedAnswer(row))) delivered += 1;
  }
  return delivered;
}

// --- Reading ------------------------------------------------------------------------------

export function readDecision(id: string, reader: DecisionReader, sees: SeesDecision): DecisionWire | undefined {
  const db = initDb();
  if (!decisionsTableExists(db)) return undefined;
  const row = getDecision(db, id);
  return row && sees(row) ? toWire(db, row, reader) : undefined;
}
