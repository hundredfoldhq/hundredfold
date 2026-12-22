import type { Database as DatabaseType } from "better-sqlite3";
import { humanTagOf } from "./blocker-addressee.js";
import { MEMBER_PREFIX } from "./member-identity.js";
import { parseMentions } from "./mentions.js";
import { OPERATOR_ASSIGNEE } from "./operator-assignee.js";

/**
 * An unanswered operator tag: what puts a blocked Todo in the operator's queue whoever holds it.
 *
 * It is a live comment by an employee or a board member that mentions `@operator` as `parseMentions` reads it (the
 * reading the move to `blocked` is judged by, so a quoted tag is none), with no live comment from the operator after it
 * and no status move by the operator after it. The gateway's own `system` notices are nobody tagging anybody: several
 * quote other people's words, a child's blocker included.
 */

/** `@operator` as a mention slug. Asked for when used: this module is loaded inside an import cycle with the store. */
const operatorSlug = (): string => humanTagOf(OPERATOR_ASSIGNEE).slice(1);

/** The SQL function that asks a comment body whether it tags the operator. */
const TAGS_OPERATOR = "comment_tags_operator";

const registered = new WeakSet<DatabaseType>();

function register(db: DatabaseType): void {
  if (registered.has(db)) return;
  db.function(TAGS_OPERATOR, { deterministic: true }, (body) => (parseMentions(String(body)).includes(operatorSlug()) ? 1 : 0));
  registered.add(db);
}

/**
 * SQL: the Todo named by `row` (the table or alias under test) holds an unanswered operator tag. Comments and events are
 * both reached by their `(work_item_id, created_at)` index, and only a body that contains the text is parsed.
 */
export function unansweredOperatorTagSql(db: DatabaseType, row: string): string {
  register(db);
  return `EXISTS (SELECT 1 FROM work_item_comments tag
    WHERE tag.work_item_id = ${row}.id AND tag.deleted_at IS NULL
      AND (tag.author_kind = 'employee' OR tag.author LIKE '${MEMBER_PREFIX}%')
      AND tag.body LIKE '%@${operatorSlug()}%' AND ${TAGS_OPERATOR}(tag.body)
      AND NOT EXISTS (SELECT 1 FROM work_item_comments reply
        WHERE reply.work_item_id = tag.work_item_id AND reply.deleted_at IS NULL AND reply.author_kind = 'operator'
          AND (reply.created_at, reply.rowid) > (tag.created_at, tag.rowid))
      AND NOT EXISTS (SELECT 1 FROM work_item_events move
        WHERE move.work_item_id = tag.work_item_id AND move.created_at > tag.created_at
          AND move.kind IN ('status_change', 'escalated')
          AND (move.actor IN ('operator', '${OPERATOR_ASSIGNEE}')
            OR (json_valid(move.detail) AND json_extract(move.detail, '$.operatorLane') = 1))))`;
}
