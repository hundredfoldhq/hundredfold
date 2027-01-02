import { heldAuthorLabel } from "./held/annotation.js";
import { logger } from "../shared/logger.js";
import { scopedMentionRefusal, scopedReplyAllowed } from "./department-scope/comments.js";
import type { Employee, Session } from "../shared/types.js";
import { getSession } from "../sessions/registry.js";
import { detachedCommentSourceFor, noteSuppressed } from "../sessions/detachments.js";
import { initDb } from "../shared/db.js";
import { commentWritersNow, NOBODY_WRITERS, UNRECORDED_WRITERS, type TextWriters } from "../notes/human/authors.js";
import { commentAccountId } from "../work-items/comment-meta.js";
import { addComment, getComment, setTodoCommentListener, type WorkItemComment } from "../work-items/comments.js";
import { canMessageSession } from "../work-items/employee-sessions.js";
import { parseMentions } from "../work-items/mentions.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { isMemberIdentity, memberLabel } from "../work-items/member-identity.js";
import { isHumanTag } from "../work-items/blocker-addressee.js";
import { getUserById } from "../accounts/users.js";
import { owningEmployeeSession } from "../work-items/todo-owner-session.js";
import { orgRegistry } from "./org-registry.js";
import { reachRefusalFor } from "../calendar/privacy/dispatch-refusal.js";
import { personalSenderRefusal } from "../calendar/privacy/personal-employees.js";
import { Visibility } from "../calendar/privacy/readable.js";
import { mayNameSession } from "./private-session-gate.js";
import { behindOfComment, markedWriterOf, noteBehindOfComment, readerOfComment, starterOfComment } from "./starter.js";
import { authorIsOperator, deliverSessionTag, resolveSessionTags } from "./todo-session-tags.js";
import { deliverIntoSessionOutcome, wakeEmployeeOnTodo, wakeRefusal, wakeRootOnTodo, type WakeEmployeeResult } from "./todo-employee-session.js";
import { virtualRootMention, type RootMention } from "./work-item-owner.js";
import type { ApiContext } from "./api.js";

/**
 * Who a new comment on a Todo wakes.
 *
 * - Each `@employee` it mentions, on this Todo: into the employee's session that
 *   delegated or created the Todo, else the session that employee already has
 *   on it, else a new one linked as a consultation. A mention never takes the
 *   Todo's claim, so the employee doing the work keeps it.
 * - The virtual org root, when the operator mentions it by the portal's name
 *   (`@coo`): into the root session already on this Todo, or a new portal
 *   session linked as a consultation. Only the operator can: a root session
 *   holds the root's standing over every Todo, which an employee's comment
 *   must not be able to mint (an employee escalates by blocking the Todo).
 * - When the operator mentions a name that is nobody's, a system reply says
 *   so. `@operator` and the `@usr_<id>` of an existing user are people, not
 *   employees: they wake no one, and draw no reply. An employee's stray `@word`
 *   is left alone: agents write `@operator` and the like often enough that
 *   replying would only add noise.
 * - When it replies to a comment a session wrote, that session, even when the
 *   reply was stored flattened against an operator-authored thread root: the
 *   comment it actually answered is in its meta.
 * - Nobody else. A comment that mentions no one and answers no session is
 *   recorded only.
 *
 * Nobody is woken by their own comment. Every delivery goes through the durable
 * outbox keyed on the comment, so one comment reaches each session once however
 * often this runs.
 */

export interface CommentWake {
  employee: string | null;
  sessionId: string;
  kind: "mention" | "tag" | "reply";
  /** A new session was started for a mention, rather than delivered into. */
  started: boolean;
}

/** A comment's author as an agent should read them: a board member as "<name> (board member)", never as the operator. */
function authorLabel(comment: WorkItemComment): string {
  return isMemberIdentity(comment.author) ? heldAuthorLabel(initDb(), comment.sessionId) ?? memberLabel(comment.author) : comment.author;
}

/** The chat a comment was written from, which a delivery of it names and what may be written into is judged by (null for a
 *  person's own); and the session whose private marks go with its words. */
function writerOf(comment: WorkItemComment): { from: string | null; wordsOf?: string } {
  return { from: comment.sessionId ?? null, wordsOf: markedWriterOf(initDb(), comment) };
}

/** Whether the operator wrote the comment. The remote MCP connector is the operator's own door, though its comments carry its session. */
const writtenByOperator = authorIsOperator;

