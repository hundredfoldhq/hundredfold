import crypto from "node:crypto";
import { logger } from "../shared/logger.js";
import type { Employee, Session, WorkItemLinkRole } from "../shared/types.js";
import { deliverClaimedSessionDelivery } from "../sessions/callbacks.js";
import { claimSessionDelivery, claimSessionDeliveryWithinSourceLimit, createSession, isTodoDetachedRefusal, enqueueQueueItem, insertMessage, updateSession } from "../sessions/registry.js";
import { incomingKindOf, recordMessageEvent } from "../sessions/message-events.js";
import { validateNewSessionSelection, type NewSessionSelectionResult } from "../sessions/session-patch.js";
import { chargeAccountStart, metaWithAccountPick } from "../sessions/account-pin.js";
import { reroutedSessionMeta, type SessionReroute } from "../sessions/engine-override-window.js";
import { resolveTodoDispatch } from "../work-items/dispatch-config.js";
import { liveEmployeeSession, resolveEmployeeSession, ROOT_SESSION_SLOT, rootTodoSessionKey } from "../work-items/employee-sessions.js";
import { mayAgentlessTakeOn, scopeDepartmentOfItem } from "../work-items/department-scope.js";
import { getWorkItem, linkSession } from "../work-items/store.js";
import { actorSession } from "../work-items/origin.js";
import { deliveryRefused, dispatchRefusal } from "../calendar/privacy/dispatch-refusal.js";
import { inheritNoteMarks } from "../calendar/privacy/marks.js";
import { NOBODY, personalSenderRefusal, type Starter } from "../calendar/privacy/personal-employees.js";
import { privateNoticePrefix } from "../calendar/privacy/notice.js";
import { dispatchRequester, recordRequester } from "../calendar/privacy/requesters.js";
import { initDb } from "../shared/db.js";
import { joinNoteBehind, NOTE_UNRECORDED, type BehindBoth } from "../calendar/privacy/session-people.js";
import { noteBehindTodos } from "../notes/human/chat-people.js";
import { executorOverConsult } from "../work-items/unlinked-executor.js";
import { dispatchWebSessionRun } from "./web-session-dispatch.js";
import { handOver } from "./hand-over.js";
import type { ApiContext } from "./api.js";

/**
 * Waking an employee on a Todo: into the session they already have on it, or
 * into a new one linked to it, never a second one beside the first.
 *
 * The (Todo, employee) record decides which (`work-items/employee-sessions.ts`).
 * A live session gets the message through the durable outbox, which queues it
 * behind a running turn and starts one on an idle, waiting or interrupted
 * session. A new session is created, linked and recorded in one transaction,
 * then dispatched like any other first turn.
 *
 * The org root is woken the same way when it is the virtual portal root: its
 * session carries no employee, so it runs as the portal does, and the record
 * holds it under {@link ROOT_SESSION_SLOT}.
 */

export type TodoSessionDelivery = {
  workItemId: string;
  /** What makes this delivery once-only per target: the comment, the
   *  delegation's idempotency key, or a fresh id when nothing repeats it. */
  sourceAttempt: string;
  deliveryKind: string;
  message: string;
  displayMessage: string;
  /** The operator's own mention: a turn running in the live session takes it at
   *  its next step when its engine can, and otherwise it runs next, ahead of
   *  anything queued earlier; the turn is never cut off. Only a delivery into a session that
   *  is already running can use it; a new session has no turn to reach. */
  reachRunningTurn?: true;
  /** The session that wrote what is delivered, or null where none did: a person's own employee writes into no chat with somebody else
   *  behind it, and the chat delivered into takes the writer's note marks. Required, so that no caller leaves it out unsaid. */
  from: string | null;
  /** The chat whose words are delivered where `from` does not name it: its note marks go with them, and nothing else is judged by it. */
  marksFrom?: string;
  /** The session whose words the message carries: its private marks go with them, in the write that stores them (FR-078). */
  wordsOf?: string;
} &
  /** Who is behind what is said (call C85): recorded with the chat it goes into, a new one included. A delivery that says nothing is `unknown`. */
  BehindBoth;

/** `write`, with the marks of the session whose words it stores passed on to the session `to` names (`hand-over.ts`). */
function withMarksOf<T>(wordsOf: string | undefined, write: () => T, to: (written: T) => string | undefined): T {
  return wordsOf ? handOver({ kind: "session", callerId: wordsOf }, write, (written) => [to(written)]) : write();
}

/** What a delivery into a live session came to: sent (or already taken), past the cap, or refused because the
 *  session is detached from the Todo or the Todo's private board is closed to it. Only the first reached the session. */
