import { joinNoteBehind, NOTE_UNRECORDED, type BehindBoth } from "../calendar/privacy/session-people.js";
import { noteBehindTodos } from "../notes/human/chat-people.js";
import { heldCreatorLabel } from "./held/annotation.js";
import { projectBrief } from "./project-brief.js";
import { dispatchRefusal, dispatcherRefusal } from "../calendar/privacy/dispatch-refusal.js";
import { BOARD_ONLY, employeeStanding, NOBODY, type Starter } from "../calendar/privacy/personal-employees.js";
import { privateBoardOfTodo } from "../calendar/privacy/readable.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { dispatchRequester, recordRequester } from "../calendar/privacy/requesters.js";
import { initDb } from "../shared/db.js";
import { createSession, getSession, insertMessage, listSessionsByWorkItem, updateSession } from "../sessions/registry.js";
import { incomingKindOf, recordMessageEvent } from "../sessions/message-events.js";
import { unlinkedExecutor } from "../work-items/unlinked-executor.js";
import { chargeAccountStart, metaWithAccountPick, pinAccountAtCreation, type AccountPin } from "../sessions/account-pin.js";
import { boostRouteAtCreation, type BoostRoute } from "../sessions/account-boost.js";
import { getModelRegistry } from "../shared/models.js";
import { todoHoldRefusal } from "../work-items/todo-hold.js";
import { startDateHold } from "../work-items/start-date.js";
import { enqueueQueueItem } from "../sessions/queue-item-registry.js";
import { getWorkItem, linkSession, STICKY_STATUSES, type WorkItem } from "../work-items/store.js";
import { actorSession } from "../work-items/origin.js";
import { transitionDerived } from "../work-items/transitions.js";
import { canMessageSession } from "../work-items/employee-sessions.js";
import { liveWorkItemClaim } from "../work-items/claims.js";
import { isExecutionAttempt } from "../work-items/link-role.js";
import { reconcileWorkItem } from "../work-items/reconcile.js";
import { resolveTodoDispatch } from "../work-items/dispatch-config.js";
import { logger } from "../shared/logger.js";
import type { Employee, Engine, HundredfoldConfig, Session } from "../shared/types.js";
import { orgRegistry } from "./org-registry.js";
import { preflightSystemEmployee } from "./system-employee-spawn.js";
import { TODO_DISPATCHER_NAME } from "./system-employees.js";
import { takeDispatchClaim, TODO_ALREADY_EXECUTING, type RouteTodoClaim } from "./todo-claim.js";
import { dispatchWebSessionRun } from "./web-session-dispatch.js";
import { wakeEmployeeOnTodo } from "./todo-employee-session.js";
import { storeMarked } from "./hand-over.js";
import { dispatchAssigneeMeta, todoDispatcherSessionKey } from "./work-item-authority.js";
import type { ApiContext } from "./api.js";

/**
 * Starting the built-in Todo Dispatcher on a Todo, as one act with two callers.
 *
 * `POST /api/work-items/:id/dispatch` used to hold this recipe inline. The
 * board walk needs to start the very same Dispatcher from a scheduled tick,
 * with no request or response in hand — and a second, subtly
 * different spawn is how one of them rots. So the recipe lives here, answers in
 * the route's own shapes (status code plus body), and the route is the thin
 * HTTP face over it. Caller authority and the sticky-status check stay with the
 * route: they are about WHO is asking, and the timer is the gateway itself.
 */

export interface TodoDispatchStarted {
  workItemId: string;
  sessionId: string;
  status: string;
  reused: boolean;
}

/** The refusal code for a Todo whose start date has not come yet. */
export const TODO_START_DATE_AHEAD = "TODO_START_DATE_AHEAD";
/** The refusal code for a Todo that is `done` or `cancelled`. */
export const TODO_NOT_DISPATCHABLE = "TODO_NOT_DISPATCHABLE";
/** The refusal code for a Todo whose assignee may not hold it (a hand edit left it outside the department rules). */
export const TODO_HOLD_REFUSED = "TODO_HOLD_REFUSED";