/** The account a session this comment wakes is attributed to: the one whose request wrote it, else the account of the
 *  session that wrote it. A comment made with the bearer token, or by a session with no account, names none. */
function commentAccountOf(comment: WorkItemComment): string | undefined {
  return commentAccountId(initDb(), comment.id) ?? (comment.sessionId ? getSession(comment.sessionId)?.userId ?? undefined : undefined);
}

function threadHint(comment: WorkItemComment): string {
  return `Reply on the thread with comment_work_item { id: "${comment.workItemId}", body: "<reply>", `
    + `parentCommentId: "${comment.id}" }. Mention @<agent> in a comment to bring someone else in.`;
}

function mentionPrompt(item: WorkItem, comment: WorkItemComment): string {
  return `🏷️ You were tagged in this comment on Todo ${item.id}, "${item.title}" (/todos/${item.id}).\n\n`
    + `${authorLabel(comment)} wrote:\n${comment.body}\n\n`
    + `Read the Todo with get_work_item { id: "${item.id}" } and its thread with list_work_item_comments { id: "${item.id}" }. `
    + `${threadHint(comment)}\n\n`
    + `Unless you are already working this Todo, you are being consulted, not handed the work: whoever holds it `
    + `keeps it unless it is delegated to you. Decide what the comment needs from you, and answer on the thread. `
    + `If this reached you in the middle of other work, answer it and then carry on with that work.`;
}

function replyPrompt(item: WorkItem, comment: WorkItemComment): string {
  return `💬 ${authorLabel(comment)} replied to your comment on Todo ${item.id}, "${item.title}".\n\n`
    + `${comment.body}\n\n${threadHint(comment)} Reply only when the thread needs something from you: `
    + `an acknowledgement or thanks wakes the other side for nothing.`;
}

/** Replies between sessions on one Todo that are delivered before the thread
 *  stops passing them on. Two agents answering each other's answers would
 *  otherwise wake each other for ever. The operator's replies are not counted,
 *  and the cap holds for the life of the Todo. */
export const MAX_AGENT_REPLIES_PER_TODO = 20;

/** The session the comment answers, if a session wrote that comment and it can
 *  still be messaged. Never the author's own session or employee, and never a
 *  system employee's, which a mention cannot wake either. */
function answeredSession(comment: WorkItemComment, authorEmployee: string | undefined, roster: Roster): Session | undefined {
  const session = answeredCommentSession(comment);
  if (!session || session.id === comment.sessionId || !scopedReplyAllowed(comment, session)) return undefined;
  if (answersItself(session, authorEmployee, roster) || silencedByDetachment(comment, session)) return undefined;
  // A reply is a start like a mention: a person's own employee answers only its person and their other personal employees.
  if (reachRefusalFor(initDb(), session.employee, starterOfComment(initDb(), comment))) return undefined;
  return session;
}

/** The session that wrote the comment this one replies to, when it can be messaged. */
function answeredCommentSession(comment: WorkItemComment): Session | undefined {
  const answered = comment.repliedToId ? getComment(comment.repliedToId) : undefined;
  const session = answered?.sessionId ? getSession(answered.sessionId) : undefined;
  return session && canMessageSession(session) ? session : undefined;
}

/**
 * Gate G6. A comment written by a session that sits below a child `session` has
 * detached from does not wake it, as a mention or as a reply; the comment stays on
 * the Todo. Counts the wake it dropped against the detachment.
 */
function silencedByDetachment(comment: WorkItemComment, session: Session): boolean {
  const detachment = detachedCommentSourceFor(session.id, comment);
  if (!detachment) return false;
  // One comment is one suppressed wake per detachment, however many of its
  // mentions and replies the gate judges; routeTodoComment counts them at the end.
  if (silencedInRouting) silencedInRouting.set(`${detachment.parentSessionId}:${detachment.childSessionId}`, detachment);
  else noteSuppressed(detachment.parentSessionId, detachment.childSessionId);
  return true;
}

let silencedInRouting: Map<string, { parentSessionId: string; childSessionId: string }> | undefined;

function answersItself(session: Session, authorEmployee: string | undefined, roster: Roster): boolean {
  return !!session.employee && (session.employee === authorEmployee || !!roster.get(session.employee.toLowerCase())?.system);
}

