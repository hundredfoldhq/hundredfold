import { heldAuthorLabel } from "./held/annotation.js";
import { parseSessionTags } from "../shared/gateway-events.js";
import type { Session } from "../shared/types.js";
import { runSessions } from "../calendar/privacy/run-sessions.js";
import { initDb } from "../shared/db.js";
import { commentFromAppPage, markedWritersOf } from "../work-items/comment-meta.js";
import { behindOfComment } from "./starter.js";
import { getSession, listSessionsByIdPrefix } from "../sessions/registry.js";
import { isRemoteMcpSession } from "../sessions/remote-mcp-session.js";
import { isTerminalSession, TERMINAL_REFUSES_MESSAGES } from "../terminals/session.js";
import type { WorkItemComment } from "../work-items/comments.js";
import { TODO_SESSION_TAG_DELIVERY_KIND } from "../work-items/todo-detachments-schema.js";
import type { WorkItem } from "../work-items/store.js";
import { isMemberIdentity, memberLabel } from "../work-items/member-identity.js";
import { deliverIntoSessionOutcome, type SessionDeliveryOutcome } from "./todo-employee-session.js";

/**
 * The `~` session tag in a Todo comment: `~` and the first eight characters of a session id
 * (`~1f6a1e8b`) deliver the comment to that exact session, whatever its status and whether or
 * not it is linked to, or was detached from, the Todo. It is the deliberate counterpart of an
 * `@mention`, which follows whoever works the Todo for that employee now.
 *
 * The token rule is the shared one (`@hundredfold/gateway-events`), which the page's picker and
 * chips read too. A prefix that matches no session is ordinary text (a `~` is common in prose, and
 * `~10000000` is a number as often as an id); one that matches several is refused, and so is a
 * session that cannot take a message or a caller who may not deliver one.
 *
 * A tag delivers like `send_to_session` from the operator: it carries the comment and the Todo id,
 * links nothing and changes no detachment.
 */

/** Who wrote a comment, as far as a tag's authority goes. */
export type TagAuthor = Pick<WorkItemComment, "authorKind" | "sessionId"> & {
  /**
   * Whether the author may read this chat. One they may not is a prefix that names no session (call C78), or they
   * could write blind into a chat that has read something private. Absent where the gateway cannot tell who wrote it.
   */
  mayName?: (session: Session) => boolean;
};

export interface SessionTagRefusal {
  prefix: string;
  /** The HTTP status a comment that carries the tag is refused with. */
  status: 403 | 409;
  error: string;
}

export type ResolvedSessionTag = { prefix: string; session: Session; refusal?: undefined } | { prefix: string; session?: undefined; refusal: SessionTagRefusal };

/** Whether the operator wrote the comment. The remote MCP connector is the operator's own door, though its comments carry its session. */
export function authorIsOperator(author: TagAuthor): boolean {
  return author.authorKind === "operator" || isRemoteMcpSession(author.sessionId ? getSession(author.sessionId) : undefined);
}

/**
 * Whether the comment is handed to a turn already running: the operator's own is. One an app's page wrote with their
 * sign-in waits for a turn of its own, since the one running may be the operator's (`Session.attemptOperatorTurn`), and
 * the app's words would be read there with the operator's authority.
 */
export function reachesRunningTurn(comment: WorkItemComment): boolean {
  return authorIsOperator(comment) && !commentFromAppPage(initDb(), comment.id);
}

function refusal(prefix: string, status: 403 | 409, error: string): ResolvedSessionTag {
  return { prefix, refusal: { prefix, status, error } };
}

/** Why `session` cannot take a message, or null. A session that was stopped on purpose can: the operator's tag is a deliberate start. */
function untaggableReason(session: Session): string | null {
  if (isTerminalSession(session)) return TERMINAL_REFUSES_MESSAGES;
  if (session.archivedAt || session.sessionKey?.startsWith("archived:")) return "that session was archived (reset), so it takes no message.";
  return null;
}

/** Resolve one tag against the sessions that exist and the author's authority. A prefix that names no session is not a tag: undefined. */
function resolveTag(prefix: string, author: TagAuthor): ResolvedSessionTag | undefined {
  // A scheduler run takes nobody's message, and is as unknown here as it is everywhere (calls C38 and C86).
  const found = listSessionsByIdPrefix(prefix, author.mayName ? 200 : 2, runSessions(initDb()));
  const matches = author.mayName ? found.filter(author.mayName).slice(0, 2) : found;
  if (matches.length === 0) return undefined;
  if (matches.length > 1) {
    return refusal(prefix, 409, `~${prefix} matches more than one session, so it cannot be delivered. Message one of them from its own chat.`);
  }
  if (!authorIsOperator(author)) {
    return refusal(prefix, 403, `Only the operator can tag a session with ~${prefix}. An agent messages a session with send_to_session.`);
  }
  const session = matches[0];
  const unmessageable = untaggableReason(session);
  if (unmessageable) return refusal(prefix, 409, `~${prefix} was not delivered: ${unmessageable}`);
  return { prefix, session };
}

/** Every `~` tag in a comment body that names a session, resolved, in order of first appearance. */
export function resolveSessionTags(body: string, author: TagAuthor): ResolvedSessionTag[] {
  return parseSessionTags(body).flatMap((prefix) => resolveTag(prefix, author) ?? []);
}

/** The first tag in `body` the author may not deliver, or null. Asked before a comment is stored, so a refused one never is. */
export function sessionTagRefusal(body: string, author: TagAuthor): SessionTagRefusal | null {
  return resolveSessionTags(body, author).find((tag) => tag.refusal)?.refusal ?? null;
}

function authorLabel(comment: WorkItemComment): string {
  return isMemberIdentity(comment.author) ? heldAuthorLabel(initDb(), comment.sessionId) ?? memberLabel(comment.author) : comment.author;
}

function tagPrompt(item: WorkItem, comment: WorkItemComment): string {
  return `🏷️ ${authorLabel(comment)} tagged this session, by its id, in a comment on Todo ${item.id}, "${item.title}" (/todos/${item.id}).\n\n`
    + `${comment.body}\n\n`
    + `This message is for you in particular, whatever your part in the Todo was or is. It does not link you to the Todo, `
    + `hand you its work or change whether you are detached from it. `
    + `Read the Todo with get_work_item { id: "${item.id}" } and its thread with list_work_item_comments { id: "${item.id}" } if you need them, `
    + `and answer on the thread with comment_work_item { id: "${item.id}", body: "<reply>", parentCommentId: "${comment.id}" }. `
    + `If this reached you in the middle of other work, answer it and then carry on with that work.`;
}

/** Deliver the comment to a tagged session through the durable outbox, once per comment. */
export function deliverSessionTag(session: Session, item: WorkItem, comment: WorkItemComment): SessionDeliveryOutcome {
  return deliverIntoSessionOutcome(session, {
    workItemId: item.id,
    sourceAttempt: `tag:${comment.id}`,
    deliveryKind: TODO_SESSION_TAG_DELIVERY_KIND,
    behind: behindOfComment(initDb(), comment),
    wordsOf: markedWritersOf(initDb(), comment),
    message: tagPrompt(item, comment),
    displayMessage: `🏷️ ${item.id} · ${authorLabel(comment)}\n${comment.body}`,
    // Only the operator can tag, and the operator's mention reaches a turn already running; so does their tag.
    ...(reachesRunningTurn(comment) ? { reachRunningTurn: true as const } : {}),
  });
}
