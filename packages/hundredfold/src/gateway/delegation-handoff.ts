import { inheritNoteMarks } from "../calendar/privacy/marks.js";
import { addNotePeople, joinNoteBehind, type BehindBoth, type NoteBehind } from "../calendar/privacy/session-people.js";
import { noteBehindTodos } from "../notes/human/chat-people.js";
import crypto from "node:crypto";
import { initDb } from "../shared/db.js";
import { declaredAccountByKey } from "../shared/claude-accounts-config.js";
import { claudeProfileFromDir } from "../shared/claude-profile.js";
import { claudeAccountKey } from "../shared/engine-account.js";
import { logger } from "../shared/logger.js";
import type { SessionFallbackMode } from "../shared/session-fallback-config.js";
import type { ChatBlockEnvelope, Employee, HundredfoldConfig, JsonObject, Session, WorkItemLinkRole } from "../shared/types.js";
import { effectiveFallbackMode } from "../sessions/session-fallback.js";
import { clearDelegationCompletionContract, DELEGATION_COMPLETION_TRACKED_META_KEY } from "../sessions/delegation-completion-contract.js";
import { deliverClaimedSessionDelivery } from "../sessions/callbacks.js";
import { applyBlockEnvelope, claimSessionDelivery, getSession, isTodoDetachedRefusal, getSessionDeliveryByQueueItemId, updateSession } from "../sessions/registry.js";
import { getWorkItemClaim } from "../work-items/claims.js";
import { recordLandedBrief, reportsUpTo, startBriefTurn } from "../work-items/employee-session-delegation.js";
import { toWorkItemLinkRole } from "../work-items/link-role.js";
import { reconcileWorkItem } from "../work-items/reconcile.js";
import { openWorkItemRun } from "../work-items/runs.js";
import { appendWorkItemEvent, getWorkItem, linkSession, type WorkItem } from "../work-items/store.js";
import { persistAndEmitActivityBlock, type ChatActivityContext } from "./chat-activity.js";
import { fileIdsToMedia, rehomeAttachmentsToSession } from "./files.js";
import { surfaceManagerVisibility } from "./manager-visibility.js";
import { handOver } from "./hand-over.js";
import type { CallerIdentity } from "./session-comm-guards.js";
import type { RouteTodoClaim } from "./todo-claim.js";
import { REPLACED_SESSION_META_KEY } from "./delegation-fresh-session.js";
import { resolveAttachmentPaths } from "./web-session-dispatch.js";
import type { ApiContext } from "./api.js";
import { withDateOnly } from "../calendar/precision.js";

/**
 * The tail of a delegation, shared by its two shapes: a new session spawned for
 * the delegate, and the delegate's live session on the Todo that the brief is
 * delivered into instead (one session per employee per Todo).
 */

export interface DelegationAnnouncement {
  context: ApiContext;
  activity: ChatActivityContext;
  parentSessionId: string | undefined;
  delegatorSession: Session | undefined;
  /** The chat whose words the task is, when a chat delegated; and who those words are by, for notes. */
  taskWriter: string | undefined;
  told: () => NoteBehind;
  workItem: WorkItem;
  session: Session;
  employeeName: string | undefined;
  engineName: string;
  delegateEmployee: Employee | undefined;
  roster: Map<string, Employee> | undefined;
  title: string;
  dispatchedAt: number;
  /** Who delegated: the card and the manager's notice carry their words. */
  caller: CallerIdentity;
  /** Whether the delegator may message this session, which the manager's notice is. */
  mayTell(manager: Session): boolean;
}

/** The delegation card in the delegator's chat. A reused session's card is
 *  the same card, pointing at the session the brief went to. */
