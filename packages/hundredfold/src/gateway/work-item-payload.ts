import { getWorkItemSpend, listWorkItemEvents, type queryWorkItems, type WorkItem, type WorkItemEvent, type WorkItemTree, type WorkItemTreeNode } from "../work-items/store.js";
import { isTodoId } from "../work-items/id.js";
import { commentsTail, type CommentPage } from "../work-items/comments.js";
import { heldAuthorLabel, heldCreatorLabel, heldEventLabel } from "./held/annotation.js";
import { isMemberIdentity, memberDisplayName, outwardComment } from "../work-items/member-identity.js";
import { blockedSet, isBlocked, listRelations, type WorkItemRelationView } from "../work-items/relations.js";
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
import { dateOnlyFields, readDateOnly, readDateOnlyOf, withDateOnly, type DateOnlyFields, type DateOnlyFlags } from "../calendar/precision.js";
import { scheduledDispatchesOf, scheduledDispatchOf, type ScheduledDispatchView } from "../work-items/dispatch-schedule.js";
import { initDb } from "../shared/db.js";
import { calendarLane, calendarLanesOf, type CalendarLane } from "../calendar/attention.js";
import { onPersonalBoards } from "../calendar/privacy/todo-boards.js";
import { openDecisionOf, withComments } from "../decisions/readers.js";
import { projectOfTodo, projectsOfTodos, type TodoProject } from "../work-items/project-membership.js";
import { projectName, toldEvents, type MayTell } from "./project-events.js";
import type { DecisionReader, DecisionWire } from "../decisions/types.js";

/** The wire projections of a Todo the API routes return: one compact shape for
 *  lists, one enriched shape for the board, one full shape for the detail route. */

/**
 * Whether the reader may see another Todo that a payload names (its relations, what it waits on, its history).
 * Absent while no board is private, and the payload is then exactly as stored.
 */
export type CanSee = (todoId: string) => boolean;

/** A caller that passes no reader is told of no project in a history, so a route that forgets one hides and never leaks. */
const TELL_NOTHING: MayTell = () => false;

const hiddenId = (value: unknown, canSee: CanSee): boolean => typeof value === "string" && isTodoId(value) && !canSee(value);

/** A Todo's relations, without any to a Todo the reader may not see: its id, title and status are all content. */
export function visibleRelations(todoId: string, canSee: CanSee | undefined): WorkItemRelationView[] {
  const relations = listRelations(todoId);
  return canSee ? relations.filter((relation) => canSee(relation.other.id)) : relations;
}

/**
 * An event's detail without the ids of hidden Todos, however deeply it nests them. What a day was `skippedFor` is null
 * instead, so that the move still reads as one of a pair.
 */
function withoutHidden(value: unknown, canSee: CanSee): unknown {
  if (Array.isArray(value)) return value.filter((entry) => !hiddenId(entry, canSee)).map((entry) => withoutHidden(entry, canSee));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
    if (!hiddenId(entry, canSee)) return [[key, withoutHidden(entry, canSee)]];
    return key === "skippedFor" ? [[key, null]] : [];
  }));
}

/** A Todo's history without the Todos the reader may not see: a relation event naming one goes, others lose the id. */
export function visibleEvents(events: WorkItemEvent[], canSee: CanSee | undefined): WorkItemEvent[] {
  if (!canSee) return events;
  return events.flatMap((event) => {
    if (!event.detail) return [event];
    const relation = event.kind === "relation_added" || event.kind === "relation_removed";
    if (relation && Object.values(event.detail).some((value) => hiddenId(value, canSee))) return [];
    return [{ ...event, detail: withoutHidden(event.detail, canSee) as typeof event.detail }];
  });
}

/** What a dependency wait waits on, as far as the reader may be told; undefined when they may be told of none. */
function visibleWaits(ids: string[] | undefined, canSee: CanSee | undefined): string[] | undefined {
  if (!ids || !canSee) return ids;
  const seen = ids.filter(canSee);
  return seen.length > 0 ? seen : undefined;
}