export type SessionDeliveryOutcome = "delivered" | "capped" | "detached" | "private";

/** Claimed with the note marks of the chat that wrote it, in one write: a delivery that can't be marked is not claimed. */
function claimMarked(
  identity: Parameters<typeof claimSessionDelivery>[0], cap: number | undefined, writer: string | null | undefined,
): ReturnType<typeof claimSessionDelivery | typeof claimSessionDeliveryWithinSourceLimit> {
  return initDb().transaction(() => {
    const claim = cap === undefined ? claimSessionDelivery(identity) : claimSessionDeliveryWithinSourceLimit(identity, cap);
    if (writer && claim.delivery && !isTodoDetachedRefusal(claim.delivery)) inheritNoteMarks(initDb(), writer, identity.targetSessionId);
    return claim;
  })();
}

/** Deliver into a live session through the outbox. A repeat of the same
 *  `sourceAttempt` to the same session is accepted once and never re-sent.
 *  With `cap`, at most that many deliveries of this kind leave this Todo; past
 *  it nothing is sent and the answer is false. A session detached from the Todo
 *  is sent nothing either: the answer is false and the row is dead-lettered. */
export function deliverIntoSession(session: Session, delivery: TodoSessionDelivery, cap?: number): boolean {
  return deliverIntoSessionOutcome(session, delivery, cap) === "delivered";
}

/** {@link deliverIntoSession}, saying why nothing was sent when nothing was. */
export function deliverIntoSessionOutcome(session: Session, delivery: TodoSessionDelivery, cap?: number): SessionDeliveryOutcome {
  const about = getWorkItem(delivery.workItemId);
  if (about && deliveryRefused(initDb(), session, about)) return "private";
  if (personalSenderRefusal(initDb(), delivery.from, session)) return "private";
  const notice = privateNoticePrefix(initDb(), { todos: [delivery.workItemId] });
  const identity = {
    targetSessionId: session.id,
    sourceKind: "work-item" as const,
    sourceId: delivery.workItemId,
    sourceAttempt: delivery.sourceAttempt,
    sourceOutcome: delivery.deliveryKind,
    sourceVersion: 1,
    deliveryKind: delivery.deliveryKind,
    ...(delivery.behind ? { behind: delivery.behind, noteBehind: delivery.noteBehind } : { noteBehind: delivery.noteBehind }),
    payload: {
      message: notice + delivery.message,
      displayMessage: delivery.displayMessage,
      ...(delivery.reachRunningTurn ? { reachRunningTurn: true as const } : {}),
    },
  };
  const claim = withMarksOf(delivery.wordsOf,
    () => claimMarked(identity, cap, delivery.marksFrom ?? delivery.from),
    (made) => (made.claimed ? session.id : undefined));
  const claimed = claim.delivery;
  if (!claimed) return "capped";
  // The session detached from the Todo: the claim was refused and nothing is sent.
  if (isTodoDetachedRefusal(claimed)) return "detached";
  if (claimed.status === "accepted") return "delivered";
  deliverClaimedSessionDelivery(claimed.id).catch((error) => {
    logger.warn(`Todo ${delivery.workItemId} could not deliver ${delivery.deliveryKind} to session ${session.id}: `
      + `${error instanceof Error ? error.message : String(error)}`);
  });
  return "delivered";
}

export type WakeOnTodoInput = TodoSessionDelivery & {
  /** Why a new session is linked to the Todo. */
  role: WorkItemLinkRole;
  /** The actor the link event records. */
  actor: string;
  /** The session behind that actor, when it is not the session's own name (a board member's employee starts as its member): kept beside it on the link event. */
  actorSessionId?: string;
  title: string;
  /** The account a new session is attributed to (the one who woke it); none leaves it unattributed. A delivery into a live session changes nothing. */
  userId?: string;
  /** Who is behind the wake. A personal employee is reached only by its person and their other personal employees, so a wake that says nothing reaches none (call C83). */
  by?: Starter;
  /** Whether the live session found must not be told: it detached from whoever sent this, so nothing is delivered and nothing is started. A new session is never judged, since it has detached from no one. */
  silencedFor?: (session: Session) => boolean;
};

export type WakeEmployeeInput = WakeOnTodoInput & {
  employee: Employee;
};

export type WakeEmployeeResult =
  | { ok: true; session: Session; started: boolean; silenced?: true }
  | { ok: false; error: string };

interface Spawn { engineName: string; model?: string; effortLevel?: string; reroute?: SessionReroute; pin: Pick<NewSessionSelectionResult, "accountPick" | "claudeConfigDir" | "remoteAccountPin">; prompt: string }

