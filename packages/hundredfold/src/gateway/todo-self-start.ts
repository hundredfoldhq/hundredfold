import { logger } from "../shared/logger.js";
import type { Session } from "../shared/types.js";
import { getSession } from "../sessions/registry.js";
import { isHookConsultation, toWorkItemLinkRole } from "../work-items/link-role.js";
import { openWorkItemRun } from "../work-items/runs.js";
import { getWorkItem, linkSession, STICKY_STATUSES, type WorkItem } from "../work-items/store.js";
import type { WorkItemCaller } from "./work-item-arming.js";

/**
 * A session starting a Todo of its own employee's, with no dispatch.
 *
 * The dispatch and delegation paths link the session they start and open its
 * run before the turn runs. A session that creates a Todo, assigns it to its
 * own employee and moves it to `executing` goes through none of them, so the
 * Todo read as executing with nobody on it: no linked session, no run, and
 * nothing for Dispatch or recovery to see as its live attempt. This gives that
 * path the same link and run.
 *
 * A session the assignee was consulted through (a mention's `consult` link) that
 * starts the Todo is relinked as its executor; a review link is never changed,
 * and records no run.
 *
 * Only the assignee's own session is linked; moving or assigning a Todo that
 * belongs to somebody else links nobody. A session already executing another
 * Todo that is still open keeps that link — a session carries one Todo, and
 * taking it would orphan the other one's attempt; it is still recorded as a run
 * of this one, so the Todo reads as worked and Dispatch refuses to start a second
 * session beside it. A link to a Todo that has
 * been handed to review or closed is the producer's finished attempt, and its
 * run stays on that Todo's ledger, so the session moves on to the new one.
 *
 * The link is marked self-started, and it holds while the Todo is worked: a
 * chat keeps running turns after its Todo is put down, so the move back to the
 * backlog releases it (`releaseSelfStartedLinks`) rather than letting the next
 * turn pull the Todo back to `executing`.
 *
 * Callers make this call only for a move that actually started the Todo or
 * actually gave it to the caller's employee. A repeated no-op call from another
 * session of the same employee must not pull that session onto the Todo.
 *
 * Returns the Todo as it stands afterwards: a link bumps its version, and the
 * caller hands that version back to the agent for its next write.
 */
export function linkSelfStartedTodo(caller: WorkItemCaller, item: WorkItem, actor: string): WorkItem {
  if (caller.kind !== "session" || item.status !== "executing") return item;
  const session = getSession(caller.callerId);
  if (!session || !isAssigneeExecutor(session, item)) return item;
  try {
    if (mayLinkAsExecutor(session, item)) linkSession(item.id, session.id, actor, "execute", { selfStarted: true });
    // The run is recorded either way: a session kept on another Todo is still
    // the one working this Todo, and the ledger is where Dispatch looks for it.
    openWorkItemRun({ workItemId: item.id, sessionId: session.id });
  } catch (error) {
    logger.warn(`Todo ${item.id}: recording self-started session ${session.id} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return getWorkItem(item.id) ?? item;
}

/** The assignee's own session, and not a reviewer: a review link is the
 *  reviewer's, stays so, and records no attempt. */
function isAssigneeExecutor(session: Session, item: WorkItem): boolean {
  if (!session.employee || session.employee !== item.assignee) return false;
  return !(session.workItemId === item.id && toWorkItemLinkRole(session.workItemRole) === "review");
}

function mayLinkAsExecutor(session: Session, item: WorkItem): boolean {
  // Already on this Todo (a review link never reaches here): a mention's consult
  // link was a consultation only until the assignee's own session started the
  // Todo, and from then on that session is the one working it, so it becomes the
  // execution attempt. Left as a consultation it would not count as running, and
  // the quiet watch would report the Todo as stalled.
  if (session.workItemId === item.id || !session.workItemId) return true;
  // A board hook's link to the Todo it fired for is a record, not an attempt: it does not hold the session there.
  if (isHookConsultation(session)) return true;
  const current = getWorkItem(session.workItemId);
  if (!current || current.status === "in_review" || STICKY_STATUSES.has(current.status)) return true;
  logger.info(`Todo ${item.id}: session ${session.id} stays linked to ${current.id} (${current.status}); not relinked`);
  return false;
}
