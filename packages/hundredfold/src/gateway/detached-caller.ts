import type { ServerResponse } from "node:http";
import { json } from "./route-helpers.js";
import { openTodoDetachmentByAncestor } from "../work-items/todo-detachments.js";
import { SESSION_DETACHED_FROM_TODO } from "../work-items/todo-detachments-schema.js";

/**
 * Gate T5 (FR-007): a session the operator detached from a Todo, or from any Todo above it, no longer acts on it.
 * Answers 403 `SESSION_DETACHED_FROM_TODO` and returns true when `caller` is such a session. Comments are not
 * gated: a detached session may still say what it knows. The operator is never refused.
 */
/** Whether the calling session was detached from this Todo, or from one above it. */
export const isDetachedCaller = (caller: { kind: string; callerId?: string }, workItemId: string): boolean =>
  caller.kind === "session" && !!caller.callerId && openTodoDetachmentByAncestor(caller.callerId, workItemId) !== undefined;

export function refuseDetachedCaller(res: ServerResponse, caller: { kind: string; callerId?: string }, workItemId: string): boolean {
  if (caller.kind !== "session" || !caller.callerId) return false;
  const detachment = openTodoDetachmentByAncestor(caller.callerId, workItemId);
  if (!detachment) return false;
  json(res, {
    error: `this session is detached from Todo ${detachment.workItemId}, so it can no longer change Todo ${workItemId}. `
      + "Leave a comment instead, or ask the operator to re-attach it.",
    code: SESSION_DETACHED_FROM_TODO,
    workItemId: detachment.workItemId,
  }, 403);
  return true;
}
