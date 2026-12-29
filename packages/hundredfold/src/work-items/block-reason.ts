import { getComment, type WorkItemComment } from './comments.js';
import type { WorkItem, WorkItemEvent } from './store.js';
import { operatorCommentAfter } from './blocker-comment.js';
import { listWorkItemEvents, standingEvents } from './event-log.js';
import { initDb } from '../shared/db.js';
import { decisionOfComment, decisionsTableExists } from '../decisions/store.js';

type CommentAfter = (workItemId: string, after: string) => WorkItemComment | undefined;

/**
 * Why a blocked Todo is blocked, as the Todo detail carries it. `null` unless
 * the Todo is blocked and its stop states a reason. A move made today rests on
 * the comment its mover posted first (`source: "comment"`); a stop recorded
 * before that change carries the note that came with the move
 * (`source: "note"`), still read here so no stored reason is lost.
 */
export interface TodoBlockReason {
  text: string;
  source: 'note' | 'comment';
  /** The comment the reason is, for `source: "comment"`. */
  commentId?: string;
  /** Who stated it: the move's actor for a note, the comment's author for a comment. */
  actor: string | null;
  at: string;
}

function noteOf(event: WorkItemEvent): string {
  return typeof event.detail?.note === 'string' ? event.detail.note.trim() : '';
}

function liveComment(workItemId: string, id: unknown, find: (id: string) => WorkItemComment | undefined): WorkItemComment | undefined {
  if (typeof id !== 'string') return undefined;
  const comment = find(id);
  return comment && comment.workItemId === workItemId && !comment.deletedAt && comment.body.trim() ? comment : undefined;
}

function noteReason(event: WorkItemEvent): TodoBlockReason | null {
  const text = noteOf(event);
  return text ? { text, source: 'note', actor: event.actor, at: event.createdAt } : null;
}

function commentReason(comment: WorkItemComment): TodoBlockReason {
  // A decision's comment holds its whole plain-text rendering; the reason a Todo states is the question.
  const db = initDb();
  const decision = decisionsTableExists(db) ? decisionOfComment(db, comment.id) : undefined;
  return { text: decision?.question ?? comment.body, source: 'comment', commentId: comment.id, actor: comment.author, at: comment.createdAt };
}

/**
 * What the move into `blocked` itself states: its note, else (for an
 * operator's move from the web, which blocks first and then opens the comment
 * box) the first comment the operator wrote after it, else the live comment it
 * names, else nothing.
 */
function moveReason(workItemId: string, event: WorkItemEvent, find: (id: string) => WorkItemComment | undefined, after: CommentAfter): TodoBlockReason | null {
  const fromNote = noteReason(event);
  if (fromNote) return fromNote;
  const followed = event.detail?.blockerFollows === true ? after(workItemId, event.createdAt) : undefined;
  if (followed) return commentReason(followed);
  const comment = liveComment(workItemId, event.detail?.blockerCommentId, find);
  return comment ? commentReason(comment) : null;
}

function isMove(event: WorkItemEvent): boolean {
  return event.kind === 'status_change' || event.kind === 'escalated';
}

/** The status a boot migration moved this stop out of, when the event is one. */
function retiredFrom(event: WorkItemEvent): string | null {
  return event.detail?.reason === 'retired-status' ? event.fromStatus : null;
}

/**
 * The reason the newest stop of `item` states. The move into `blocked` is the
 * newest event landing on it, read through a boot migration out of a retired
 * status (an escalation the migration rewrote as a block) to the move that
 * really entered it. A same-status `note` event that carries a note, written
 * when the banner annotated a stop, is newer than that move and wins. The undo of a
 * close states nothing of its own: the stop it brought back does.
 */
export function blockReasonOf(
  item: Pick<WorkItem, 'id' | 'status'>,
  trail: readonly WorkItemEvent[],
  find: (id: string) => WorkItemComment | undefined = getComment,
  after: CommentAfter = operatorCommentAfter,
): TodoBlockReason | null {
  if (item.status !== 'blocked') return null;
  const events = standingEvents(trail);
  let status: string = item.status;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.toStatus !== status) continue;
    if (event.kind === 'note') {
      const annotation = noteReason(event);
      if (annotation) return annotation;
      continue;
    }
    if (!isMove(event)) continue;
    const retired = retiredFrom(event);
    if (retired) {
      status = retired;
      continue;
    }
    return moveReason(item.id, event, find, after);
  }
  return null;
}

/**
 * The words one recorded move carries for its stop: the note it came with, else
 * the live comment it names as its blocker. The Todo's current reason is
 * {@link blockReasonOf}.
 */
export function moveBlockerText(
  workItemId: string,
  detail: Record<string, unknown> | null | undefined,
  find: (id: string) => WorkItemComment | undefined = getComment,
): string | undefined {
  const note = typeof detail?.note === 'string' ? detail.note.trim() : '';
  if (note) return note;
  return liveComment(workItemId, detail?.blockerCommentId, find)?.body;
}

/**
 * What readers of a single event (a parent's wake, a board hook) are told a move
 * said: its own words, or for the undo of a close, which has none, why the Todo
 * was blocked when that is where it returned.
 */
export function toldMoveText({ workItemId, toStatus, detail }: Pick<WorkItemEvent, 'workItemId' | 'toStatus' | 'detail'>): string | undefined {
  if (detail?.undoneClose === undefined || toStatus !== 'blocked') return moveBlockerText(workItemId, detail);
  return blockReasonOf({ id: workItemId, status: toStatus }, listWorkItemEvents(workItemId))?.text;
}