export type StartTodoDispatcherResult =
  | { ok: true; status: 200 | 201; body: TodoDispatchStarted }
  /** `gatewayWords`: the error is one of the gateway's own fixed sentences. One that does not say so is "not recorded". */
  | { ok: false; status: number; body: { error: string; workItemId?: string; sessionId?: string; code?: string }; gatewayWords?: true };

export type StartTodoDispatcherOptions = {
  /** Change signal for the Todo's projections; the route wires its own
   *  activity-block emitter, a non-HTTP caller may pass nothing. */
  emitProjectionEvent?: (workItemId: string, action: string) => void;
  /** A closing paragraph for the Dispatcher's prompt: what this start is for,
   *  when that should steer the routing (the board walk passes its reason and
   *  any engine it prefers). */
  promptSuffix?: string;
  /** The status the employee's brief names, where the start is about to move the Todo to it (a member's start from review or blocked): the brief is written before that move. */
  briefStatus?: string;
  /** Stamped on the Dispatcher's session, so the registry can say what started
   *  it (the board walk marks its own starts this way). */
  transportMeta?: Record<string, string>;
  /** The account the start is attributed to (the signed-in person who pressed Dispatch); a start nobody pressed leaves the Dispatcher unattributed. */
  userId?: string;
  /**
   * Who is behind the start, which only a person's own employees ask about (call C83): a Todo on a personal board, or one given
   * to a personal employee, starts that employee directly, and only for the person or one of their personal employees. A
   * start that says nothing (the board walk, a sweep) reaches none.
   */
  by?: Starter;
  /** The session whose words the start carries: its private marks go with them, to whichever chat is started or told (FR-078). */
  wordsOf?: string;
  /** Who asked for the start (`operator`, `session:<id>`, `board-walk`), recorded
   *  on the link's audit event so board hooks can tell, and loop-guard, a start
   *  a hook session made. */
  actor?: string;
  /** The session behind the start, when `actor` is not its own name (a board member's employee starts as its member): kept beside the actor on every event the start writes. */
  actorSessionId?: string;
  /** The chat whose words the brief carries (`promptSuffix`), for its note marks to go with them. Only a person's own employee is started with a chat's words. */
  marksFrom?: string;
} &
  /** Who is behind the start, as `session_people` keeps them (call C85): recorded with the session it starts. A start that says nothing leaves no row. */
  BehindBoth;

/** Everything a spawn needs, resolved and claimed, before a session exists. */
interface DispatcherPlan {
  claim: RouteTodoClaim;
  dispatcher: Employee;
  engineName: string;
  model: string | undefined;
  engine: Engine;
  prompt: string;
  /** The private boards the Dispatcher's chat is marked with for what the prompt says. */
  boards: string[];
  /** The operator's temporary boost, when it put this Dispatcher on its account: the session is pinned there instead of by the chains. */
  boost?: BoostRoute;
}

type PlanResult = { ok: true; plan: DispatcherPlan } | { ok: false; result: StartTodoDispatcherResult };

function failure(status: number, error: string): PlanResult {
  return { ok: false, result: { ok: false, status, body: { error } } };
}

const IN_FLIGHT: ReadonlySet<Session["status"]> = new Set(["running", "waiting"]);

/**
 * The execution already under way on this Todo, if there is one.
 *
 * Dispatch starts work; it never starts a second attempt beside the one that is
 * already running. Two shapes count as already running:
 *
 *   - an execution attempt in flight. A pickup path that claimed the Todo is
 *     refused by the claim as well, but cron links sessions without
 *     claiming, and the claim alone would let a Dispatcher in beside them;
 *   - an `executing` Todo whose newest attempt is its assignee's, idle between
 *     turns. That is a producer waiting on a review or a reply, not a dead one,
 *     and a fresh delegation would start the same work over in a second session.
 *     One that can no longer be messaged (stopped on purpose, errored, archived)
 *     is not waiting on anything: nothing can resume it, so Dispatch is the way
 *     to start the Todo again, as a delegation does.
 *
 * Earlier Dispatchers do not count: a Dispatcher routes and never executes, and
 * one that stopped after linking is the stranded state the button must be
 * able to restart. Nor does an attempt that failed, or an idle one whose
 * employee is no longer the assignee: a reassigned Todo is waiting for its new
 * owner to start, which is what Dispatch is for.
 *
 * A read, then a spawn: the claim stays the hard gate between racing pickups,
 * and this check only makes the common refusals happen at click time.
 */
