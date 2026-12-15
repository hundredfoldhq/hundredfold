import { isDispatcherStartedFor } from "../../gateway/work-item-authority.js";
import { getSession } from "../../sessions/registry.js";
import { delegatorsOf } from "../../work-items/employee-session-delegation.js";
import { getWorkItem } from "../../work-items/store.js";

/**
 * Plan call C31: a session the gateway started for a Todo reads and acts on that one Todo, whatever its board. That is
 * a Dispatcher on the Todo it was started on, and a session such a Dispatcher handed the Todo to, while each still
 * works it. No board is granted, so the Todo's parent, siblings and sub-tasks stay hidden.
 *
 * Only what the gateway writes when it starts or delegates a session counts: the Dispatcher's minted session key, and
 * the delegation record. A link a session can make for itself, and who spawned it, grant nothing.
 */
export function startedForTodo(sessionId: string, todoId: string): boolean {
  const session = getSession(sessionId);
  const item = session?.workItemId === todoId ? getWorkItem(todoId) : undefined;
  if (!session || !item) return false;
  if (isDispatcherStartedFor(session, item)) return true;
  return delegatorsOf(todoId, session.id).some((id) => {
    const delegator = getSession(id);
    return !!delegator && isDispatcherStartedFor(delegator, item);
  });
}
