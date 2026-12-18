import type { Database as DatabaseType } from "better-sqlite3";
import { assertWritableTodo, NotMemberEditableError, NotVisibleError, RoleRefusedError, ROLE_REFUSAL } from "../accounts/member-access.js";
import type { StartTodoDispatcherOptions, StartTodoDispatcherResult } from "./todo-dispatch.js";
import { startTodoDispatcher, stickyDispatchRefusal, TODO_NOT_DISPATCHABLE } from "./todo-dispatch.js";
import { initDb } from "../shared/db.js";
import { checkMemberTurn } from "../sessions/held/allowance-check.js";
import { modelOfTurn } from "../sessions/held/allowance-turn.js";
import { heldEngineRefusal } from "../sessions/held/turn-gate.js";
import { orgRegistry } from "./org-registry.js";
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
  // Asked before the Todo moves, as a chat is asked before it is made: a member has no way to read the session a start makes, so one that
  // would only fail there (their assistants off, at the limit, the engine being checked or not available) is told so here and the Todo stays where it was.
  const turnRefused = memberTurnRefusal(context, opts.userId, item);
  if (turnRefused) return { ok: false, status: 409, body: turnRefused };
  return startTodoDispatcher(item, context, { ...opts, behind: [memberIdentity(opts.userId)] });
};

/** Why the employee a Todo is given to could not take a turn now, as the answer to the start, or undefined. */
function memberTurnRefusal(context: ApiContext, userId: string, item: WorkItem): { error: string; code: string; workItemId: string } | undefined {
  const config = context.getConfig();
  const employee = item.assignee ? orgRegistry(config).get(item.assignee) : undefined;
  if (!employee) return undefined;
  const verdict = checkMemberTurn(initDb(), config, { person: memberIdentity(userId), toolset: "held-chat", engine: employee.engine, model: modelOfTurn(config, { engine: employee.engine, model: employee.model ?? null }, {}) });
  if (!verdict.ok) return { error: verdict.message, code: verdict.reason, workItemId: item.id };
  // A held turn is made from the employee's four fields only, so what its file says of a remote host is not asked about here, as it is not by the turn.
  const unavailable = heldEngineRefusal(employee.engine, undefined, config);
  return unavailable ? { error: unavailable, code: "engine_unavailable", workItemId: item.id } : undefined;
}