function putHandoffCard(parentSessionId: string, input: DelegationAnnouncement): void {
  const { workItem, session, title } = input;
  const label = input.employeeName ?? input.engineName;
  const handoffEnvelope: ChatBlockEnvelope = {
    op: "put",
    block: {
      id: `dg-${workItem.id}`,
      type: "delegation",
      version: 1,
      status: "running",
      payload: {
        employee: label,
        employeeDisplay: input.delegateEmployee?.displayName ?? label,
        title,
        childSessionId: session.id,
        workItemId: workItem.id,
        dispatchedAt: input.dispatchedAt,
      },
    },
  };
  try {
    handOver(input.caller, () => applyBlockEnvelope(parentSessionId, handoffEnvelope, title), () => [parentSessionId]);
    input.context.emit("session:delta", { sessionId: parentSessionId, type: "block", content: title, block: handoffEnvelope });
  } catch (blockErr) {
    logger.warn(`Delegation ${workItem.id} handoff block failed: ${blockErr instanceof Error ? blockErr.message : blockErr}`);
  }
}

declare const BRIEFED: unique symbol;
/**
 * A delegate that has been given the note marks its brief carries. Only {@link handOnDelegation} makes one, and what stores a
 * brief asks for one, so that leaving the hand-on out does not compile.
 */
export type Briefed = Session & { readonly [BRIEFED]: true };

/**
 * The delegate takes the note marks of the chat named as its parent, before the task is stored anywhere or in the same write.
 * The caller's own marks, boards and notes alike, reach the delegate and the parent's card with the writes that store the
 * caller's words there (`hand-over.ts`).
 */
export function handOnDelegation(parentSessionId: string | undefined, delegate: Session): Briefed {
  if (parentSessionId) inheritNoteMarks(initDb(), parentSessionId, delegate.id);
  return delegate as Briefed;
}

/** The card, the skip-level manager's visibility, and the Todo cache signal. */
export function announceDelegation(input: DelegationAnnouncement): void {
  const { parentSessionId, workItem, session, delegatorSession } = input;
  if (parentSessionId && delegatorSession) {
    // The card quotes the task into the parent's chat, which need not be the caller's: whose words those are is written first.
    if (parentSessionId !== input.taskWriter) addNotePeople(initDb(), parentSessionId, joinNoteBehind(input.told(), noteBehindTodos(initDb(), [workItem.id])));
    putHandoffCard(parentSessionId, input);
  }
  if (input.employeeName && input.roster) {
    surfaceManagerVisibility({
      roster: input.roster,
      employee: input.employeeName,
      delegatorSession,
      childSession: session,
      workItemId: workItem.id,
      title: input.title,
      mayTell: input.mayTell,
    });
  }
  // The delegation card above is the atomic response's sole transcript row.
  // Publish the Todo cache invalidation through the shared boundary without
  // synthesizing a second Todo activity block for the same delegation.
  const delegatedItem = getWorkItem(workItem.id) ?? workItem;
  const eventSessionId = delegatorSession && input.activity.sessionExists(delegatorSession.id) ? delegatorSession.id : undefined;
  persistAndEmitActivityBlock({
    context: input.activity,
    companyEvent: {
      entity: "todo",
      action: "delegated",
      id: delegatedItem.id,
      version: delegatedItem.version,
      value: withDateOnly(initDb(), delegatedItem) as unknown as JsonObject,
      ...(eventSessionId ? { sessionId: eventSessionId } : {}),
    },
  });
}

/** The claim a running session already holds: nothing to take, and nothing
 *  to give back if the delegation fails, because the claim was never this
 *  call's. An idle holder's claim is free to anyone, so it is retaken instead. */
export function claimHeldBy(workItemId: string, session: Session): RouteTodoClaim | undefined {
  if (session.status !== "running" && session.status !== "waiting") return undefined;
  if (getWorkItemClaim(workItemId)?.sessionId !== session.id) return undefined;
  return { owner: `session:${session.id}`, bind: () => undefined, release: () => undefined };
}

export type LandInLiveSessionInput = {
  workItem: WorkItem;
  session: Briefed;
  employeeName: string;
  delegateEmployee: Employee | undefined;
  claim: RouteTodoClaim;
  actor: string;
  role: WorkItemLinkRole;
  /** The delegator the session reports to from now on; undefined for the
   *  operator, who has no session to wake. */
  parentSessionId: string | undefined;
  brief: string;
  title: string;
  /** The delegation's managed file ids, re-homed to the session. The brief's turn
   *  runs on them as its attachments; its text names no path. */
  attachments: string[] | undefined;
  /** A retry with the same key delivers the brief once. */
  idempotencyDigest: string | undefined;
  /** The delegator asked for no updates (`notifyParent: false`) and has been detached from this session. */
  notListening?: boolean;
} &
  /** Everybody behind the delegation (call C85), recorded with the brief that lands in the live session. */
  BehindBoth;

