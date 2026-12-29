import { isDispatcherStartedFor } from "../../gateway/work-item-authority.js";
import { workItemActor } from "../../gateway/work-item-arming.js";
import { getSession } from "../../sessions/registry.js";
import { delegationActorsTo } from "../../work-items/event-log.js";
import { getWorkItem, type WorkItem } from "../../work-items/store.js";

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

const SESSION_ACTOR = "session:";

/**
 * Plan call C36: whether the gateway started a session for this one Todo, which lets it write that Todo's schedule
 * whoever's calendar it is on: the Todo Dispatcher, the session that Dispatcher handed the Todo to, or one a person
 * handed it to themselves. Read from the gateway's own records, as above, and only while the session is on the Todo.
 * A session handed the Todo by any other session is not one, or any session could start a helper to get past the rule.
 */
export function worksOnlyFor(sessionId: string, item: WorkItem): boolean {
  if (getSession(sessionId)?.workItemId !== item.id) return false;
  return startedForTodo(sessionId, item.id)
    || delegationActorsTo(item.id, sessionId).some((actor) => actor === workItemActor({ kind: "operator" }) || isItsDispatcher(actor, item));
}

function isItsDispatcher(actor: string, item: WorkItem): boolean {
  const session = actor.startsWith(SESSION_ACTOR) ? getSession(actor.slice(SESSION_ACTOR.length)) : undefined;
  return !!session && isDispatcherStartedFor(session, item);
}
