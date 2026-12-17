import type { Database as DatabaseType } from "better-sqlite3";
import { getUserByEmail } from "../../accounts/users.js";
import { accountStandsForOperator, isActiveOwner, operatorMode } from "../operator-mode.js";
import { asPerson, type PersonInput } from "./request-person.js";
import { anotherAccountBehind, employeeStanding, personIsActiveOwner, sessionStanding } from "./personal-employees.js";
import { BEHIND_EMAIL_PREFIX, type Behind } from "./session-people.js";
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

/**
 * What a session started over the web acts for, by who the request is (call C79): the signed-in account, the operator
 * for the gateway's own token, and for a request with no account the operator until the operator's account is
 * confirmed and nobody after, which is no requester at all.
 */
export function startedRequesterOf(db: DatabaseType, input: PersonInput): Requester | undefined {
  const person = asPerson(input);
  if (person.kind === "account") return startedRequester(person.userId);
  if (person.kind === "none" && operatorMode(db).closed) return undefined;
  return startedRequester(undefined);
}

/** A connector message or connector voice call: connectors are the operator's. */
export const CONNECTOR_REQUESTER: Requester = { person: OPERATOR_ASSIGNEE, source: "connector", scopeBoard: null };

/**
 * What a session started over HTTP acts for: the calling session's person for a spawn or delegation, the signed-in
 * person for one a person starts in the app, and nobody for a caller that could not be identified.
 */
export function requesterFromCaller(
  db: DatabaseType, caller: CallerIdentity, person: () => PersonInput,
  /** The employee the new session is for. A person's own employee hands its person's standing to its own department's employees alone. */
  forEmployee?: string | null,
): Requester | undefined {
  if (caller.kind === "session") return startedForOutsiderRefusal(db, caller.callerId, forEmployee) ? undefined : inheritedRequester(db, caller.callerId);
  return caller.kind === "operator" ? startedRequesterOf(db, person()) : undefined;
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
  let person: string | undefined;
  if (user && isActiveOwner(db, user.id)) person = accountStandsForOperator(db, user.id) ? OPERATOR_ASSIGNEE : memberIdentity(user.id);
  else if (user) person = memberIdentity(user.id);
  // An email with no account stood for the operator, and stands for nobody once the operator's account is confirmed.
  else person = operatorMode(db).closed ? undefined : OPERATOR_ASSIGNEE;
  if (person === undefined) {
    db.prepare("DELETE FROM session_requesters WHERE session_id = ? AND source = 'connector'").run(sessionId);
    return;
  }
  db.prepare(`INSERT INTO session_requesters (session_id, person, source, scope_board, created_at) VALUES (?, ?, 'connector', NULL, ?)
    ON CONFLICT(session_id) DO UPDATE SET person = excluded.person`)
    .run(sessionId, person, new Date().toISOString());
}

/**
 * Whether a session a person's own employee starts for `forEmployee` acts for nobody (call C84, rule 5): handing out work
 * hands out no access, so what it starts for an employee outside its own department can't open its person's things by naming
 * them. An employee of the same personal department is its person's, and acts as they do.
 */
function startedForOutsiderRefusal(db: DatabaseType, parentSessionId: string, forEmployee: string | null | undefined): boolean {
  const parentEmployee = db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(parentSessionId) as string | null | undefined;
  const parent = sessionStanding(db, parentSessionId, parentEmployee);
  if (parent.kind !== "personal") return false;
  const child = employeeStanding(db, forEmployee);
  return child.kind !== "personal" || child.department !== parent.department;
}

/**
 * Who is behind a remote connector call, for `session_people` (call C85): the email it was verified by, which is resolved to the
 * account it names whenever it is read. An email with no account is `unknown` until one is made, and then it is that account,
 * and what the connector started carries the same token and moves with it.
 */
export function behindConnectorAccount(_db: DatabaseType, email: string): Behind {
  return [`${BEHIND_EMAIL_PREFIX}${email}`];
}

/**
 * Who a session acts for. One rule settles what a chat from a browser with no account acts for, since the row keeps its
 * own date and not where its access came from: every `started` or `inherited` row for `@operator` dated before the
 * operator's account was confirmed acts for nobody. Rows from a connector, a dispatch or a scheduler run stay as they
 * are, and a session made afterwards is judged then (call C79).
 */
export function requesterOf(db: DatabaseType, sessionId: string): Requester | undefined {
  const row = db.prepare("SELECT person, source, scope_board, created_at FROM session_requesters WHERE session_id = ?").get(sessionId) as
    { person: string; source: RequesterSource; scope_board: string | null; created_at: string } | undefined;
  if (!row) return undefined;
  if (row.person === OPERATOR_ASSIGNEE && (row.source === "started" || row.source === "inherited")) {
    const mode = operatorMode(db);
    if (mode.closed && row.created_at < mode.confirmedAt) return undefined;
  }
  // A chat another owner has written in no longer acts for this person on personal things (call C85, the gap the one-operator change left).
  if (personIsActiveOwner(db, row.person) && anotherAccountBehind(db, sessionId, row.person)) return undefined;
  return { person: row.person, source: row.source, scopeBoard: row.scope_board };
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