/** What a delegate is told when its delegator is not listening: the outcome belongs on the Todo, and a message back would wake the delegator anyway. */
export const DELEGATOR_NOT_LISTENING_NOTICE =
  "The delegator is not listening for updates from you: nothing you finish wakes it. "
  + "Leave the outcome on this Todo (a comment, then move it to in_review), and do not message the delegator with it.";

/** What a spawned session is told when its parent is not listening: there is no Todo, so the outcome is its own transcript. */
export const SPAWNER_NOT_LISTENING_NOTICE =
  "The session that started you is not listening for updates from you: nothing you finish wakes it. "
  + "Put the outcome in your final reply, which it reads on its own schedule, and do not message it with the result.";

/** The brief with the not-listening notice appended, or unchanged when the parent is listening. */
export function withNotListeningNotice(brief: string, notice: string, notListening: boolean | undefined): string {
  return notListening ? `${brief}\n\n${notice}` : brief;
}

function delegatedBrief(input: LandInLiveSessionInput): string {
  const reporting = input.notListening
    ? `You now hold the Todo. ${DELEGATOR_NOT_LISTENING_NOTICE}`
    : "You now hold the Todo, and your report goes to whoever delegated it.";
  return `📋 Todo ${input.workItem.id} has been delegated to you, in the session you already have on it. `
    + `${reporting}\n\n${input.brief}`;
}

/** A session that executed the Todo stays its executor: relinking it as a
 *  reviewer would hide its attempts from the status derivation and lift the
 *  self-review ban. A consultation or a review takes the delegation's role. */
export function relinkRole(session: Session, role: WorkItemLinkRole): WorkItemLinkRole {
  return toWorkItemLinkRole(session.workItemRole) === "execute" ? "execute" : role;
}

/**
 * Land a delegation in the delegate's live session on the Todo.
 *
 * The session takes the claim through the same claim the route already took
 * (or keeps the one it holds) and is relinked under the delegation's role. The
 * brief goes in through the outbox, behind any turn already running, and is
 * recorded under its delivery's key: the delegator takes over, and the
 * completion contract starts afresh, when the turn that runs it starts
 * (`startDelegatedTurn`), not before.
 */
export function landInLiveSession(input: LandInLiveSessionInput): void {
  const { workItem, session } = input;
  rehomeAttachmentsToSession(input.attachments, session.id);
  linkLandedSession(input);
  input.claim.bind(session.id);
  if (input.delegateEmployee?.displayName) {
    updateSession(session.id, { transportMeta: { ...(session.transportMeta ?? {}), delegationEmployeeDisplay: input.delegateEmployee.displayName } });
  }
  const briefKey = `delegation:${input.idempotencyDigest ?? crypto.randomUUID()}`;
  recordLandedBrief({ briefKey, workItemId: workItem.id, employee: input.employeeName, sessionId: session.id, delegatorSessionId: input.parentSessionId ?? null });
  try {
    openWorkItemRun({ workItemId: workItem.id, sessionId: session.id });
  } catch (runErr) {
    logger.warn(`Delegation ${workItem.id} run ledger open failed: ${runErr instanceof Error ? runErr.message : runErr}`);
  }
  deliverLandedBrief(input, briefKey);
}

/** Link the session to the Todo for the delegation. A brief landing in a session already linked in that role changes no
 *  link, so `linkSession` writes nothing; the hand-off is still recorded, as its own kind. A duplicate `session_linked`
 *  would read as a changed link. */
function linkLandedSession(input: LandInLiveSessionInput): void {
  const { workItem, session } = input;
  const linked = linkSession(workItem.id, session.id, input.actor, relinkRole(session, input.role), { via: "delegation" });
  if (linked) return;
  appendWorkItemEvent({ workItemId: workItem.id, kind: "delegation_landed", actor: input.actor, detail: { sessionId: session.id, via: "delegation" } });
}