type Roster = Map<string, Employee>;

/** The roster by lowercased name, so a mention matches whatever case the
 *  employee's file gives its name. */
function rosterByMention(context: ApiContext): Roster {
  return new Map([...orgRegistry(context.getConfig()).values()].map((employee) => [employee.name.toLowerCase(), employee]));
}


/** Say on the thread that a mention woke nobody, so its author is not left
 *  waiting on a reply that cannot come. A system reply is never routed. */
function reportFailedWake(comment: WorkItemComment, name: string, error: string, writers: TextWriters): void {
  logger.warn(`Todo ${comment.workItemId}: could not wake @${name} for comment ${comment.id}: ${error}`);
  addComment({
    workItemId: comment.workItemId,
    parentCommentId: comment.id,
    author: "hundredfold",
    authorKind: "system",
    writers,
    body: `**@${name} was not woken.** ${error}`,
    idempotencyKey: `mention-failed:${comment.id}:${name}`,
  });
}

/** Wake one mentioned employee, or the root when `employee` is null: into the
 *  employee's session that delegated or created the Todo when it has one,
 *  otherwise into their session on it or a new one. */
function wakeTarget(context: ApiContext, item: WorkItem, comment: WorkItemComment, employee: Employee | null): WakeEmployeeResult {
  const input = {
    workItemId: item.id,
    role: "consult" as const,
    actor: comment.sessionId ? `session:${comment.sessionId}` : comment.author,
    title: `Tagged on ${item.id}: ${item.title}`,
    userId: commentAccountOf(comment),
    by: starterOfComment(initDb(), comment),
    behind: behindOfComment(initDb(), comment),
    noteBehind: noteBehindOfComment(initDb(), comment),
    ...writerOf(comment),
    sourceAttempt: `mention:${comment.id}`,
    silencedFor: (session: Session) => silencedByDetachment(comment, session),
    deliveryKind: "todo-mention",
    message: mentionPrompt(item, comment),
    displayMessage: `🏷️ ${item.id} · ${authorLabel(comment)}\n${comment.body}`,
    // The operator's mention reaches a turn already running; nobody else's does.
    ...(writtenByOperator(comment) ? { reachRunningTurn: true as const } : {}),
  };
  if (!employee) return wakeRootOnTodo(context, input);
  const barred = wakeRefusal(item.id, employee.name, input.by);
  if (barred) return { ok: false, error: barred };
  const owner = owningEmployeeSession(item, employee.name);
  if (!owner || !scopedReplyAllowed(comment, owner)) return wakeEmployeeOnTodo(context, { ...input, employee });
  if (silencedByDetachment(comment, owner)) return { ok: true, session: owner, started: false, silenced: true };
  // A person's own employee writes into no chat with somebody else behind it, a mention of its owner included.
  const closed = personalSenderRefusal(initDb(), comment.sessionId, owner);
  if (closed) return { ok: false, error: closed };
  if (deliverIntoSessionOutcome(owner, input) === "detached") return { ok: true, session: owner, started: false, silenced: true };
  return { ok: true, session: owner, started: false };
}

function wakeOne(context: ApiContext, item: WorkItem, comment: WorkItemComment, employee: Employee | null, name: string): CommentWake | undefined {
  let woke: WakeEmployeeResult;
  // A refusal is in the gateway's own words; what was thrown is an error's, which nobody can be named for.
  let writers = NOBODY_WRITERS;
  try {
    woke = wakeTarget(context, item, comment, employee);
  } catch (error) {
    woke = { ok: false, error: error instanceof Error ? error.message : String(error) };
    writers = UNRECORDED_WRITERS;
  }
  // A wake the detachment silenced is no failure to report: the comment stays, nobody is told.
  if (woke.ok && woke.silenced) return undefined;
  if (woke.ok) return { employee: employee?.name ?? null, sessionId: woke.session.id, kind: "mention", started: woke.started };
  reportFailedWake(comment, name, woke.error, writers);
  return undefined;
}

/** Whether the slug tags a person the gateway knows: the operator, or an existing user by id. Such a tag is a hand-off
 *  to a human, which wakes no session and is no mistake to report. */
function namesKnownPerson(name: string): boolean {
  if (!isHumanTag(name)) return false;
  return name === "operator" || getUserById(initDb(), name) !== undefined;
}

