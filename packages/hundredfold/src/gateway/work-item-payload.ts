import { getWorkItemSpend, listWorkItemEvents, type queryWorkItems, type WorkItem, type WorkItemTree, type WorkItemTreeNode } from "../work-items/store.js";
import { commentsTail, type CommentPage } from "../work-items/comments.js";
import { isMemberIdentity, memberDisplayName, outwardComment } from "../work-items/member-identity.js";
import { blockedSet, isBlocked, listRelations } from "../work-items/relations.js";
import { getWorkItemLabels, labelSets, type Label } from "../work-items/labels.js";
import { getWorkItemSprint, sprintRefs, type SprintRef } from "../work-items/sprints.js";
import { listWorkItemRuns } from "../work-items/runs.js";
import { getTodoDispatchConfig } from "../work-items/dispatch-config.js";
import { autoStartOffSet, readAutoStartRow } from "../work-items/auto-start.js";
import { blockReasonOf } from "../work-items/block-reason.js";
import { readStopCause, type TodoStopCause } from "../work-items/stop-cause.js";
import { isWorkItemKept, keptSet } from "../work-items/kept.js";
import { getWorkItemRecovery, recoveryByItem } from "../work-items/recovery-rows.js";
import { isRecoverySweptStatus, isReviewAddresseeReason } from "../work-items/recovery.js";
import { addresseeOfParent, reviewAddressee, type ReviewAddressee } from "../work-items/review-addressee.js";
import { dependencyWaitOn, dependencyWaitsFor } from "../work-items/dependency-wait.js";
import { scheduledDispatchesOf, scheduledDispatchOf, type ScheduledDispatchView } from "../work-items/dispatch-schedule.js";
import { initDb } from "../shared/db.js";
import { openDecisionOf, withComments } from "../decisions/readers.js";
import type { DecisionReader, DecisionWire } from "../decisions/types.js";

/** The wire projections of a Todo the API routes return: one compact shape for
 *  lists, one enriched shape for the board, one full shape for the detail route. */

/** Compact wire summary (Todos v2 slice 3 adds `labels` + `blocked` — the
 *  board's chip/indicator data; `kept` is added — whether the Todo is on
 *  the operator's Home). List callers pass the pre-batched `extras` (ONE query
 *  each per page); single-item callers omit them and pay per-item lookups. */
function attentionLaneOf(
  item: WorkItem,
  recovery = getWorkItemRecovery(item.id),
): string | null {
  // the recovery sweep only visits RECOVERY_SWEPT_STATUSES, so a row
  // left behind by a move to backlog (or a terminal) is stale — reading it here
  // kept a lane the Todo no longer had a reason for.
  if (item.status === "in_review") return reviewLaneOf(item, recovery);
  if (recovery && isRecoverySweptStatus(item.status) && !isReviewAddresseeReason(recovery.reason)) return recovery.lane;
  if (item.status === "blocked") {
    const cause = readStopCause(initDb(), item.id);
    if (cause?.parkedUntil) return "recovering";
    return "operator";
  }
  return null;
}

/** Waiting on other work is nobody's desk: the blockers' owners are already on it, and a
 *  recovery row left by the run that declared the block must not put it on one. */
function attentionLaneFor(item: WorkItem, recovery: import("../work-items/recovery.js").WorkItemRecovery | undefined, waitingOn: readonly string[] | undefined): string | null {
  return waitingOn ? null : attentionLaneOf(item, recovery);
}

/** What a dependency wait waits on: from the page's batch when there is one, else asked of this Todo alone. */
function waitingOnOf(item: WorkItem, extras: { waitingOn?: Map<string, string[]> } | undefined): string[] | undefined {
  return extras?.waitingOn ? extras.waitingOn.get(item.id) : dependencyWaitOn(item.id);
}

/** The wire field, present only for a dependency wait. */
function waitingOnField(waitingOn: string[] | undefined): { waitingOn?: string[] } {
  return waitingOn ? { waitingOn } : {};
}

/** The armed dispatch on a Todo: from the page's batch when there is one, else asked of this Todo alone. */
function scheduledOf(item: WorkItem, extras: { scheduled?: Map<string, ScheduledDispatchView> } | undefined): ScheduledDispatchView | undefined {
  return extras?.scheduled ? extras.scheduled.get(item.id) : scheduledDispatchOf(initDb(), item.id);
}