export function existingExecution(item: WorkItem): { session: Session; idle: boolean } | undefined {
  const attempts = listSessionsByWorkItem(item.id)
    .filter((session) => isExecutionAttempt(session) && session.employee !== TODO_DISPATCHER_NAME);
  const live = attempts.find((session) => IN_FLIGHT.has(session.status));
  if (live) return { session: live, idle: false };
  const newest = attempts[0];
  if (item.status === "executing" && newest?.status === "idle" && canMessageSession(newest) && !!newest.employee && newest.employee === item.assignee) {
    return { session: newest, idle: true };
  }
  return unlinkedExecutor(item);
}

function alreadyExecuting(item: WorkItem, existing: { session: Session; idle: boolean }): StartTodoDispatcherResult {
  const who = existing.session.employee ?? "a chat session";
  const error = existing.idle
    ? `Todo ${item.id} is executing: ${who} is working it in session ${existing.session.id}, idle between turns. `
      + "Message that session to resume it rather than dispatching a second attempt, or reassign the Todo first if someone else should take it over."
    : `Todo ${item.id} is already being worked by ${who} in session ${existing.session.id}. `
      + "Dispatching would start a second attempt; message that session or stop it"
      // A chat's own reassignments are part of its work and do not release it; only somebody else's do.
      + (existing.session.employee
        ? ", or reassign the Todo if someone else should take it over."
        : ", or move the Todo out of executing. Reassigning it releases the chat's hold only when somebody other than that chat does it.");
  return { ok: false, status: 409, body: { error, code: TODO_ALREADY_EXECUTING, workItemId: item.id, sessionId: existing.session.id }, gatewayWords: true };
}

/** A Todo a board member's employee made says so: its words are that employee's, for its member, not the member's own. */
function madeBy(item: WorkItem): string[] {
  const label = heldCreatorLabel(initDb(), item);
  return label ? [`Made by: ${label}`] : [];
}

/** The Dispatcher's brief, and the private boards its chat is marked with for what the brief says of the project. */
export function dispatcherPrompt(item: WorkItem, prefix: string, suffix: string | undefined): { prompt: string; boards: string[] } {
  const project = projectBrief(item.id);
  const prompt = prefix + [
    `Dispatch Todo ${item.id}.`,
    `Title: ${item.title}`,
    `Status: ${item.status}`,
    `Assignee: ${item.assignee ?? "(none)"}`,
    ...madeBy(item),
    ...project.paragraphs,
    item.body ? `Body:\n${item.body}` : "Body: (none)",
    ...(suffix ? [suffix] : []),
  ].join("\n\n");
  return { prompt, boards: project.boards };
}

/**
 * The engine and model the Dispatcher starts on: the Todo's own override, else its own, else the operator's boost when one is on.
 * The override is a named engine, which the boost leaves where it is.
 */
function dispatcherStart(
  config: HundredfoldConfig, context: ApiContext, dispatcher: Employee, preamble: { engine?: string | null; model?: string | null },
): { engineName: string; model: string | undefined; boost?: BoostRoute } {
  const asked = { engineName: preamble.engine ?? dispatcher.engine, model: preamble.engine ? preamble.model ?? undefined : dispatcher.model };
  const registry = getModelRegistry(config);
  const boost = boostRouteAtCreation({
    config, employee: dispatcher, engine: asked.engineName, model: asked.model, named: Boolean(preamble.engine),
    claudeAvailable: context.sessionManager.getEngine("claude") !== undefined && registry.claude?.available === true, registry,
  });
  if (!boost) return asked;
  return { engineName: boost.engine, model: boost.moved ? boost.model : asked.model, boost };
}