/** The row a write answers with: the Todo as stored, its date flags, and the project it now reads. */
export function writtenWorkItem(item: WorkItem) {
  return { ...withDateOnly(initDb(), item), project: projectOfTodo(item.id) };
}

/**
 * What a create sent again answers with, to a sender the route has found may read the Todo. Being given one Todo is not
 * being told its board's projects, so the project is named only to one who may be told it.
 */
export function replayedWorkItem(item: WorkItem, tell: MayTell) {
  const written = writtenWorkItem(item);
  return written.project && !projectName(written.project.id, item.id, tell) ? { ...written, project: null } : written;
}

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

/** What a page reads once for all its rows, of what decides their lanes. */
interface PageLanes {
  recovery?: Map<string, import("../work-items/recovery.js").WorkItemRecovery>;
  /** The Todos on the page the calendar puts on the operator's desk (`calendarLanesOf`). */
  calendarLanes?: Map<string, CalendarLane>;
}

/** Waiting on other work is nobody's desk: the blockers' owners are already on it, and a
 *  recovery row left by the run that declared the block must not put it on one. */
function attentionLaneFor(item: WorkItem, extras: PageLanes | undefined, waitingOn: readonly string[] | undefined): string | null {
  // A deadline at risk, or a Todo held for a choice, is the operator's to see whatever else it is waiting on.
  return (waitingOn ? null : attentionLaneOf(item, extras?.recovery?.get(item.id))) ?? calendarLane(item.id, extras?.calendarLanes);
}

/** What a dependency wait waits on: from the page's batch when there is one, else asked of this Todo alone. */
function waitingOnOf(item: WorkItem, extras: { waitingOn?: Map<string, string[]> } | undefined): string[] | undefined {
  return extras?.waitingOn ? extras.waitingOn.get(item.id) : dependencyWaitOn(item.id);
}

/** Which dates name a whole day: from the page's batch when there is one, else asked of this Todo alone. */
function dateOnlyOf(item: WorkItem, extras: { dateOnly: Map<string, DateOnlyFlags> } | undefined): DateOnlyFlags | undefined {
  return extras ? extras.dateOnly.get(item.id) : readDateOnly(initDb(), item.id);
}

/** The wire field, present only for a dependency wait. */
function waitingOnField(waitingOn: string[] | undefined): { waitingOn?: string[] } {
  return waitingOn ? { waitingOn } : {};
}

/** Whether a Todo is on a personal board: from the page's batch when there is one, else asked of this Todo alone. */
function personalOf(item: WorkItem, extras?: { personal?: Set<string> }): boolean {
  return (extras?.personal ?? onPersonalBoards(initDb(), [item.id])).has(item.id);
}

/** The wire field, present only on a Todo of a personal board: no screen offers to give it to an employee. */
function personalBoardField(personal: boolean): { personalBoard?: true } {
  return personal ? { personalBoard: true } : {};
}

/** The same field for a Todo on its own, for a payload that is not built here: a member's page. */
export const personalBoardOf = (item: WorkItem): { personalBoard?: true } => personalBoardField(personalOf(item));

/** The armed dispatch on a Todo: from the page's batch when there is one, else asked of this Todo alone. */
function scheduledOf(item: WorkItem, extras: { scheduled?: Map<string, ScheduledDispatchView> } | undefined): ScheduledDispatchView | undefined {
  return extras?.scheduled ? extras.scheduled.get(item.id) : scheduledDispatchOf(initDb(), item.id);
}

/** The wire field, present only while a dispatch is armed on the Todo (its start date is when, `by` is who armed it). One
 *  armed before the Todo was moved onto a personal board starts nothing, so it is not said to. */
function scheduledDispatchField(scheduled: ScheduledDispatchView | undefined, personal: boolean): { scheduledDispatch?: ScheduledDispatchView } {
  return scheduled && !personal ? { scheduledDispatch: scheduled } : {};
}