function employeeDefaults(employee: Employee): { engine: string; model?: string; employee: string; effortLevel?: string } {
  return { engine: employee.engine, ...(employee.model ? { model: employee.model } : {}), employee: employee.name, ...(employee.effortLevel ? { effortLevel: employee.effortLevel } : {}) };
}

/** What a new session falls back to: the employee's own selection, or just its
 *  name under a Todo's engine override, or the gateway default for the root. */
function spawnDefaults(employee: Employee | null, overridden: boolean): Parameters<typeof validateNewSessionSelection>[2] {
  if (!employee) return {};
  return overridden ? { employee: employee.name } : employeeDefaults(employee);
}

/** The engine a new session runs on: the Todo's own override first, as for a
 *  delegation, then the employee's, or the gateway default for the root. The
 *  Todo's skills prefix the prompt. */
function planSpawn(context: ApiContext, input: WakeOnTodoInput, employee: Employee | null): { ok: true; spawn: Spawn } | { ok: false; error: string } {
  const config = context.getConfig();
  const dispatch = resolveTodoDispatch(input.workItemId, config, employee?.name);
  if (!dispatch.ok) return { ok: false, error: dispatch.error };
  const override = dispatch.preamble;
  const selection = validateNewSessionSelection(config, {
    engine: override.engine ?? undefined,
    model: override.engine ? override.model ?? undefined : undefined,
  }, spawnDefaults(employee, !!override.engine));
  if (!selection.ok) return { ok: false, error: selection.error || "invalid engine/model/effort" };
  const engineName = selection.engine || config.engines.default;
  if (!context.sessionManager.getEngine(engineName)) return { ok: false, error: `Engine "${engineName}" is not available on this gateway.` };
  return {
    ok: true,
    spawn: {
      engineName,
      model: selection.model,
      effortLevel: selection.effortLevel,
      reroute: selection.reroute,
      pin: selection,
      prompt: override.prefix + input.message,
    },
  };
}

/** A new session linked to the Todo: the employee's, or with none the root's,
 *  which is parentless and employee-less like any portal session. */
function createLinkedSession(context: ApiContext, input: WakeOnTodoInput, employee: Employee | null, spawn: Spawn): Session {
  const sessionKey = employee ? `todo:${input.workItemId}:${employee.name}:${crypto.randomUUID()}` : rootTodoSessionKey(input.workItemId);
  // The brief may be another chat's words (a comment's, a task's): the row is written with its note marks or not at all.
  const session = withMarksOf(input.wordsOf, () => initDb().transaction(() => {
    const created = createSession({
      engine: spawn.engineName,
      source: "web",
      sourceRef: sessionKey,
      connector: "web",
      sessionKey,
      replyContext: { source: "web" },
      userId: input.userId,
      employee: employee?.name,
      // The first message quotes the Todo, so its writers are behind the session, linked to it or not.
      ...(input.behind
        ? { people: input.behind, noteBehind: joinNoteBehind(input.noteBehind, noteBehindTodos(initDb(), [input.workItemId])) }
        : { noteBehind: joinNoteBehind(input.noteBehind ?? NOTE_UNRECORDED, noteBehindTodos(initDb(), [input.workItemId])) }),
      model: spawn.model,
      effortLevel: spawn.effortLevel,
      ...(spawn.pin.claudeConfigDir ? { claudeConfigDir: spawn.pin.claudeConfigDir } : {}),
      prompt: spawn.prompt,
      title: input.title.slice(0, 200),
      portalName: context.getConfig().portal?.portalName,
      transportMeta: reroutedSessionMeta(spawn.reroute, metaWithAccountPick(undefined, spawn.pin)),
    });
    const writer = input.marksFrom ?? input.from;
    if (writer) inheritNoteMarks(initDb(), writer, created.id);
    return created;
  })(), (made) => made.id);
  const item = getWorkItem(input.workItemId);
  recordRequester(initDb(), session.id, item && dispatchRequester(item));
  linkSession(input.workItemId, session.id, input.actor, input.role, actorSession(input.actorSessionId));
  return session;
}

function startFirstTurn(context: ApiContext, session: Session, spawn: Spawn): void {
  insertMessage(session.id, "user", spawn.prompt);
  recordMessageEvent(session.id, incomingKindOf("user", undefined, "system"));
  const engine = context.sessionManager.getEngine(spawn.engineName);
  if (!engine) {
    updateSession(session.id, { status: "error", lastError: `Engine "${spawn.engineName}" not available` });
    return;
  }
  updateSession(session.id, { status: "running", lastActivity: new Date().toISOString() });
  session.status = "running";
  const queueKey = session.sessionKey || session.sourceRef || session.id;
  const queueItemId = enqueueQueueItem(session.id, queueKey, spawn.prompt);
  context.emit("queue:updated", { sessionId: session.id, sessionKey: queueKey });
  dispatchWebSessionRun(session, spawn.prompt, engine, context, { queueItemId });
}