/** Resolve preferences, take the claim, and preflight the engine — releasing
 *  the claim on every path that cannot go on to spawn. */
function planDispatcher(item: WorkItem, context: ApiContext, suffix: string | undefined): PlanResult {
  // The Todo's own dispatch preferences are resolved BEFORE the claim, so a
  // Todo whose skills have all been uninstalled fails without holding one.
  const dispatchPrefs = resolveTodoDispatch(item.id, context.getConfig(), TODO_DISPATCHER_NAME);
  if (!dispatchPrefs.ok) return failure(409, dispatchPrefs.error);

  const claimed = takeDispatchClaim(item.id);
  if (claimed.state === "reused") return { ok: false, result: { ok: true, status: 200, body: claimed.body } };
  if (claimed.state === "refused") return { ok: false, result: { ok: false, status: claimed.status, body: claimed.body, gatewayWords: true } };
  const claim = claimed.claim;

  const config = context.getConfig();
  const dispatcher = orgRegistry(config).get(TODO_DISPATCHER_NAME);
  if (!dispatcher?.system) {
    claim.release();
    return failure(500, "the built-in Todo Dispatcher is unavailable");
  }
  // The Todo's override beats the Dispatcher employee's own engine/model:
  // it exists to move a stuck Todo onto another engine, so it has to win.
  const { engineName, model, boost } = dispatcherStart(config, context, dispatcher, dispatchPrefs.preamble);
  const preflight = preflightSystemEmployee({
    employee: dispatcher, label: "Todo Dispatcher", settingLabel: "Dispatcher",
    engineName, globalMcp: config.mcp,
    getEngine: (name) => context.sessionManager.getEngine(name),
  });
  if (!preflight.ok) {
    claim.release();
    return failure(preflight.status, preflight.error);
  }
  const { prompt, boards } = dispatcherPrompt(item, dispatchPrefs.preamble.prefix, suffix);
  return {
    ok: true,
    plan: { claim, dispatcher, engineName, model, engine: preflight.engine, prompt, boards, ...(boost ? { boost } : {}) },
  };
}

function createDispatcherSession(item: WorkItem, plan: DispatcherPlan, context: ApiContext, opts: StartTodoDispatcherOptions): Session {
  const { transportMeta, userId, behind, noteBehind } = opts;
  // The brief quotes the Todo, so its writers are behind the Dispatcher.
  const quoting = joinNoteBehind(noteBehind ?? NOTE_UNRECORDED, noteBehindTodos(initDb(), [item.id]));
  const sessionKey = todoDispatcherSessionKey(item.id);
  const pin: AccountPin = plan.boost ?? pinAccountAtCreation({ config: context.getConfig(), employee: plan.dispatcher, engine: plan.engineName, model: plan.model });
  const session = storeMarked({ wordsOf: opts.wordsOf, boards: plan.boards }, () => createSession({
    // The assignee as pressed binds the Dispatcher, whatever happens to the Todo while it routes.
    transportMeta: metaWithAccountPick({ ...transportMeta, ...dispatchAssigneeMeta(item) }, pin),
    ...(pin.claudeConfigDir ? { claudeConfigDir: pin.claudeConfigDir } : {}),
    engine: plan.engineName,
    source: "web",
    sourceRef: sessionKey,
    connector: "web",
    sessionKey,
    replyContext: { source: "web" },
    userId,
    employee: plan.dispatcher.name,
    ...(behind ? { people: behind, noteBehind: quoting } : { noteBehind: quoting }),
    model: pin.model ?? plan.model,
    effortLevel: plan.boost?.moved ? undefined : plan.dispatcher.effortLevel,
    prompt: plan.prompt,
    title: `Dispatch ${item.id}`,
    portalName: context.getConfig().portal?.portalName,
  }), (made) => made.id);
  recordRequester(initDb(), session.id, dispatchRequester(item));
  chargeAccountStart(pin);
  return session;
}