/** A review waits on the employee it is addressed to, else on whatever the
 *  sweep found. A row that names an addressee is current only while one holds:
 *  once the review goes back to the operator it reads as the operator's. */
function reviewLaneOf(item: WorkItem, recovery: { lane: string; reason: string } | undefined): string | null {
  if (reviewAddressee(item).kind === "employee") return "manager";
  if (!recovery) return null;
  return isReviewAddresseeReason(recovery.reason) ? "operator" : recovery.lane;
}

/** What a page reads once for all its compact rows. */
interface PageExtras extends PageLanes {
  blocked: Set<string>;
  labels: Map<string, Label[]>;
  sprints?: Map<string, SprintRef | null>;
  kept: Set<string>;
  /** The Todos on the page that opted out of automatic starts (`autoStartOffSet`). */
  autoStartOff?: Set<string>;
  /** What each dependency wait on the page waits on (`dependencyWaitsFor`). */
  waitingOn?: Map<string, string[]>;
  /** Which of each Todo's dates name a whole day (`readDateOnlyOf`). */
  dateOnly: Map<string, DateOnlyFlags>;
  /** The armed dispatches on the page (`scheduledDispatchesOf`); a Todo absent from it is not armed. */
  scheduled?: Map<string, ScheduledDispatchView>;
  /** The Todos on the page that are on a personal board (`onPersonalBoards`). */
  personal?: Set<string>;
  /** Each Todo's project (`projectsOfTodos`), its root's. */
  projects?: Map<string, TodoProject | null>;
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

/** The row's batched and per-item state, between its stable identity fields and `updatedAt`. */
function compactItemState(item: WorkItem, extras: PageExtras | undefined, read: { waitingOn: string[] | undefined; personal: boolean; reader: ReaderSource | undefined }): Record<string, unknown> {
  return {
    labels: extras ? extras.labels.get(item.id) ?? [] : getWorkItemLabels(item.id),
    // A sub-task carries its root's sprint: membership lives on the root.
    sprint: extras?.sprints ? extras.sprints.get(item.id) ?? null : getWorkItemSprint(item.id),
    blocked: extras ? extras.blocked.has(item.id) : isBlocked(item.id),
    kept: extras ? extras.kept.has(item.id) : isWorkItemKept(initDb(), item.id),
    // Whether the board walk may start this Todo: false only when its dispatch config opted out.
    autoStart: autoStartOf(item.id, extras),
    sessionRef: sessionRef(item),
    attentionLane: attentionLaneFor(item, extras, read.waitingOn),
    reviewAddressee: reviewAddressee(item),
    ...stopCause(item),
    ...waitingOnField(read.waitingOn),
    ...scheduledDispatchField(scheduledOf(item, extras), read.personal),
    ...openDecisionField(item, read.reader),
  };
}

export function compactWorkItem(
  item: WorkItem,
  extras?: PageExtras,
  /** Whose view of a decision the row carries; a board member's rows pass their own, and the operator's is the default. */
  reader?: ReaderSource,
): Record<string, unknown> {
  const waitingOn = waitingOnOf(item, extras);
  const personal = personalOf(item, extras);
  return {
    id: item.id,
    title: item.title,
    status: item.status,
    version: item.version,
    assignee: item.assignee,
    humanAssignee: item.humanAssignee,
    department: item.department,
    project: extras?.projects ? extras.projects.get(item.id) ?? null : projectOfTodo(item.id),
    ...personalBoardField(personal),
    createdBy: item.createdBy,
    ...heldCreatorField(item),
    parentId: item.parentId,
    rootId: item.rootId,
    depth: item.depth,
    dueAt: item.dueAt,
    startAt: item.startAt,
    ...dateOnlyFields(item, dateOnlyOf(item, extras)),
    source: item.source,
    sourceRef: item.sourceRef,
    rank: item.rank,
    ...compactItemState(item, extras, { waitingOn, personal, reader }),
    updatedAt: item.updatedAt,
    // When it closed: a board merges its done and cancelled lists on this, since a later comment bumps `updatedAt`.
    ...(item.closedAt ? { closedAt: item.closedAt } : {}),
  };
}

/** One page of compact rows, with every batched projection they read taken in
 *  ONE query each across the whole page rather than per item. */
export function workItemPagePayload(
  page: ReturnType<typeof queryWorkItems>,
  reader: DecisionReader = OPERATOR_READER,
  canSee?: CanSee,
): Record<string, unknown> {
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
    dateOnly: readDateOnlyOf(initDb(), ids),
    calendarLanes: calendarLanesOf(ids),
    scheduled: scheduledDispatchesOf(initDb(), ids),
    personal: onPersonalBoards(initDb(), ids),
    projects: projectsOfTodos(ids),
  };
  const members = membersNamed(page.workItems.map((item) => item.humanAssignee));
  return {
    workItems: page.workItems.map((item) => {
      const row = compactWorkItem(item, extras, reader);
      // A wait on a Todo the reader may not see keeps its lane (it is still waiting) and drops the id.
      if (!canSee || !row.waitingOn) return row;
      const waitingOn = visibleWaits(row.waitingOn as string[], canSee);
      const { waitingOn: _all, ...rest } = row;
      return { ...rest, ...waitingOnField(waitingOn) };
    }),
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
export function outwardCommentPage<T extends CommentPage>(page: T, reader: DecisionReader = OPERATOR_READER): Omit<T, "comments"> & { comments: Array<ReturnType<typeof outwardComment> & { decision?: DecisionWire; authorLabel?: string }> } {
  const db = initDb();
  // A board member's employee wrote as its member: a reader is told whose words they are (call C93).
  const labelled = page.comments.map((comment) => {
    const label = heldAuthorLabel(db, comment.sessionId);
    return label ? { ...outwardComment(comment), authorLabel: label } : outwardComment(comment);
  });
  return { ...page, comments: withComments(db, labelled, reader) };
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

/** A Todo a board member's employee made: who it is shown as made by, beside the member it is the Todo of. */
function heldCreatorField(item: Pick<WorkItem, "sourceRef">): { createdByLabel?: string } {
  const label = heldCreatorLabel(initDb(), item);
  return label ? { createdByLabel: label } : {};
}

/** An event as every reader but a member reads it: who did it, when a board member's employee did. */
function labelledEvent(event: WorkItemEvent, creatorLabel: string | undefined): WorkItemEvent {
  const label = event.kind === "created" ? creatorLabel : heldEventLabel(initDb(), event);
  return label ? { ...event, actorLabel: label } as WorkItemEvent : event;
}

export function fullWorkItemPayload(item: WorkItem, reader: DecisionReader = OPERATOR_READER, canSee?: CanSee, tell: MayTell = TELL_NOTHING): Record<string, unknown> {
  const waitingOn = dependencyWaitOn(item.id);
  const personal = personalOf(item);
  const events = listWorkItemEvents(item.id);
  const comments = commentsTail(item.id);
  const members = membersNamed([item.createdBy, item.humanAssignee, ...events.map((event) => event.actor), ...comments.comments.map((comment) => comment.author)]);
  return {
    workItem: { ...withDateOnly(initDb(), item), ...personalBoardField(personal), ...heldCreatorField(item) },
    spendUsd: getWorkItemSpend(item.id),
    events: visibleEvents(toldEvents(events, tell).map((event) => labelledEvent(event, heldCreatorLabel(initDb(), item))), canSee),
    comments: outwardCommentPage(comments, reader),
    ...(Object.keys(members).length > 0 ? { members } : {}),
    relations: visibleRelations(item.id, canSee),
    labels: getWorkItemLabels(item.id),
    sprint: getWorkItemSprint(item.id),
    project: projectOfTodo(item.id),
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
    ...waitingOnField(visibleWaits(waitingOn, canSee)),
    // Additive: the dispatch armed on this Todo (`{at, by}`), absent while none is.
    ...scheduledDispatchField(scheduledDispatchOf(initDb(), item.id), personal),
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
export function openWorkItemPayloads(
  items: readonly WorkItem[],
  eventsById: Map<string, ReturnType<typeof listWorkItemEvents>>,
  reader: DecisionReader = OPERATOR_READER,
  canSee?: CanSee,
  tell: MayTell = TELL_NOTHING,
): Array<Record<string, unknown>> {
  const dateOnly = readDateOnlyOf(initDb(), items.map((item) => item.id));
  const projects = projectsOfTodos(items.map((item) => item.id));
  return items.map((item) => {
    const events = eventsById.get(item.id) ?? [];
    return {
      workItem: { ...item, ...dateOnlyFields(item, dateOnly.get(item.id)) },
      events: visibleEvents(toldEvents(events, tell), canSee),
      project: projects.get(item.id) ?? null,
      reviewAddressee: reviewAddressee(item),
      blockReason: blockReasonOf(item, events),
      ...openDecisionField(item, reader),
    };
  });
}

/** A tree node as the tree routes return it: the store row, its children and
 *  who its review is addressed to, read from the node's parent in the tree. */
export type WorkItemTreeNodePayload = Omit<WorkItemTreeNode, "children"> & DateOnlyFields & { project: TodoProject | null; personalBoard?: true; reviewAddressee: ReviewAddressee; children: WorkItemTreeNodePayload[] };

/** What a tree's payload reads once for all its nodes. */
interface TreeExtras {
  dateOnly: Map<string, DateOnlyFlags>;
  projects: Map<string, TodoProject | null>;
}

function treeNodePayload(node: WorkItemTreeNode, extras: TreeExtras, personal: boolean, parent?: WorkItemTreeNode): WorkItemTreeNodePayload {
  const { dateOnly, projects } = extras;
  return {
    ...node,
    project: projects.get(node.id) ?? null,
    ...dateOnlyFields(node, dateOnly.get(node.id)),
    ...personalBoardField(personal),
    ...heldCreatorField(node),
    reviewAddressee: parent ? addresseeOfParent(parent) : reviewAddressee(node),
    children: node.children.map((child) => treeNodePayload(child, extras, personal, node)),
  };
}

const nodeIds = (node: WorkItemTreeNode): string[] => [node.id, ...node.children.flatMap(nodeIds)];

type TreePayload = Omit<WorkItemTree, "root"> & { root: WorkItemTreeNodePayload };

/** A subtree for a reader who may not see all of it (a grant on one Todo): that Todo alone, counted and priced alone. */
function visibleTree(tree: WorkItemTree, canSee: CanSee | undefined): WorkItemTree {
  if (!canSee || nodeIds(tree.root).every(canSee)) return tree;
  const totals = Object.fromEntries(Object.keys(tree.totals).map((status) => [status, Number(status === tree.root.status)]));
  return { root: { ...tree.root, children: [] }, totals: totals as WorkItemTree["totals"], spendUsd: getWorkItemSpend(tree.root.id) };
}

/** Subtrees with `reviewAddressee`, the date flags and the personal board on every node, additive to the store shape. One query each for them all. */
export function workItemTreesPayload(stored: Record<string, WorkItemTree>, canSee?: CanSee): Record<string, TreePayload> {
  const trees = Object.fromEntries(Object.entries(stored).map(([id, tree]) => [id, visibleTree(tree, canSee)]));
  const ids = Object.values(trees).flatMap((tree) => nodeIds(tree.root));
  const extras: TreeExtras = { dateOnly: readDateOnlyOf(initDb(), ids), projects: projectsOfTodos(ids) };
  const personal = onPersonalBoards(initDb(), Object.values(trees).map((tree) => tree.root.id));
  return Object.fromEntries(Object.entries(trees).map(([id, tree]) => [id, { ...tree, root: treeNodePayload(tree.root, extras, personal.has(tree.root.id)) }]));
}

export function workItemTreePayload(tree: WorkItemTree, canSee?: CanSee): TreePayload {
  return workItemTreesPayload({ tree }, canSee).tree!;
}
