import type { Database as DatabaseType } from "better-sqlite3";
import { getUserByEmail } from "../../accounts/users.js";
import type { CallerIdentity } from "../../gateway/session-comm-guards.js";
import { boardOfTodo } from "../../work-items/board-of.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { WorkItem } from "../../work-items/store.js";

/**
 * Who a session acts for (research R15). A session records its requester once, when it starts, and a later write never
 * widens it. Cron, hook and board-walk sessions record none, so they act for nobody.
 */

export type RequesterSource = "started" | "connector" | "inherited" | "dispatch" | "calendar_run";

export interface Requester {
  /** `@operator` or `user:<id>`. */
  person: string;
  source: RequesterSource;
  /** Null for the person's full access; a board slug when the session acts for them on that board only. */
  scopeBoard: string | null;
}

/** A session a person started in the web app: the signed-in account, else the operator. */
export function startedRequester(accountUserId: string | undefined): Requester {
  return { person: accountUserId ? memberIdentity(accountUserId) : OPERATOR_ASSIGNEE, source: "started", scopeBoard: null };
}

/** A connector message or connector voice call: connectors are the operator's. */
export const CONNECTOR_REQUESTER: Requester = { person: OPERATOR_ASSIGNEE, source: "connector", scopeBoard: null };

/**
 * What a session started over HTTP acts for: the calling session's person for a spawn or delegation, the signed-in
 * person for one a person starts in the app, and nobody for a caller that could not be identified.
 */
export function requesterFromCaller(db: DatabaseType, caller: CallerIdentity, accountUserId: () => string | undefined): Requester | undefined {
  if (caller.kind === "session") return inheritedRequester(db, caller.callerId);
  return caller.kind === "operator" ? startedRequester(accountUserId()) : undefined;
}

/**
 * A session dispatched on a Todo acts for its human assignee on that Todo's board only. With no person, or on the
 * company board (which is never private), it acts for nobody.
 */
export function dispatchRequester(item: Pick<WorkItem, "id" | "rootId" | "department" | "humanAssignee">): Requester | undefined {
  const board = boardOfTodo(item);
  return item.humanAssignee && board ? { person: item.humanAssignee, source: "dispatch", scopeBoard: board } : undefined;
}

/**
 * A remote MCP call is verified by email, so it acts for the account behind it (plan call C32): the operator for an
 * instance owner or an email with no account. Unlike any other requester it is set on every call, since the account can
 * be created, demoted or disabled after the connector's session was.
 */
export function recordRemoteConnectorRequester(db: DatabaseType, sessionId: string, email: string): void {
  const user = getUserByEmail(db, email);
  const operator = !user || (user.instanceRole === "owner" && user.status === "active");
  db.prepare(`INSERT INTO session_requesters (session_id, person, source, scope_board, created_at) VALUES (?, ?, 'connector', NULL, ?)
    ON CONFLICT(session_id) DO UPDATE SET person = excluded.person`)
    .run(sessionId, operator ? OPERATOR_ASSIGNEE : memberIdentity(user.id), new Date().toISOString());
}

export function requesterOf(db: DatabaseType, sessionId: string): Requester | undefined {
  const row = db.prepare("SELECT person, source, scope_board FROM session_requesters WHERE session_id = ?").get(sessionId) as
    { person: string; source: RequesterSource; scope_board: string | null } | undefined;
  return row ? { person: row.person, source: row.source, scopeBoard: row.scope_board } : undefined;
}

/** Record who a session acts for; a session that already has a requester keeps it. */
export function recordRequester(db: DatabaseType, sessionId: string, requester: Requester | undefined): void {
  if (!requester) return;
  db.prepare("INSERT OR IGNORE INTO session_requesters (session_id, person, source, scope_board, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(sessionId, requester.person, requester.source, requester.scopeBoard, new Date().toISOString());
}

/** What a session spawned or delegated by `parentSessionId` acts for: the same person, with the same scope. */
export function inheritedRequester(db: DatabaseType, parentSessionId: string): Requester | undefined {
  const parent = requesterOf(db, parentSessionId);
  return parent ? { ...parent, source: "inherited" } : undefined;
}