/** The session a wake on the Todo reaches: the employee's live session linked
 *  to it, else their session that is working it without being linked. A session
 *  carries one Todo link, so one busy on another Todo that started this one by
 *  setting its status cannot be relinked: the message lands in it where it is,
 *  and no second session starts beside it. A linked session that only consults
 *  gives way to that working session, as it does to a linked one that works the
 *  Todo: the mention reaches the work. The org root has no such session. */
function existingSession(input: WakeOnTodoInput, employee: Employee | null): Session | undefined {
  const live = liveEmployeeSession(input.workItemId, employee?.name ?? ROOT_SESSION_SLOT);
  if (!employee) return live;
  const item = getWorkItem(input.workItemId);
  return (item ? executorOverConsult(item, employee.name, live)?.session : undefined) ?? live;
}

/** Why nobody may be woken on the Todo for `employee` (null: the org root), from a private board's rule (FR-070). */
export function wakeRefusal(workItemId: string, employee: string | null, by: Starter = NOBODY): string | undefined {
  const item = getWorkItem(workItemId);
  return item ? dispatchRefusal(initDb(), item, employee, by)?.message : undefined;
}

/** The wake delivered into a live session: silenced when the session detached from the Todo, so nothing reached it. */
function deliveredTo(session: Session, input: WakeOnTodoInput, started: boolean): WakeEmployeeResult {
  const outcome = deliverIntoSessionOutcome(session, input);
  const silenced = outcome === "detached" || outcome === "private";
  return { ok: true, session, started, ...(silenced ? { silenced: true as const } : {}) };
}

/** A wake into a session that is there: nothing where it detached from the sender, and no write where it is a chat a personal employee may not write into. */
function deliveredToLive(session: Session, input: WakeOnTodoInput, started: boolean): WakeEmployeeResult {
  if (input.silencedFor?.(session)) return { ok: true, session, started, silenced: true };
  const closed = personalSenderRefusal(initDb(), input.from, session);
  return closed ? { ok: false, error: closed } : deliveredTo(session, input, started);
}

function wakeOnTodo(context: ApiContext, input: WakeOnTodoInput, employee: Employee | null): WakeEmployeeResult {
  // A private board closes the Todo to whoever is not on it, live session or new one (FR-070).
  const barred = wakeRefusal(input.workItemId, employee?.name ?? null, input.by);
  return barred ? { ok: false, error: barred } : wakeAllowed(context, input, employee);
}

function wakeAllowed(context: ApiContext, input: WakeOnTodoInput, employee: Employee | null): WakeEmployeeResult {
  const slot = employee?.name ?? ROOT_SESSION_SLOT;
  // Delivering needs no engine: only a start is refused for want of one.
  const live = existingSession(input, employee);
  if (live) return deliveredToLive(live, input, false);
  const planned = planSpawn(context, input, employee);
  if (!planned.ok) return planned;
  const { spawn } = planned;
  const resolved = resolveEmployeeSession(input.workItemId, slot, () => createLinkedSession(context, input, employee, spawn));
  // Charged once the row is committed to this Todo, never for a start that was refused or lost to a live session.
  if (resolved.started) {
    chargeAccountStart(spawn.pin);
    startFirstTurn(context, resolved.session, spawn);
  }
  else return deliveredToLive(resolved.session, input, resolved.started);
  return { ok: true, ...resolved };
}

/** Wake `employee` on the Todo with `message`: delivered into their live
 *  session on it, or as the first turn of a new one. */
export function wakeEmployeeOnTodo(context: ApiContext, input: WakeEmployeeInput): WakeEmployeeResult {
  return wakeOnTodo(context, input, input.employee);
}

/** Wake the virtual org root on the Todo: into the root session already on it,
 *  or a new portal session linked to it. Only for a virtual root — an employee
 *  root is woken as the employee it is. */
export function wakeRootOnTodo(context: ApiContext, input: WakeOnTodoInput): WakeEmployeeResult {
  const item = getWorkItem(input.workItemId);
  // The root has no agent: on a dedicated department's Todo it reads and comments, and takes nothing on.
  const outsider = !!item && !mayAgentlessTakeOn(scopeDepartmentOfItem(item, getWorkItem));
  return wakeOnTodo(context, outsider ? { ...input, role: "consult" } : input, null);
}