/** The wire field, present only while a dispatch is armed on the Todo (its start date is when, `by` is who armed it). */
function scheduledDispatchField(scheduled: ScheduledDispatchView | undefined): { scheduledDispatch?: ScheduledDispatchView } {
  return scheduled ? { scheduledDispatch: scheduled } : {};
}

/** A review waits on the employee it is addressed to, else on whatever the
 *  sweep found. A row that names an addressee is current only while one holds:
 *  once the review goes back to the operator it reads as the operator's. */
function reviewLaneOf(item: WorkItem, recovery: { lane: string; reason: string } | undefined): string | null {
  if (reviewAddressee(item).kind === "employee") return "manager";
  if (!recovery) return null;
  return isReviewAddresseeReason(recovery.reason) ? "operator" : recovery.lane;
}

const OPERATOR_READER: DecisionReader = { kind: "operator" };
/** A reader, or how to get one when it turns out to be needed. */
export type ReaderSource = DecisionReader | (() => DecisionReader);

/** The decision open on a blocked Todo, as the reader sees it; absent for every other Todo (only a blocked one can have one). */
export function openDecisionField(item: Pick<WorkItem, "id" | "status">, reader: ReaderSource = OPERATOR_READER): { openDecision?: NonNullable<ReturnType<typeof openDecisionOf>> } {
  if (item.status !== "blocked") return {};
  const db = initDb();
  // The reader is only worked out (a member's costs a grant lookup) for a Todo that has a decision open.
  const open = openDecisionOf(db, item.id, () => (typeof reader === "function" ? reader() : reader));
  return open ? { openDecision: open } : {};
}

/** From the page's batch when there is one, else asked of this Todo alone; a Todo with no row is on. */
function autoStartOf(id: string, extras: { autoStartOff?: Set<string> } | undefined): boolean {
  if (extras?.autoStartOff) return !extras.autoStartOff.has(id);
  return readAutoStartRow(initDb(), id)?.auto_start !== 0;
}

type CompactExtras = {
  blocked: Set<string>;
  labels: Map<string, Label[]>;
  sprints?: Map<string, SprintRef | null>;
  kept: Set<string>;
  /** The Todos on the page that opted out of automatic starts (`autoStartOffSet`). */
  autoStartOff?: Set<string>;
  recovery?: Map<string, import("../work-items/recovery.js").WorkItemRecovery>;
  /** What each dependency wait on the page waits on (`dependencyWaitsFor`). */
  waitingOn?: Map<string, string[]>;
  /** The armed dispatches on the page (`scheduledDispatchesOf`); a Todo absent from it is not armed. */
  scheduled?: Map<string, ScheduledDispatchView>;
};

/** The row's batched and per-item state, between its stable identity fields and `updatedAt`. */
function compactItemState(item: WorkItem, extras: CompactExtras | undefined, waitingOn: string[] | undefined, reader: ReaderSource | undefined): Record<string, unknown> {
  return {
    labels: extras ? extras.labels.get(item.id) ?? [] : getWorkItemLabels(item.id),
    // A sub-task carries its root's sprint: membership lives on the root.
    sprint: extras?.sprints ? extras.sprints.get(item.id) ?? null : getWorkItemSprint(item.id),
    blocked: extras ? extras.blocked.has(item.id) : isBlocked(item.id),
    kept: extras ? extras.kept.has(item.id) : isWorkItemKept(initDb(), item.id),
    // Whether the board walk may start this Todo: false only when its dispatch config opted out.
    autoStart: autoStartOf(item.id, extras),
    sessionRef: sessionRef(item),
    attentionLane: attentionLaneFor(item, extras?.recovery?.get(item.id), waitingOn),
    reviewAddressee: reviewAddressee(item),
    ...stopCause(item),
    ...waitingOnField(waitingOn),
    ...scheduledDispatchField(scheduledOf(item, extras)),
    ...openDecisionField(item, reader),
  };
}

