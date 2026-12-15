import type { Database as DatabaseType } from "better-sqlite3";
import { decisionsOfComments, decisionsTableExists, openDecisionOfTodo } from "./store.js";
import type { DecisionReader, DecisionWire } from "./types.js";
import { openWireOf, toWire } from "./wire.js";

/**
 * How other payloads carry a decision: a Todo comment that is a decision gains `decision`, and a Todo with one open
 * gains `openDecision`. Each is the same wire the decision's own routes return, computed for the reader. On an install
 * that never asked a decision there is no table, and these read nothing.
 */

export function withComments<T extends { id: string }>(db: DatabaseType, comments: readonly T[], reader: DecisionReader): Array<T & { decision?: DecisionWire }> {
  if (comments.length === 0 || !decisionsTableExists(db)) return comments as Array<T & { decision?: DecisionWire }>;
  const found = decisionsOfComments(db, comments.map((comment) => comment.id));
  if (found.size === 0) return comments as Array<T & { decision?: DecisionWire }>;
  return comments.map((comment) => {
    const row = found.get(comment.id);
    return row ? { ...comment, decision: toWire(db, row, reader) } : comment;
  });
}

export function openDecisionOf(db: DatabaseType, workItemId: string, reader: DecisionReader | (() => DecisionReader)): DecisionWire | undefined {
  if (!decisionsTableExists(db)) return undefined;
  const row = openDecisionOfTodo(db, workItemId);
  return row ? openWireOf(db, row, typeof reader === "function" ? reader() : reader) : undefined;
}
