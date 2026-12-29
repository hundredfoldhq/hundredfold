import type Database from 'better-sqlite3';
import { initDb } from '../shared/db.js';
import { logger } from '../shared/logger.js';
import { MESSAGE_KINDS, PROBLEM_KINDS, type MessageKind, type ProblemKind } from '../shared/usage-analytics-wire.js';
import type { JsonObject } from '../shared/types.js';
import { getSession } from './registry.js';
import { reportsToASession } from '../work-items/employee-session-delegation.js';

export { migrateMessageEvents } from './message-events-schema.js';

export type MessageEventKind = MessageKind | ProblemKind;

const KNOWN = new Set<string>([...MESSAGE_KINDS, ...PROBLEM_KINDS]);

/** Write one event; nothing without a kind (a message counted elsewhere). Never throws. */
export function recordMessageEvent(sessionId: string, kind: MessageEventKind | undefined, atMs: number = Date.now(), database?: Database.Database): void {
  if (!kind || !KNOWN.has(kind)) return;
  try {
    (database ?? initDb()).prepare('INSERT INTO message_events (at_ms, session_id, kind) VALUES (?, ?, ?)').run(atMs, sessionId, kind);
  } catch (error) {
    logger.warn(`Could not record a ${kind} event for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * A child's report brings its parent the reply (or the failure) already written down in the child's own session, so its
 * arrival is the same message a second time and is not counted.
 */
const COUNTED_IN_THE_CHILD = new Set(['child-reply', 'child-error']);

/** Who wrote the text that reached an agent. A message an operator typed is `operator`, unless its writer says otherwise. */
export type MessageOrigin = 'operator' | 'agent' | 'system';

/**
 * The kind of a turn the gateway accepted for an agent. A `user` row is the operator's unless its writer said
 * otherwise; a `notification` is a message another session sent, a child's report (no kind: see above) or the gateway's own.
 */
export function incomingKindOf(role: string, meta: JsonObject | undefined, origin: MessageOrigin | undefined): MessageKind | undefined {
  if (role === 'notification') {
    if (typeof meta?.kind === 'string' && COUNTED_IN_THE_CHILD.has(meta.kind)) return undefined;
    return meta?.kind === 'agent-relay' ? 'agentToAgent' : 'systemToAgent';
  }
  return origin === 'agent' ? 'agentToAgent' : origin === 'system' ? 'systemToAgent' : 'operatorToAgent';
}

/** A reply is addressed to the operator unless the session reports to another session. */
export function replyKindOf(reportsToASession: boolean): MessageKind {
  return reportsToASession ? 'agentToAgent' : 'agentToOperator';
}

/** Record an agent's reply in a session, to whoever the session reports to. A session that cannot be found writes nothing. */
export function recordReply(sessionId: string): void {
  const session = getSession(sessionId);
  if (!session) return;
  let reports = false;
  try {
    reports = reportsToASession(session);
  } catch {
    // The kind is a guess only when the lookup fails; the reply still counts.
  }
  recordMessageEvent(sessionId, replyKindOf(reports));
}