export function compactWorkItem(
  item: WorkItem,
  extras?: CompactExtras,
  /** Whose view of a decision the row carries; a board member's rows pass their own, and the operator's is the default. */
  reader?: ReaderSource,
): Record<string, unknown> {
  const waitingOn = waitingOnOf(item, extras);
  return {
    id: item.id,
    title: item.title,
    status: item.status,
    version: item.version,
    assignee: item.assignee,
    humanAssignee: item.humanAssignee,
    department: item.department,
    createdBy: item.createdBy,
    parentId: item.parentId,
    rootId: item.rootId,
    depth: item.depth,
    dueAt: item.dueAt,
    startAt: item.startAt,
    source: item.source,
    sourceRef: item.sourceRef,
    rank: item.rank,
    ...compactItemState(item, extras, waitingOn, reader),
    updatedAt: item.updatedAt,
  };
}

/** One page of compact rows, with every batched projection they read taken in
 *  ONE query each across the whole page rather than per item. */
export function workItemPagePayload(page: ReturnType<typeof queryWorkItems>, reader: DecisionReader = OPERATOR_READER): Record<string, unknown> {
  const ids = page.workItems.map((item) => item.id);
  const extras = {
    blocked: blockedSet(ids),
    labels: labelSets(ids),
    sprints: sprintRefs(ids),
    kept: keptSet(initDb(), ids),
    autoStartOff: autoStartOffSet(initDb(), ids),
    recovery: recoveryByItem(ids),
    // Only a blocked Todo can be a dependency wait, so a page with none asks nothing.
    waitingOn: dependencyWaitsFor(page.workItems.filter((item) => item.status === "blocked").map((item) => item.id)),
    scheduled: scheduledDispatchesOf(initDb(), ids),
  };
  const members = membersNamed(page.workItems.map((item) => item.humanAssignee));
  return {
    workItems: page.workItems.map((item) => compactWorkItem(item, extras, reader)),
    ...(Object.keys(members).length > 0 ? { members } : {}),
    total: page.total,
    totals: page.totals,
    limit: page.limit,
    offset: page.offset,
    nextOffset: page.nextOffset,
    // Only a text query produces one, and its absence is how a caller tells a
    // filter-only page from a search that matched nothing on every row.
    ...(page.matches ? { matches: page.matches } : {}),
  };
}

/** Why a stopped Todo stopped, flattened onto the compact row so the
 *  board can tell a clock-wait from a you-wait. Read only for the two statuses
 *  that can carry one — a page is mostly rows that never stopped — and absent
 *  entirely once the park has passed, so no surface has to re-check the clock
 *  to avoid showing a countdown that already ran out. */
function stopCause(item: WorkItem): TodoStopCause {
  if (item.status !== "blocked") return {};
  return readStopCause(initDb(), item.id) ?? {};
}

function sessionRef(item: WorkItem): Record<string, string> | null {
  if (!item.sourceRef) return null;
  const m = /^session:([^:]+)(?::(.+))?$/.exec(item.sourceRef);
  if (m) return m[2] ? { sessionId: m[1], ref: m[2] } : { sessionId: m[1] };
  const delegated = /^delegate:([^:]+)(?::(.+))?$/.exec(item.sourceRef);
  if (delegated) return delegated[2] ? { sessionId: delegated[1], ref: delegated[2] } : { sessionId: delegated[1] };
  return null;
}

/** A comment page as every outward serialiser shows it: a board member's comment is of the `member` kind, not the `system` it is stored as. */
export function outwardCommentPage<T extends CommentPage>(page: T, reader: DecisionReader = OPERATOR_READER): Omit<T, "comments"> & { comments: Array<ReturnType<typeof outwardComment> & { decision?: DecisionWire }> } {
  return { ...page, comments: withComments(initDb(), page.comments.map((comment) => outwardComment(comment)), reader) };
}

type NamedMember = { kind: "member"; displayName: string; owner?: true };

/** The board members a Todo names (its creator, its person responsible, comment authors, event actors), by identity, so
 *  a reader can say who they are. An instance owner is marked: they stand in the operator's place, so a blocker
 *  comment reaches them as `@operator`, never by their user id. */
function membersNamed(identities: ReadonlyArray<string | null | undefined>): Record<string, NamedMember> {
  const named: Record<string, NamedMember> = {};
  for (const identity of identities) {
    if (!isMemberIdentity(identity) || named[identity]) continue;
    named[identity] = { kind: "member", displayName: memberDisplayName(identity), ...(isInstanceOwner(identity) ? { owner: true as const } : {}) };
  }
  return named;
}

