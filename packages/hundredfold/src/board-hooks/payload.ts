import { findLinks } from "../board-walk/pr-state.js";
import type { BoardHookEvent } from "../shared/board-hooks-config.js";
import { initDb } from "../shared/db.js";
import { noteWritersOf, toldMoveText, toldMoveWriters } from "../work-items/block-reason.js";
import { markedWritersOf } from "../work-items/comment-meta.js";
import { listWorkItemEvents } from "../work-items/event-log.js";
import { commentsTail, getComment, type WorkItemComment } from "../work-items/comments.js";
import { getWorkItemLabels } from "../work-items/labels.js";
import { projectRefOfTodo } from "../work-items/project-membership.js";
import { reviewAddressee } from "../work-items/review-addressee.js";
import { getWorkItem, listWorkItems, type WorkItem, type WorkItemEvent } from "../work-items/store.js";
import { actorOf, creatorOf } from "./actor.js";
import type { BasePayload } from "./types.js";

/** Comments scanned for a pull-request link, newest first. */
const PR_SCAN_COMMENTS = 20;

function firstPullUrl(texts: ReadonlyArray<string | null | undefined>): string | null {
  for (const text of texts) {
    const hit = findLinks([text], 1000).find((link) => link.kind === "pull");
    if (hit) return hit.url;
  }
  return null;
}

/** The comment this event is about, when it is a live one. */
function commentOf(event: WorkItemEvent): WorkItemComment | undefined {
  const id = event.detail?.commentId;
  return event.kind === "comment_added" && typeof id === "string" ? getComment(id) : undefined;
}

const isMove = (event: WorkItemEvent): boolean => event.kind === "status_change" || event.kind === "escalated";

/** The comment body, or the note on the event; a move to blocked with no note carries why it is blocked. */
function textOf(event: WorkItemEvent, comment: WorkItemComment | undefined): string | null {
  if (comment) return comment.body;
  const note = event.detail?.note;
  if (typeof note === "string" && note) return note;
  return isMove(event) && event.toStatus === "blocked" ? toldMoveText(event) ?? null : null;
}

/** Whose words the payload of this event hands on as its `text` ({@link textOf}), for the marks they carry (FR-078). */
export function textWritersOf(payload: Pick<BasePayload, "eventId" | "todo" | "text">): string[] {
  if (!payload.text) return [];
  const event = listWorkItemEvents(payload.todo.id).find((one) => one.id === payload.eventId);
  if (!event) return [];
  const comment = commentOf(event);
  if (comment) return markedWritersOf(initDb(), comment);
  if (typeof event.detail?.note === "string" && event.detail.note) return noteWritersOf(event);
  return isMove(event) && event.toStatus === "blocked" ? toldMoveWriters(event) : [];
}

/** The first pull-request URL in the event's text, the latest comments (newest first), then the Todo body. */
function prUrlFor(item: WorkItem, text: string | null): string | null {
  const recent = commentsTail(item.id, PR_SCAN_COMMENTS).comments.filter((comment) => !comment.deletedAt).reverse();
  return firstPullUrl([text, ...recent.map((comment) => comment.body), item.body]);
}

function linkedSessionId(event: WorkItemEvent): string | null {
  const names = event.kind === "session_linked" || event.kind === "session_detached" || event.kind === "session_reattached" || event.kind === "delegation_landed";
  const id = names ? event.detail?.sessionId : undefined;
  return typeof id === "string" ? id : null;
}

/** Where a Todo stood in its tree when the event was written. */
export type TodoPlace = Pick<WorkItem, "parentId" | "rootId">;

function todoOf(item: WorkItem, place: TodoPlace): BasePayload["todo"] {
  return {
    id: item.id,
    title: item.title,
    status: item.status,
    department: item.department,
    project: projectRefOfTodo(item.id),
    labels: getWorkItemLabels(item.id).map((label) => label.name),
    assignee: item.assignee,
    parentId: place.parentId,
    rootId: place.rootId,
    childIds: listWorkItems({ parentId: item.id }).map((child) => child.id),
    reviewAddressee: reviewAddressee(item),
    url: `/todos/${item.id}`,
  };
}

/**
 * The part of a payload every hook on this event shares (docs/internals/board-hooks.md,
 * Payload). `from` and `to` are the status move and are null on every other
 * event. `place` is where the Todo stood when the event was written, for a caller that builds the payload later.
 * Returns null when the Todo no longer exists.
 */
export function buildBasePayload(event: WorkItemEvent, name: BoardHookEvent, place?: TodoPlace): BasePayload | null {
  const item = getWorkItem(event.workItemId);
  if (!item) return null;
  const comment = commentOf(event);
  const text = textOf(event, comment);
  const status = name === "todo.status_changed";
  return {
    version: 1,
    event: name,
    eventId: event.id,
    at: event.createdAt,
    todo: todoOf(item, place ?? item),
    from: status ? event.fromStatus : null,
    to: status ? event.toStatus : null,
    actor: event.kind === "created" ? creatorOf(event, item) : actorOf(event, comment),
    text,
    prUrl: prUrlFor(item, text),
    sessionId: linkedSessionId(event),
  };
}