/** A mention no employee answers to: the root's, or a name that is nobody's. */
function wakeUnrostered(context: ApiContext, item: WorkItem, comment: WorkItemComment, name: string, root: RootMention | null): CommentWake | undefined {
  const byOperator = writtenByOperator(comment);
  if (root?.mention !== name) {
    // The name is a word of the comment's, so this is by whoever wrote that.
    if (byOperator && !namesKnownPerson(name)) reportFailedWake(comment, name, `No agent or org root is named "${name}".`, commentWritersNow(initDb(), comment));
    return undefined;
  }
  if (!byOperator) {
    reportFailedWake(comment, name, `Only the operator can tag the org root, ${root.name}. `
      + `To put something in front of a person, comment on the Todo saying what is needed and tag the person it waits on `
      + `(the person responsible get_work_item shows, else @operator), then block the Todo.`, NOBODY_WRITERS);
    return undefined;
  }
  return wakeOne(context, item, comment, null, name);
}

function wakeMentioned(context: ApiContext, item: WorkItem, comment: WorkItemComment, authorEmployee: string | undefined, roster: Roster): CommentWake[] {
  const wakes: CommentWake[] = [];
  let root: RootMention | null | undefined;
  for (const name of parseMentions(comment.body)) {
    const employee = roster.get(name);
    if (!employee) {
      if (root === undefined) root = virtualRootMention();
      const wake = wakeUnrostered(context, item, comment, name, root);
      if (wake) wakes.push(wake);
      continue;
    }
    if (employee.system || employee.name === authorEmployee) continue;
    const refused = scopedMentionRefusal(comment, employee);
    if (refused) {
      reportFailedWake(comment, employee.name, refused, NOBODY_WRITERS);
      continue;
    }
    const wake = wakeOne(context, item, comment, employee, employee.name);
    if (wake) wakes.push(wake);
  }
  return wakes;
}

/** Say on the thread that a `~` tag was not delivered, so its author is not left waiting on a reply that cannot come. */
function reportFailedTag(comment: WorkItemComment, prefix: string, error: string, writers: TextWriters): void {
  logger.warn(`Todo ${comment.workItemId}: could not deliver ~${prefix} for comment ${comment.id}: ${error}`);
  addComment({
    workItemId: comment.workItemId,
    parentCommentId: comment.id,
    author: "hundredfold",
    authorKind: "system",
    writers,
    body: `**~${prefix} was not delivered.** ${error}`,
    idempotencyKey: `tag-failed:${comment.id}:${prefix}`,
  });
}

/**
 * Deliver the comment to each session it tags with `~`, once. The route refuses a refused tag before the
 * comment is stored, so a refusal reaching here is a comment another path wrote, or a session that changed
 * since: it is said on the thread. A session this comment already woke (by `@mention`) is not sent it again.
 */
function wakeTagged(item: WorkItem, comment: WorkItemComment, already: CommentWake[]): CommentWake[] {
  const wakes: CommentWake[] = [];
  // The tag is judged by who wrote the comment, as the route judged it before storing it: a chat its author may not read, or
  // may not reach, is named by nobody, so it wakes nobody and puts nothing on the thread, whoever else wrote it.
  const seen = new Visibility(initDb(), readerOfComment(initDb(), comment));
  const mayName = (session: Session): boolean => mayNameSession(seen, session.id);
  for (const tag of resolveSessionTags(comment.body, { ...comment, mayName })) {
    if (tag.refusal) {
      reportFailedTag(comment, tag.prefix, tag.refusal.error, NOBODY_WRITERS);
      continue;
    }
    const { session } = tag;
    if (session.id === comment.sessionId || [...already, ...wakes].some((wake) => wake.sessionId === session.id)) continue;
    try {
      if (deliverSessionTag(session, item, comment) === "private") {
        reportFailedTag(comment, tag.prefix, `Todo ${item.id} is on a private board that session is not on.`, NOBODY_WRITERS);
        continue;
      }
      wakes.push({ employee: session.employee ?? null, sessionId: session.id, kind: "tag", started: false });
    } catch (error) {
      reportFailedTag(comment, tag.prefix, error instanceof Error ? error.message : String(error), UNRECORDED_WRITERS);
    }
  }
  return wakes;
}

/** Deliver a reply into the session it answers. An agent's reply counts toward
 *  the Todo's cap; past it the thread says so instead of waking anyone. */
