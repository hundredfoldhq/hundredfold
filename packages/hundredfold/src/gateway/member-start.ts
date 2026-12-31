import type { Database as DatabaseType } from "better-sqlite3";
import { assertWritableTodo, NotMemberEditableError, NotVisibleError, RoleRefusedError, ROLE_REFUSAL } from "../accounts/member-access.js";
import { asNoteBehind } from "../calendar/privacy/session-people.js";
import type { StartTodoDispatcherOptions, StartTodoDispatcherResult } from "./todo-dispatch.js";
import { startTodoDispatcher, stickyDispatchRefusal, TODO_NOT_DISPATCHABLE } from "./todo-dispatch.js";
import { initDb } from "../shared/db.js";
import type { ApiContext } from "./api.js";
import type { WorkItem } from "../work-items/store.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { getWorkItem } from "../work-items/store.js";
import { transition, TransitionError } from "../work-items/transitions.js";
import { clearWorkItemRecovery } from "../work-items/recovery-rows.js";
import { markMemberStart } from "../work-items/event-log.js";
import { actorSession } from "../work-items/origin.js";
import { orgRegistry } from "./org-registry.js";
import { checkMemberTurn } from "../sessions/held/allowance-check.js";
import { modelOfTurn } from "../sessions/held/allowance-turn.js";
import { heldEngineRefusal } from "../sessions/held/turn-gate.js";
import type { HundredfoldConfig } from "../shared/types.js";

/** What a board member's hand asks of a start: who they are is the whole of who is behind it. */
export type MemberStart = (item: WorkItem, opts: Omit<StartTodoDispatcherOptions, "behind" | "userId"> & { userId: string }) => StartTodoDispatcherResult;

/** The refusal of a start, as the status and body it is answered with. */
export interface StartRefusal { status: number; body: { error: string; code?: string; workItemId?: string } }

/**
 * Why a member, or the employee acting for them, may not start the employee a Todo is given to, or undefined. Read where the
 * start is made: a Todo that is closed is not started, and neither is one in a tree that is not the member's own (an employee
 * lent from the company, or a session from when they were an owner, in it leaves it comment-only, as anywhere).
 */
export function memberStartRefusal(db: DatabaseType, userId: string, item: WorkItem): StartRefusal | undefined {
  const sticky = stickyDispatchRefusal(item);
  if (sticky) return { status: 409, body: { error: sticky, code: TODO_NOT_DISPATCHABLE, workItemId: item.id } };
  try {
    assertWritableTodo(db, userId, item.id);
    return undefined;
  } catch (err) {
    if (err instanceof NotVisibleError) return { status: 404, body: { error: "Not found" } };
    if (err instanceof RoleRefusedError) return { status: 403, body: { error: ROLE_REFUSAL } };
    if (err instanceof NotMemberEditableError) return { status: 403, body: { error: err.message, code: "todo_not_member_editable" } };
    throw err;
  }
}

/**
 * Why a member's own employee could not take the turn a start would give it, or undefined: their assistants off, no limit left, a model no longer
 * ticked, or an engine whose version is being checked or not available. Asked by every start of a Todo made for them, before the Todo is made, given
 * or moved: the member's Start, and a colleague of that employee who starts or delegates to it. Started all the same it would only turn the Todo blocked a
 * moment later, with the reason on that employee's chat and not where the start was made. The words are the ones a chat says.
 */
export function ownEmployeeRefusal(db: DatabaseType, config: HundredfoldConfig, person: string, assignee: string): StartRefusal | undefined {
  const employee = orgRegistry(config).get(assignee);
  if (!employee) return undefined;
  const verdict = checkMemberTurn(db, config, {
    person, toolset: "held-chat", engine: employee.engine, model: modelOfTurn(config, { engine: employee.engine, model: employee.model ?? null }, {}),
  });
  if (!verdict.ok) return { status: 409, body: { error: verdict.message, code: verdict.reason } };
  // A held turn is made from the employee's four fields only, so what its file says of a remote host is not asked about.
  const unavailable = heldEngineRefusal(employee.engine, undefined, config);
  return unavailable ? { status: 409, body: { error: unavailable, code: "engine_unavailable" } } : undefined;
}

/**
 * The gateway's own start, for a member who pressed Start on a Todo of their personal board (call C94). The member route has judged
 * who may be reached; what is behind the session this starts is the member alone, written here and not taken from the route.
 */
export const memberStart = (context: ApiContext): MemberStart => (item, opts) => {
  const refused = memberStartRefusal(initDb(), opts.userId, item);
  if (refused) return { ok: false, status: refused.status, body: refused.body };
  return startPuttingInProgress(item, context, { ...opts, behind: [memberIdentity(opts.userId)], noteBehind: asNoteBehind([memberIdentity(opts.userId)]) });
};

/**
 * The start of a member's employee, by the member's hand or by a colleague of that employee acting for them (the held start and delegation): the start,
 * the line in the brief that names the status it makes, and, when the Todo was in review or blocked, the move to In progress with its mark. A refused
 * start moves nothing. The one place all three go through; `behind` and the actor are what each caller passes.
 */
export function startPuttingInProgress(item: WorkItem, context: ApiContext, opts: StartTodoDispatcherOptions): StartTodoDispatcherResult {
  const moves = item.status === "in_review" || item.status === "blocked";
  // The brief is written before the move, so it is told the status the start is about to make.
  const started = startTodoDispatcher(item, context, { ...opts, ...(moves ? { briefStatus: "executing" } : {}) });
  if (started.ok && moves) putInProgress(item.id, opts.actor ?? "gateway", item.status, opts.actorSessionId);
  return started;
}

/**
 * A start that sent the work (or found it running) puts a Todo that was in review, or blocked, in progress: the start itself moves only a backlog one, so
 * the employee would work on a Todo that still reads finished, and the refusals for one in progress would not hold for it. The move is marked
 * `memberStart`: not a review bounce (no round is counted, and a run that fails after it blocks the Todo), and, as the operator's resume is, the
 * decision that answers whatever the runs before it left, so the recovery row goes with it. The mark is no evidence floor: the run this start
 * made is older than the move, and a floor would hide it.
 */
function putInProgress(id: string, actor: string, was: string, actorSessionId: string | undefined): void {
  clearWorkItemRecovery(id);
  const now = getWorkItem(id)?.status;
  if (now === was) {
    try {
      transition(id, "executing", actor, { detail: { memberStart: true, ...actorSession(actorSessionId) } });
    } catch (err) {
      if (!(err instanceof TransitionError)) throw err;
    }
    return;
  }
  // The reconciler moved it already, seeing the run: that move is the one to mark. Any other status is somebody else's decision and is left alone.
  if (now === "executing") markMemberStart(id);
}
