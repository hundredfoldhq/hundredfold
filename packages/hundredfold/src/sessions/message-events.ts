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

/** Write one event. Never throws. */
export function recordMessageEvent(sessionId: string, kind: MessageEventKind, atMs: number = Date.now(), database?: Database.Database): void {
  if (!KNOWN.has(kind)) return;
  try {
    (database ?? initDb()).prepare('INSERT INTO message_events (at_ms, session_id, kind) VALUES (?, ?, ?)').run(atMs, sessionId, kind);
  } catch (error) {
    logger.warn(`Could not record a ${kind} event for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The relays that carry another session's words: a message a session sent, and a child's reply or error. */
const FROM_ANOTHER_SESSION = new Set(['agent-relay', 'child-reply', 'child-error']);

/** Who wrote the text that reached an agent. A message an operator typed is `operator`, unless its writer says otherwise. */
export type MessageOrigin = 'operator' | 'agent' | 'system';

/**
 * The kind of a turn the gateway accepted for an agent. A `user` row is the operator's unless its writer said
 * otherwise; a `notification` is another session's words (a relay, a child's report) or the gateway's own.
 */
export function incomingKindOf(role: string, meta: JsonObject | undefined, origin: MessageOrigin | undefined): MessageKind {
  if (role === 'notification') return typeof meta?.kind === 'string' && FROM_ANOTHER_SESSION.has(meta.kind) ? 'agentToAgent' : 'systemToAgent';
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
