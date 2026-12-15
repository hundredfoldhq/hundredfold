import { isDispatcherStartedFor } from "../../gateway/work-item-authority.js";
import { getSession } from "../../sessions/registry.js";
import { getWorkItem } from "../../work-items/store.js";

/**
 * Plan call C31: a Todo Dispatcher the gateway started for a Todo reads and acts on that one Todo while it still works
 * it, whatever its board. No board is granted, so the Todo's parent, siblings and sub-tasks stay hidden. The session it
 * hands the Todo to reads through its own board membership: a private board takes no other (FR-070).
 *
 * Only what the gateway writes when it starts a session counts: the Dispatcher's minted session key. A link a session
 * can make for itself, and who spawned it, grant nothing.
 */
export function startedForTodo(sessionId: string, todoId: string): boolean {
  const session = getSession(sessionId);
  const item = session?.workItemId === todoId ? getWorkItem(todoId) : undefined;
  return !!session && !!item && isDispatcherStartedFor(session, item);
}