function runDispatcherSession(item: WorkItem, session: Session, plan: DispatcherPlan, context: ApiContext): void {
  updateSession(session.id, { status: "running", lastActivity: new Date().toISOString() });
  session.status = "running";
  try {
    reconcileWorkItem(item.id);
  } catch (error) {
    logger.warn(`Todo Dispatcher ${session.id} reconcile failed: ${error instanceof Error ? error.message : error}`);
  }
  const queueKey = session.sessionKey || session.sourceRef || session.id;
  const queueItemId = enqueueQueueItem(session.id, queueKey, plan.prompt);
  context.emit("queue:updated", { sessionId: session.id, sessionKey: queueKey });
  dispatchWebSessionRun(session, plan.prompt, plan.engine, context, { queueItemId });
}

type DispatchRefusal = Extract<StartTodoDispatcherResult, { ok: false }>;

/** The refusals a start makes before it plans or spawns anything: a private board's rule (FR-070), an execution already under way, a holding a hand
 *  edit left outside the department rules (FR-015), and a start date still ahead. Every start comes through here
 *  (the button, the board walk), and the tree's `dispatch` answer reads the same checks. Restarts are not held by a date. */
export function preSpawnRefusal(item: WorkItem, now: number, by: Starter): DispatchRefusal | undefined {
  const barred = startRefusal(item, by);
  if (barred) return { ok: false, status: 409, body: { error: barred.message, code: barred.code, workItemId: item.id }, gatewayWords: true };
  const existing = existingExecution(item);
  if (existing) return alreadyExecuting(item, existing) as DispatchRefusal;
  const held = todoHoldRefusal(item);
  if (held) return { ok: false, status: 409, body: { error: held, code: TODO_HOLD_REFUSED, workItemId: item.id }, gatewayWords: true };
  const notYet = startDateHold(item, now);
  if (notYet) return { ok: false, status: 409, body: { error: notYet, code: TODO_START_DATE_AHEAD, workItemId: item.id }, gatewayWords: true };
  return undefined;
}

/**
 * Whether Dispatch starts a person's own employee, with no Todo Dispatcher between (call C83): the Dispatcher is the
 * company's, and a Todo on a personal board, or given to one of a person's employees, is not. An assignee that is in a
 * personal department without a row is held to the same path, which refuses it.
 */
function startsPersonalEmployee(item: WorkItem): boolean {
  const db = initDb();
  if (privateBoardOfTodo(db, item)?.personalOwner != null) return true;
  return !!item.assignee && item.assignee !== OPERATOR_ASSIGNEE && employeeStanding(db, item.assignee).kind !== "ordinary";
}

/**
 * Why a start now or later is refused for this Todo before anything is claimed, by the rule for what it would start: the
 * Todo Dispatcher's (a private board's, FR-070), or a person's own employee's (call C83).
 */
export function startRefusal(item: WorkItem, by: Starter): { code: string; message: string } | undefined {
  return startsPersonalEmployee(item) ? personalStartRefusal(item, by) : dispatcherRefusal(initDb(), item);
}

/** Why Dispatch may not start the employee a personal Todo would go to, or undefined. */
function personalStartRefusal(item: WorkItem, by: Starter): ReturnType<typeof dispatchRefusal> {
  const assignee = item.assignee && item.assignee !== OPERATOR_ASSIGNEE ? item.assignee : null;
  return dispatchRefusal(initDb(), item, assignee, by);
}

function personalPrompt(item: WorkItem, project: readonly string[], suffix: string | undefined, status: string = item.status): string {
  return [
    `Todo ${item.id} is yours to work on.`,
    `Title: ${item.title}`,
    `Status: ${status}`,
    ...madeBy(item),
    ...project,
    item.body ? `Body:\n${item.body}` : "Body: (none)",
    ...(suffix ? [suffix] : []),
  ].join("\n\n");
}