/** Put the brief into the session's outbox and deliver it, unless the session detached from the Todo before the claim. */
function deliverLandedBrief(input: LandInLiveSessionInput, briefKey: string): void {
  const { workItem, session } = input;
  const { delivery } = claimSessionDelivery({
    targetSessionId: session.id,
    sourceKind: "work-item",
    sourceId: workItem.id,
    sourceAttempt: briefKey,
    sourceOutcome: "todo-delegation",
    sourceVersion: 1,
    deliveryKind: "todo-delegation",
    ...(input.behind ? { behind: input.behind, noteBehind: input.noteBehind } : { noteBehind: input.noteBehind }),
    payload: {
      message: delegatedBrief(input),
      displayMessage: `📋 ${workItem.id} · delegated to you\n${input.title}`,
      attachments: resolveAttachmentPaths(input.attachments),
      media: fileIdsToMedia(input.attachments),
    },
  });
  if (isTodoDetachedRefusal(delivery)) {
    logger.info(`Delegation ${workItem.id}: brief not delivered, session ${session.id} is detached from the Todo`);
    return;
  }
  logger.info(`Delegation ${workItem.id}: brief delivered into ${input.employeeName}'s live session ${session.id}`);
  if (delivery.status === "accepted") return;
  deliverClaimedSessionDelivery(delivery.id).catch((error) => {
    logger.warn(`Delegation ${workItem.id} could not deliver its brief to session ${session.id}: `
      + `${error instanceof Error ? error.message : String(error)}`);
  });
}

/**
 * A turn is starting in `session` for queue item `queueItemId`. If it runs a
 * delegation brief that landed in a live session, the brief's delegator takes
 * over as the one the session reports to, the completion contract starts
 * afresh for this turn, and the Todo's status follows the turn now running.
 */
export function startDelegatedTurn(session: Session, queueItemId: string | undefined): void {
  if (!queueItemId) return;
  const delivery = getSessionDeliveryByQueueItemId(queueItemId);
  const keys = [`queue:${queueItemId}`, ...(delivery?.deliveryKind === "todo-delegation" ? [delivery.sourceAttempt] : [])];
  const brief = startBriefTurn(session.id, keys);
  if (!brief) return;
  const cleared = clearDelegationCompletionContract(getSession(session.id) ?? session);
  updateSession(session.id, { transportMeta: { ...(cleared.transportMeta ?? {}), [DELEGATION_COMPLETION_TRACKED_META_KEY]: true } });
  try {
    reconcileWorkItem(brief.workItemId);
  } catch (error) {
    logger.warn(`Delegation ${brief.workItemId} reconcile at brief start failed: ${error instanceof Error ? error.message : error}`);
  }
}

/** Why a delegation that would land in `reused` is refused: its delegator
 *  reports up to `reused` already, so the two would report to each other. */
export function delegationLoopError(workItemId: string, reused: Session, delegatorSessionId: string | undefined): string | undefined {
  if (!delegatorSessionId || !reportsUpTo(delegatorSessionId, reused.id)) return undefined;
  return delegatorSessionId === reused.id
    ? `session ${reused.id} is already ${reused.employee}'s session on Todo ${workItemId}, so delegating it to `
      + `${reused.employee} would land in this same session. Carry on with the work here instead.`
    : `${reused.employee}'s session on Todo ${workItemId} (${reused.id}) is one your session reports to, so landing `
      + `this delegation there would make the two report to each other. Ask that session, or the operator, instead.`;
}

/** What a session was started with, as a delegation answer reports it. */
function storedChoices(session: Session): JsonObject {
  return { model: session.model ?? null, effortLevel: session.effortLevel ?? null, fallbackMode: session.fallbackMode ?? null };
}

/** The route's answer for a retry whose key a first call already used. */
export function delegationReplayBody(replay: Session, reused: boolean): JsonObject {
  const replayItem = replay.workItemId ? getWorkItem(replay.workItemId) : undefined;
  return {
    workItemId: replay.workItemId ?? null,
    sessionId: replay.id,
    employee: replay.employee ?? null,
    engine: replay.engine,
    ...storedChoices(replay),
    status: replay.status,
    title: replayItem?.title ?? replay.title ?? null,
    replayed: true,
    ...(reused ? { reused: true } : {}),
    ...(typeof replay.transportMeta?.[REPLACED_SESSION_META_KEY] === "string" ? { replacedSessionId: replay.transportMeta[REPLACED_SESSION_META_KEY] } : {}),
  };
}

