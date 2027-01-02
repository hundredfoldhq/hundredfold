/**
 * A delegation of a new Todo sent again with its key. The first one made the Todo; whether its start is still owed, and
 * which session it started, are read here for both delegation routes. The refusal of a replayed create sits here too.
 */

import type { ServerResponse } from "node:http";
import { getSession, listSessionsByWorkItem } from "../sessions/registry.js";
import { listWorkItemEvents } from "../work-items/event-log.js";
import { isExecutionAttempt, toWorkItemLinkRole } from "../work-items/link-role.js";
import { listWorkItemRuns } from "../work-items/runs.js";
import { getWorkItemBySourceRef, type WorkItem } from "../work-items/store.js";
import { json } from "./route-helpers.js";

/** The `sourceRef` a keyed delegation's new Todo is made under, so a retry finds it. */
export const keyedDelegationRef = (callerRef: string, keyDigest: string): string => `delegate:${callerRef}:idempotency:${keyDigest}`;

/** The Todo an earlier delegation with this key made, if this one names no Todo of its own and one did. */
export function keyedDelegationTodo(callerRef: string, keyDigest: string | undefined, namedTodo: unknown): WorkItem | undefined {
  if (!keyDigest || namedTodo !== undefined) return undefined;
  return getWorkItemBySourceRef("delegation", keyedDelegationRef(callerRef, keyDigest));
}

/**
 * The first session that worked the Todo. The record of links is read first: detaching a session clears its link, and the
 * record stays.
 */
export function firstExecutorOf(todoId: string): string | undefined {
  const recorded = listWorkItemEvents(todoId)
    .find((event) => event.kind === "session_linked" && toWorkItemLinkRole(event.detail?.role) === "execute")?.detail?.sessionId;
  if (typeof recorded === "string") return recorded;
  return listSessionsByWorkItem(todoId).filter(isExecutionAttempt).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]?.id;
}

/**
 * Whether the start of an earlier delegation is still owed: its Todo waits in the backlog, given to the same agent (or to
 * nobody, agent or person, for a bare engine), and no session was ever started to work it or worked it. A Todo somebody has
 * since closed, moved on or given away is not started again. A session busy on another Todo that worked this one has no
 * link here, only a run (todo-self-start.ts).
 */
export function startOwed(prior: WorkItem, employee: string | null): boolean {
  return prior.status === "backlog" && prior.assignee === employee && (employee !== null || prior.humanAssignee === null)
    && firstExecutorOf(prior.id) === undefined && listWorkItemRuns(prior.id).length === 0;
}

/** The session a replayed delegation names, as it stands now. */
export function executorStanding(todoId: string): { sessionId: string | null; status: string | null } {
  const sessionId = firstExecutorOf(todoId);
  return { sessionId: sessionId ?? null, status: (sessionId ? getSession(sessionId)?.status : undefined) ?? null };
}

/** The answer to a retry whose Todo its caller may no longer read: nothing of the Todo or its session. */
export function refuseUnreadableReplay(res: ServerResponse): void {
  json(res, { error: "the Todo of this idempotencyKey's delegation is no longer one you can read, so this request started nothing" }, 409);
}

/** The same for a keyed Todo create sent again. */
export function refuseUnreadableCreateReplay(res: ServerResponse): void {
  json(res, { error: "a Todo was already created with this idempotencyKey and you cannot read it, so this request created nothing" }, 409);
}

/**
 * Answers a retry that is to start nothing, and gives true. A Todo its caller may no longer read says nothing of itself;
 * one whose start is no longer owed is answered with what stands.
 */
export function answeredSpentRetry(res: ServerResponse, prior: WorkItem, employee: string | null, readable: boolean): boolean {
  if (!readable) {
    refuseUnreadableReplay(res);
    return true;
  }
  if (startOwed(prior, employee)) return false;
  json(res, { workItemId: prior.id, sessionId: null, employee: prior.assignee, status: null, todoStatus: prior.status, title: prior.title, replayed: true });
  return true;
}
