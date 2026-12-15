import type { WorkItem } from "../work-items/store.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { authorizeAssignOverSubTasks, authorizeWorkItemOwnerManagerOrRoot } from "./work-item-authority.js";
import type { WorkItemCaller } from "./work-item-arming.js";

/** Who may start the Todo Dispatcher on a Todo, as a verdict: the operator always may; a session needs standing over the
 *  Todo (its owner, an ancestor's owner, a manager or the root), and, with no employee assignee to bind the Dispatcher to,
 *  standing over the open sub-tasks too, since the Dispatcher chooses who takes the Todo and hands on the presser's
 *  standing. The Dispatch route asks it when pressed, and the scheduled-dispatch ticker asks it again when the time comes. */
export function authorizeDispatch(caller: WorkItemCaller, item: WorkItem): { ok: true } | { ok: false; status: 403; error: string } {
  if (caller.kind !== "session") return { ok: true };
  const authorized = authorizeWorkItemOwnerManagerOrRoot(caller, item, "dispatch");
  if (!authorized.ok) return authorized;
  // Refuse now, not after the Dispatcher has run; the Dispatcher's delegation checks again, since the Todo can move first.
  if (!item.assignee || item.assignee === OPERATOR_ASSIGNEE) return authorizeAssignOverSubTasks(caller, item, "dispatch");
  return { ok: true };
}