/** What a delegation resolved to. `fallbackMode` is only the one the request named: an inherited default is not a request. */
export interface DelegationSelection { engine: string; model?: string; effortLevel?: string; fallbackMode?: SessionFallbackMode; claudeConfigDir?: string }

/**
 * The route's answer for a delegation that landed in a live session. The
 * session keeps the engine, model and effort it was started on, so a delegation
 * that resolved to something else is told so (`selectionIgnored`, with what it
 * asked for) rather than left to believe it got its way.
 */
function selectionOf(selection: { engine: string; model?: string | null; effortLevel?: string | null }): JsonObject {
  return { engine: selection.engine, model: selection.model ?? null, effortLevel: selection.effortLevel ?? null };
}

/** The live session's effective mode, named only when the delegation asked for one to compare it with. */
function keptMode(requested: DelegationSelection, current: Session, config: Pick<HundredfoldConfig, "sessions">): { fallbackMode?: SessionFallbackMode } {
  return requested.fallbackMode ? { fallbackMode: effectiveFallbackMode(config, current).mode } : {};
}

/** A profile directory as a delegation names it: the declared account's `claude:<name>`, else its account key; never a path. */
function profileLabel(config: Partial<Pick<HundredfoldConfig, "engines">>, dir: string): string {
  const profile = claudeProfileFromDir(dir);
  const declared = config.engines ? declaredAccountByKey({ engines: config.engines }, claudeAccountKey(profile)) : undefined;
  return declared ? `claude:${declared.name}` : claudeAccountKey(profile);
}

/** The Claude profile the live session runs on, named only when the delegation asked for one to compare it with (as `fallbackMode` is). */
function keptProfile(requested: DelegationSelection, current: Session, config: Partial<Pick<HundredfoldConfig, "engines">>): { claudeProfile?: string | null } {
  return requested.claudeConfigDir ? { claudeProfile: current.claudeConfigDir ? profileLabel(config, current.claudeConfigDir) : null } : {};
}

export function reusedDelegationBody(
  workItemId: string, reused: Session, title: string, requested: DelegationSelection, config: Pick<HundredfoldConfig, "sessions"> & Partial<Pick<HundredfoldConfig, "engines">>,
): JsonObject {
  const current = getSession(reused.id) ?? reused;
  const kept = { ...selectionOf(current), ...keptMode(requested, current, config), ...keptProfile(requested, current, config) };
  const asked = {
    ...selectionOf(requested),
    ...(requested.fallbackMode ? { fallbackMode: requested.fallbackMode } : {}),
    ...(requested.claudeConfigDir ? { claudeProfile: profileLabel(config, requested.claudeConfigDir) } : {}),
  };
  const differs = JSON.stringify(kept) !== JSON.stringify(asked);
  if (differs) logger.info(`Delegation ${workItemId}: session ${reused.id} keeps ${JSON.stringify(kept)}; the delegation resolved to ${JSON.stringify(asked)}`);
  return {
    workItemId, sessionId: reused.id, employee: current.employee ?? null, ...kept, fallbackMode: current.fallbackMode ?? null, status: current.status, title, reused: true,
    ...(differs ? { selectionIgnored: asked } : {}),
  };
}

/** The session an earlier delegation with this idempotency key landed in, if it
 *  landed in a live session rather than spawning one: its brief delivery is the
 *  receipt, keyed on the same digest. */
export function reusedDelegationReceipt(idempotencyDigest: string): Session | undefined {
  const row = initDb().prepare(
    "SELECT target_session_id FROM callback_deliveries WHERE delivery_kind = 'todo-delegation' AND source_attempt = ? LIMIT 1",
  ).get(`delegation:${idempotencyDigest}`) as { target_session_id: string } | undefined;
  return row ? getSession(row.target_session_id) : undefined;
}