/** The wake that starts a person's own employee on the Todo. */
function personalWake(
  item: WorkItem, employee: Employee, project: ReturnType<typeof projectBrief>, opts: StartTodoDispatcherOptions,
): Parameters<typeof wakeEmployeeOnTodo>[1] {
  return {
    workItemId: item.id, employee, role: "execute", actor: opts.actor ?? "operator", ...actorSession(opts.actorSessionId), title: `Dispatch ${item.id}`,
    ...(opts.userId ? { userId: opts.userId } : {}), by: opts.by ?? NOBODY, ...(opts.behind ? { behind: opts.behind, noteBehind: opts.noteBehind } : { noteBehind: opts.noteBehind }),
    from: null, ...(opts.marksFrom ? { marksFrom: opts.marksFrom } : {}), ...(opts.wordsOf ? { wordsOf: opts.wordsOf } : {}),
    sourceAttempt: `dispatch:${item.id}:${Date.now()}`, deliveryKind: "dispatch", boards: project.boards,
    message: personalPrompt(item, project.paragraphs, opts.promptSuffix, opts.briefStatus), displayMessage: `Dispatch ${item.id}: ${item.title}`,
  };
}

/**
 * A live session of this Todo that Dispatch gave the work to becomes its executor, and the Todo shows as being worked: a session
 * woken by a mention is linked as a consultation, which leaves the Todo where it was and lets the next press send the work again.
 */
function becomeExecutor(item: WorkItem, session: Session, actor: string | undefined, actorSessionId: string | undefined): void {
  const linked = getSession(session.id);
  if (!linked) return;
  try {
    if (!isExecutionAttempt(linked)) linkSession(item.id, session.id, actor, "execute", { via: "dispatch", ...actorSession(actorSessionId) });
    if (getWorkItem(item.id)?.status === "backlog") transitionDerived(item.id, "executing", actor ?? "operator", { dispatch: true, ...actorSession(actorSessionId) });
  } catch (error) {
    logger.warn(`Dispatch of ${item.id} could not make ${session.id} its executor: ${error instanceof Error ? error.message : error}`);
  }
}

/** Start the person's own employee the Todo is assigned to, directly: the same claim and link as a Dispatcher start. */
function startPersonalEmployee(item: WorkItem, context: ApiContext, opts: StartTodoDispatcherOptions): StartTodoDispatcherResult {
  const employee = orgRegistry(context.getConfig()).get(item.assignee!);
  if (!employee) return { ok: false, status: 409, body: { error: `"${item.assignee}" is not in the roster`, workItemId: item.id } };
  const claimed = takeDispatchClaim(item.id);
  if (claimed.state === "reused") return { ok: true, status: 200, body: claimed.body };
  if (claimed.state === "refused") return { ok: false, status: claimed.status, body: claimed.body, gatewayWords: true };
  const project = projectBrief(item.id);
  let woke: ReturnType<typeof wakeEmployeeOnTodo>;
  try {
    woke = wakeEmployeeOnTodo(context, personalWake(item, employee, project, opts));
  } catch (error) {
    // A wake that could not be written started nothing: the next try is not refused for this one's claim.
    claimed.claim.release();
    throw error;
  }
  if (!woke.ok) {
    claimed.claim.release();
    return { ok: false, status: 409, body: { error: woke.error, workItemId: item.id } };
  }
  claimed.claim.bind(woke.session.id);
  // A session this Todo already had as a consultation (a mention woke it) becomes its executor: Dispatch gave it the work.
  becomeExecutor(item, woke.session, opts.actor, opts.actorSessionId);
  try {
    reconcileWorkItem(item.id);
  } catch (error) {
    logger.warn(`Dispatch of ${item.id} reconcile failed: ${error instanceof Error ? error.message : error}`);
  }
  opts.emitProjectionEvent?.(item.id, "dispatched");
  return { ok: true, status: 201, body: { workItemId: item.id, sessionId: woke.session.id, status: woke.session.status, reused: !woke.started } };
}

