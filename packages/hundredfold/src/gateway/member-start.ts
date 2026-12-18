import type { Database as DatabaseType } from "better-sqlite3";
import { assertWritableTodo, NotMemberEditableError, NotVisibleError, RoleRefusedError, ROLE_REFUSAL } from "../accounts/member-access.js";
import type { StartTodoDispatcherOptions, StartTodoDispatcherResult } from "./todo-dispatch.js";
import { startTodoDispatcher, stickyDispatchRefusal, TODO_NOT_DISPATCHABLE } from "./todo-dispatch.js";
import { initDb } from "../shared/db.js";
import type { ApiContext } from "./api.js";
import type { WorkItem } from "../work-items/store.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { getWorkItem } from "../work-items/store.js";
import { transition, TransitionError } from "../work-items/transitions.js";
import { clearWorkItemRecovery } from "../work-items/recovery-rows.js";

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
 * The gateway's own start, for a member who pressed Start on a Todo of their personal board (call C94). The member route has judged
 * who may be reached; what is behind the session this starts is the member alone, written here and not taken from the route.
 */
export const memberStart = (context: ApiContext): MemberStart => (item, opts) => {
  const refused = memberStartRefusal(initDb(), opts.userId, item);
  if (refused) return { ok: false, status: refused.status, body: refused.body };
  const moves = item.status === "in_review" || item.status === "blocked";
  // The brief prints the status from before the move, so it is told here what the start makes of it.
  const note = moves ? `${opts.promptSuffix ? `${opts.promptSuffix}\n\n` : ""}Its status was ${item.status === "in_review" ? "In review" : "Blocked"} and is now In progress: it is yours to work on again.` : opts.promptSuffix;
  const started = startTodoDispatcher(item, context, { ...opts, ...(note ? { promptSuffix: note } : {}), behind: [memberIdentity(opts.userId)] });
  if (started.ok && moves) putInProgress(item.id, memberIdentity(opts.userId));
  return started;
};

/**
 * A start that sent the work (or found it running) puts a Todo that was in review, or blocked, in progress: the start itself moves only a backlog one, so
 * the employee would work on a Todo that still reads finished, and the refusals for one in progress would not hold for it. It is the member's own decision
 * about where the Todo belongs, so it is marked as theirs and answers whatever the earlier run left; it is not a review bounce, which counts a round.
 */
function putInProgress(id: string, actor: string): void {
  if (!["in_review", "blocked"].includes(getWorkItem(id)?.status ?? "")) return;
  try {
    transition(id, "executing", actor, { detail: { memberMove: true } });
    clearWorkItemRecovery(id);
  } catch (err) {
    if (!(err instanceof TransitionError)) throw err;
  }
}
