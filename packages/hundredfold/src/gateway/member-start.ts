import type { Database as DatabaseType } from "better-sqlite3";
import { assertWritableTodo, NotMemberEditableError, NotVisibleError, RoleRefusedError, ROLE_REFUSAL } from "../accounts/member-access.js";
import type { StartTodoDispatcherOptions, StartTodoDispatcherResult } from "./todo-dispatch.js";
import { startTodoDispatcher, stickyDispatchRefusal, TODO_NOT_DISPATCHABLE } from "./todo-dispatch.js";
import { initDb } from "../shared/db.js";
import type { ApiContext } from "./api.js";
import type { WorkItem } from "../work-items/store.js";
import { memberIdentity } from "../work-items/member-identity.js";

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
  return startTodoDispatcher(item, context, { ...opts, behind: [memberIdentity(opts.userId)] });
};