function deliverReply(item: WorkItem, comment: WorkItemComment, session: Session): boolean {
  const outcome = deliverIntoSessionOutcome(session, {
    workItemId: item.id,
    sourceAttempt: `reply:${comment.id}`,
    deliveryKind: comment.authorKind === "employee" ? "todo-agent-reply" : "todo-reply",
    behind: behindOfComment(initDb(), comment),
    noteBehind: noteBehindOfComment(initDb(), comment),
    ...writerOf(comment),
    message: replyPrompt(item, comment),
    displayMessage: `💬 ${item.id} · ${authorLabel(comment)}\n${comment.body}`,
  }, comment.authorKind === "employee" ? MAX_AGENT_REPLIES_PER_TODO : undefined);
  // A session detached from the Todo hears nothing, and the thread does not say the cap was reached.
  if (outcome === "capped") {
    addComment({
      workItemId: item.id,
      parentCommentId: comment.id,
      author: "hundredfold",
      authorKind: "system",
      writers: NOBODY_WRITERS,
      body: `**Reply not delivered.** Sessions on this Todo have already answered each other ${MAX_AGENT_REPLIES_PER_TODO} times, `
        + `which is the cap. Continue the conversation in their session, or ask the operator to step in.`,
      idempotencyKey: `reply-capped:${comment.id}`,
    });
  }
  return outcome === "delivered";
}

/** A reply that could not be written is said on the thread, as a mention or a tag is. */
function replyOrSayWhy(item: WorkItem, comment: WorkItemComment, session: Session): boolean {
  try {
    return deliverReply(item, comment, session);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    logger.warn(`Todo ${comment.workItemId}: could not deliver the reply for comment ${comment.id}: ${why}`);
    addComment({
      workItemId: item.id, parentCommentId: comment.id, author: "hundredfold", authorKind: "system",
      writers: UNRECORDED_WRITERS, body: `**Reply not delivered.** ${why}`, idempotencyKey: `reply-failed:${comment.id}`,
    });
    return false;
  }
}

/** The reply to a session's comment, delivered where it may be: a personal employee's own reply into a chat with somebody else behind it is not, and the thread says why. */
function repliedTo(item: WorkItem, comment: WorkItemComment, answered: Session | undefined, wakes: readonly CommentWake[]): CommentWake | undefined {
  if (!answered || wakes.some((wake) => wake.sessionId === answered.id)) return undefined;
  const closed = personalSenderRefusal(initDb(), comment.sessionId, answered);
  if (closed) {
    addComment({
      workItemId: item.id, parentCommentId: comment.id, author: "hundredfold", authorKind: "system", writers: NOBODY_WRITERS,
      body: `**Reply not delivered.** ${closed}.`, idempotencyKey: `reply-closed:${comment.id}`,
    });
    return undefined;
  }
  return replyOrSayWhy(item, comment, answered) ? { employee: answered.employee ?? null, sessionId: answered.id, kind: "reply", started: false } : undefined;
}

export function routeTodoComment(context: ApiContext, comment: WorkItemComment): CommentWake[] {
  if (comment.authorKind === "system" || comment.deletedAt) return [];
  const item = getWorkItem(comment.workItemId);
  if (!item) return [];
  const authorEmployee = comment.authorKind === "employee" ? comment.author : undefined;
  const roster = rosterByMention(context);
  const silenced = new Map<string, { parentSessionId: string; childSessionId: string }>();
  silencedInRouting = silenced;
  try {
    const wakes = wakeMentioned(context, item, comment, authorEmployee, roster);
    wakes.push(...wakeTagged(item, comment, wakes));
    const reply = repliedTo(item, comment, answeredSession(comment, authorEmployee, roster), wakes);
    if (reply) wakes.push(reply);
    return wakes;
  } finally {
    silencedInRouting = undefined;
    for (const { parentSessionId, childSessionId } of silenced.values()) noteSuppressed(parentSessionId, childSessionId);
  }
}

/** Route every comment the gateway records, whichever path wrote it: the
 *  comment route, a review handoff's note, the coordinator's reason. */
export function installTodoCommentRouting(context: ApiContext): () => void {
  setTodoCommentListener((comment) => {
    try {
      routeTodoComment(context, comment);
    } catch (error) {
      logger.warn(`Todo ${comment.workItemId}: routing comment ${comment.id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  return () => setTodoCommentListener(null);
}