function isInstanceOwner(identity: string): boolean {
  try {
    return initDb().prepare("SELECT instance_role FROM users WHERE id = ?").pluck().get(identity.slice("user:".length)) === "owner";
  } catch {
    return false;
  }
}

export function fullWorkItemPayload(item: WorkItem, reader: DecisionReader = OPERATOR_READER): Record<string, unknown> {
  const waitingOn = dependencyWaitOn(item.id);
  const events = listWorkItemEvents(item.id);
  const comments = commentsTail(item.id);
  const members = membersNamed([item.createdBy, item.humanAssignee, ...events.map((event) => event.actor), ...comments.comments.map((comment) => comment.author)]);
  return {
    workItem: item,
    spendUsd: getWorkItemSpend(item.id),
    events,
    comments: outwardCommentPage(comments, reader),
    ...(Object.keys(members).length > 0 ? { members } : {}),
    relations: listRelations(item.id),
    labels: getWorkItemLabels(item.id),
    sprint: getWorkItemSprint(item.id),
    // Additive: whether this Todo sits on the operator's Home board.
    kept: isWorkItemKept(initDb(), item.id),
    // Additive: the same stop cause and attention lane the compact row carries,
    // so the task page can say why a blocked Todo stopped as the card does.
    attentionLane: attentionLaneFor(item, undefined, waitingOn),
    // Additive: who this Todo's review is addressed to, as the compact row carries it.
    reviewAddressee: reviewAddressee(item),
    ...stopCause(item),
    // Additive: the open blockers, then the open sub-tasks, a dependency wait waits on (at most five);
    // absent for every other Todo.
    ...waitingOnField(waitingOn),
    // Additive: the dispatch armed on this Todo (`{at, by}`), absent while none is.
    ...scheduledDispatchField(scheduledDispatchOf(initDb(), item.id)),
    // Additive: the reason a blocked Todo states, from the blocker comment its move rested on
    // (or the note an earlier move carried); null while it is not blocked.
    blockReason: blockReasonOf(item, events),
    // Additive: the decision a blocked Todo is waiting on, with whether this reader may answer it.
    ...openDecisionField(item, reader),
    // Additive: the attempt ledger, oldest first. Status says where the
    // Todo is; runs say what each attempt at it actually did.
    runs: listWorkItemRuns(item.id),
    // Additive: how the NEXT attempt runs — preloaded skills and the
    // engine/model override. Null when the Todo has never had any set.
    dispatchConfig: getTodoDispatchConfig(item.id) ?? null,
  };
}

/** The board/attention enrichment contract: only the projections those
 * surfaces read. Heavy comments, relations and labels stay
 * behind the single-item detail route. `blockReason` rides along because cards and the
 * needs-you view show why a Todo stopped; the events are already in hand, so a Todo
 * that is not blocked costs nothing and a blocked one costs one comment read. */
export function openWorkItemPayload(item: WorkItem, events = listWorkItemEvents(item.id), reader: DecisionReader = OPERATOR_READER): Record<string, unknown> {
  return {
    workItem: item,
    events,
    reviewAddressee: reviewAddressee(item),
    blockReason: blockReasonOf(item, events),
    ...openDecisionField(item, reader),
  };
}

/** A tree node as the tree routes return it: the store row, its children and
 *  who its review is addressed to, read from the node's parent in the tree. */
export type WorkItemTreeNodePayload = Omit<WorkItemTreeNode, "children"> & { reviewAddressee: ReviewAddressee; children: WorkItemTreeNodePayload[] };

function treeNodePayload(node: WorkItemTreeNode, parent?: WorkItemTreeNode): WorkItemTreeNodePayload {
  return {
    ...node,
    reviewAddressee: parent ? addresseeOfParent(parent) : reviewAddressee(node),
    children: node.children.map((child) => treeNodePayload(child, node)),
  };
}

/** A subtree with `reviewAddressee` on every node, additive to the store shape. */
export function workItemTreePayload(tree: WorkItemTree): Omit<WorkItemTree, "root"> & { root: WorkItemTreeNodePayload } {
  return { ...tree, root: treeNodePayload(tree.root) };
}

export function workItemTreesPayload(trees: Record<string, WorkItemTree>): Record<string, ReturnType<typeof workItemTreePayload>> {
  return Object.fromEntries(Object.entries(trees).map(([id, tree]) => [id, workItemTreePayload(tree)]));
}