/** The refusal for a Todo that is `done` or `cancelled`; the route asks before it starts anything. */
export function stickyDispatchRefusal(item: WorkItem): string | undefined {
  return STICKY_STATUSES.has(item.status) ? `Todo ${item.id} is ${item.status} and cannot be dispatched` : undefined;
}

/** What the Todo page may offer: Dispatch, or why the server would refuse it. */
export type TodoDispatchVerdict =
  | { allowed: true }
  | { allowed: false; code: string; sessionId?: string; reason: string };

/**
 * Whether `POST /dispatch` would start a Dispatcher now, answered without starting or claiming anything: the sticky
 * status, then the refusals a start makes before it spawns, then the claim holder. The Dispatcher employee's own
 * preflight (its engine and installed skills) is configuration and answers at click time. A claim held by a
 * Dispatcher already is the idempotency receipt: Dispatch answers with it, so it is not a refusal.
 */
export function todoDispatchVerdict(item: WorkItem, now = Date.now()): TodoDispatchVerdict {
  const sticky = stickyDispatchRefusal(item);
  if (sticky) return { allowed: false, code: TODO_NOT_DISPATCHABLE, reason: sticky };
  const refusal = preSpawnRefusal(item, now, BOARD_ONLY);
  if (refusal) {
    return { allowed: false, code: refusal.body.code ?? TODO_ALREADY_EXECUTING, ...(refusal.body.sessionId ? { sessionId: refusal.body.sessionId } : {}), reason: refusal.body.error };
  }
  return claimRefusal(item, now) ?? { allowed: true };
}

/** The claim a start would be refused by: a live one held by anything but a Dispatcher, which is the idempotency receipt. */
function claimRefusal(item: WorkItem, now: number): TodoDispatchVerdict | undefined {
  const claim = liveWorkItemClaim(item.id, new Date(now));
  if (!claim || (claim.sessionId && getSession(claim.sessionId)?.employee === TODO_DISPATCHER_NAME)) return undefined;
  return {
    allowed: false, code: TODO_ALREADY_EXECUTING, ...(claim.sessionId ? { sessionId: claim.sessionId } : {}),
    reason: `Todo ${item.id} is already being worked by ${claim.sessionId ?? claim.owner}`,
  };
}

export function startTodoDispatcher(
  item: WorkItem,
  context: ApiContext,
  opts: StartTodoDispatcherOptions = {},
): StartTodoDispatcherResult {
  const refused = preSpawnRefusal(item, Date.now(), opts.by ?? NOBODY);
  if (refused) return refused;
  if (startsPersonalEmployee(item)) return startPersonalEmployee(item, context, opts);
  const planned = planDispatcher(item, context, opts.promptSuffix);
  if (!planned.ok) return planned.result;
  const { plan } = planned;

  let session: Session;
  try {
    session = createDispatcherSession(item, plan, context, opts);
  } catch (error) {
    // A session that could not be written started nothing: the next try is not refused for this one's claim.
    plan.claim.release();
    throw error;
  }
  insertMessage(session.id, "user", plan.prompt);
  recordMessageEvent(session.id, incomingKindOf("user", undefined, "system"));
  try {
    linkSession(item.id, session.id, opts.actor, "execute", { via: "dispatch" });
    plan.claim.bind(session.id);
  } catch (error) {
    plan.claim.release();
    return {
      ok: false,
      status: 500,
      body: { error: `Todo Dispatcher was not started because its session could not be linked: ${error instanceof Error ? error.message : String(error)}` },
    };
  }

  runDispatcherSession(item, session, plan, context);
  opts.emitProjectionEvent?.(item.id, "dispatched");
  return {
    ok: true,
    status: 201,
    body: { workItemId: item.id, sessionId: session.id, status: session.status, reused: false },
  };
}
