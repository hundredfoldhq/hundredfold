import { isDispatcherStartedFor } from "../../gateway/work-item-authority.js";
import { getSession } from "../../sessions/registry.js";
import { reportsToNow } from "../../work-items/employee-session-delegation.js";
import { getWorkItem } from "../../work-items/store.js";

/**
 * Plan call C31: a session the gateway started for a Todo reads and acts on that one Todo, whatever its board. That is
 * a Dispatcher on the Todo it was started on, and a session such a Dispatcher handed the Todo to, while each still
 * works it. No board is granted, so the Todo's parent, siblings and sub-tasks stay hidden.
 */
export function startedForTodo(sessionId: string, todoId: string): boolean {
  const session = getSession(sessionId);
  const item = session?.workItemId === todoId ? getWorkItem(todoId) : undefined;
  if (!session || !item) return false;
  if (isDispatcherStartedFor(session, item)) return true;
  return [session.parentSessionId, ...reportsToNow(session.id)].some((id) => {
    const delegator = id ? getSession(id) : undefined;
    return !!delegator && isDispatcherStartedFor(delegator, item);
  });
}
