import type { Database as DatabaseType } from "better-sqlite3";
import { heldAuthorLabel, heldCreatorLabel, heldEventLabel } from "../gateway/held/annotation.js";
import { compactWorkItem, personalBoardOf, visibleEvents, visibleRelations, workItemTreePayload, type CanSee, type WorkItemTreeNodePayload } from "../gateway/work-item-payload.js";
import { personSlots, Visibility } from "../calendar/privacy/readable.js";
import { listAttachments, type WorkItemAttachment } from "../work-items/attachments.js";
import { blockReasonOf, type TodoBlockReason } from "../work-items/block-reason.js";
import { commentsTail, type WorkItemComment } from "../work-items/comments.js";
import { recoveryByItem } from "../work-items/recovery-rows.js";
import { dependencyWaitOn, dependencyWaitsFor } from "../work-items/dependency-wait.js";
import { getWorkItemLabels, labelSets, type Label } from "../work-items/labels.js";
import type { MatchFilter } from "../work-items/list-match-filters.js";
import { memberDisplayName, memberIdOf, outwardComment, isMemberIdentity } from "../work-items/member-identity.js";
import { blockedSet, type WorkItemRelationView } from "../work-items/relations.js";
import { reviewAddressee } from "../work-items/review-addressee.js";
import { getWorkItemSprint, sprintRefs } from "../work-items/sprints.js";
import { orgRegistry } from "../gateway/org-registry.js";
import { getSession } from "../sessions/registry.js";
import { listWorkItemEvents, type WorkItem, type WorkItemEvent, type queryWorkItems } from "../work-items/store.js";
import { readStopCause } from "../work-items/stop-cause.js";
import { initDb } from "../shared/db.js";
import { readDateOnlyOf, withDateOnly } from "../calendar/precision.js";
import { onPersonalBoards } from "../calendar/privacy/todo-boards.js";
import { toldEvents, type MayTell } from "../gateway/project-events.js";
import { projectOfTodo, projectsOfTodos, type TodoProject } from "../work-items/project-membership.js";
import { TODO_ID_PATTERN } from "../work-items/id.js";
import { MEMBER_NAME_PREFIX } from "../gateway/own-employee-words.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { boardOfTodo, creatorAccess, isClosedStatus, roleAtLeast } from "./member-access.js";
import { openDecisionField } from "../gateway/work-item-payload.js";
import { withComments } from "../decisions/readers.js";
import type { DecisionReader, DecisionWire } from "../decisions/types.js";
import type { MemberRouteContext } from "./member-context.js";
import { getGrant } from "./board-members.js";

/**
 * Everything a board member reads, in the shapes the operator's routes use, minus what references a
 * session, a run, a transcript, money or the operator's own desk. These are allowlists of fields to
 * drop, applied in one place so no member route serialises a Todo, comment, event or attachment itself.
 */

/** Whether a name is an employee on the roster, as this instance is configured. */
function isEmployee(name: string): boolean {
  return orgRegistry().has(name);
}

/** A value no Todo stores: what a filter asks for when it names something the viewer may not be told about. */
const NO_SUCH_VALUE = "\0";

/**
 * A list filter read the way the viewer reads the rows, so that asking for a value their rows hide answers the same as asking
 * for one that does not exist. Without this a filter could tell the viewer who holds or made a Todo, or that another board is
 * there. Every list a member or their held employee reads goes through it.
 * - People: the operator, none, or a user they share a board with by name; anyone else is the generic `member`, which no Todo
 *   stores. The single `humanAssignee` param is a comma-separated list, each name judged on its own, so a known name cannot
 *   carry an unknown one past the check. Every `humanAssignee` entry of `match` is read the same, "is" and "is not" alike.
 * - Creator: only a name their rows would show as it is stored.
 * - Department: the single param only for a board they hold. A sub-Todo in a department they do not hold reads as having none,
 *   which neither "is", "is not" nor the none choice can say of the stored row, so `department` is dropped from `match`.
 */
export function readFilterAsViewer<T extends { humanAssignee?: string; createdBy?: string; department?: string; match?: readonly MatchFilter[] }>(filter: T, viewer: Viewer): T {
  const readAs = (person: string) => {
    const personId = memberIdOf(person.trim());
    return personId !== undefined && !viewer.knows(personId) ? "member" : person;
  };
  const out = { ...filter };
  if (out.humanAssignee !== undefined) out.humanAssignee = out.humanAssignee.split(",").map(readAs).join(",");
  if (out.createdBy !== undefined && memberWho(out.createdBy, viewer) !== out.createdBy) out.createdBy = NO_SUCH_VALUE;
  if (out.department !== undefined && !viewer.holdsBoard(out.department)) out.department = NO_SUCH_VALUE;
  if (out.match !== undefined) {
    out.match = out.match
      .filter((entry) => entry.field !== "department")
      .map((entry) => entry.field === "humanAssignee" ? { ...entry, values: [...new Set(entry.values.map(readAs))] } : entry);
  }
  return out;
}

/**
 * Who is reading: a member, and the people they may be shown. A `user:<id>` reads as itself only when that person is the
 * reader or is an active user who currently holds one of the reader's boards. Remembered per reader, so a page asks the
 * database once per person.
 */
export class Viewer {
  private readonly known = new Map<string, boolean>();
  private readonly held = new Map<string, boolean>();
  private readonly boards = new Map<string, boolean>();
  private readonly creatorRoots = new Map<string, { canComment: boolean } | null>();
  private privacy: Visibility | undefined;
  constructor(readonly db: DatabaseType, readonly userId: string) {}

  /** What the private boards allow this reader: a grant on a private board is not enough on someone else's personal one. */
  private private(): Visibility {
    return (this.privacy ??= new Visibility(this.db, () => ({ kind: "person", slots: personSlots(this.db, this.userId) })));
  }

  /** Which Todos the private boards let a payload name to the reader; undefined while no board is private. */
  get canSeePrivate(): CanSee | undefined {
    return this.private().canSee;
  }

  /** Whether a department is one of the reader's boards. */
  holdsBoard(department: string): boolean {
    let answer = this.boards.get(department);
    if (answer === undefined) {
      answer = !!getGrant(this.db, this.userId, department) && this.private().canReadBoard(department);
      this.boards.set(department, answer);
    }
    return answer;
  }

  /** What the reader's creator access to a root is (see `creatorAccess`), or null when it gives them none. Asked once per root. */
  creatorAccessOf(rootId: string): { canComment: boolean } | null {
    let answer = this.creatorRoots.get(rootId);
    if (answer === undefined) {
      const access = creatorAccess(this.db, this.userId, rootId);
      answer = access ? { canComment: access.canComment } : null;
      this.creatorRoots.set(rootId, answer);
    }
    return answer;
  }

  /** Whether the reader had creator access to a root as it stood before a reparent took `itemId` out from under it (`itemId` itself when it was the root). */
  hadCreatorAccess(oldRootId: string, itemId: string): boolean {
    return creatorAccess(this.db, this.userId, oldRootId, { asRoot: oldRootId === itemId }) !== undefined;
  }

  /**
   * Whether the status write being announced is the one that ended the reader's creator access to this Todo: the Todo is a
   * root, the write's own move took it from open to done or cancelled, and immediately before it they read it as its creator
   * (active, it is theirs, and they still hold the board it was filed on, none of which a status write changes). Read from
   * the move the write carries, never from the Todo's latest event, so a close of a Todo they had already lost (taken off the
   * board, moved under another tree, a sub-task moved out) is silent.
   */
  closedAsCreatorRoot(item: Pick<WorkItem, "id" | "rootId">, move: { fromStatus: string; toStatus: string } | undefined): boolean {
    if (!move || !isClosedStatus(move.toStatus) || isClosedStatus(move.fromStatus)) return false;
    return creatorAccess(this.db, this.userId, item.id, { openBeforeWrite: true }) !== undefined;
  }

  /** Whether a root is open and was created by the reader on a board they still hold, so its tree stays readable to them after it leaves that board. */
  readsAsCreator(rootId: string): boolean {
    return this.creatorAccessOf(rootId) !== null;
  }

  /** Whether a Todo (by id) is one the reader may read: on a board they hold, or in an open tree whose root they created; a Todo that is gone is not. */
  holdsTodo(todoId: string): boolean {
    let answer = this.held.get(todoId);
    if (answer === undefined) {
      const row = initDb().prepare("SELECT id, root_id, department FROM work_items WHERE id = ?").get(todoId) as
        { id: string; root_id: string; department: string | null } | undefined;
      const board = row ? boardOfTodo({ id: row.id, rootId: row.root_id, department: row.department }) : null;
      answer = !!row && ((!!board && this.holdsBoard(board)) || this.readsAsCreator(row.root_id));
      this.held.set(todoId, answer);
    }
    return answer;
  }

  /** Whether a Todo has left the reader's boards: it is on another board, or on the company board, and they read it as its creator. */
  movedOff(item: Pick<WorkItem, "id" | "rootId" | "department">): boolean {
    const board = boardOfTodo(item);
    return board === null || !this.holdsBoard(board);
  }

  knows(otherId: string): boolean {
    if (otherId === this.userId) return true;
    let answer = this.known.get(otherId);
    if (answer === undefined) {
      answer = this.db.prepare(
        `SELECT 1 FROM board_members a JOIN board_members b ON a.department = b.department JOIN users u ON u.id = b.user_id
         WHERE a.user_id = ? AND b.user_id = ? AND u.status = 'active' LIMIT 1`,
      ).get(this.userId, otherId) !== undefined;
      this.known.set(otherId, answer);
    }
    return answer;
  }
}

/** The reader a member route serves. */
export const viewerOf = (ctx: MemberRouteContext): Viewer => new Viewer(ctx.deps.accounts.getDb(), ctx.principal.userId);

/** How this member reads a Todo's decision: whether they may answer it is decided by their role on the Todo's board. */
export function decisionReaderOf(viewer: Viewer, item: Pick<WorkItem, "id" | "rootId" | "department">): DecisionReader {
  const board = boardOfTodo(item);
  const grant = board ? getGrant(viewer.db, viewer.userId, board) : undefined;
  return { kind: "member", userId: viewer.userId, boardOwner: !!grant && roleAtLeast(grant.role, "owner") };
}

/** The generic actors: `member` stands for a person the reader may not be told about (the web shows "Former member"). */
const ALLOWED_ACTORS: ReadonlySet<string> = new Set(["operator", "agent", "system", "member"]);

/** The roster employee a `session:<id>` actor was working as, when there is one. */
function sessionEmployee(identity: string): string | undefined {
  const employee = getSession(identity.slice("session:".length))?.employee;
  return employee && isEmployee(employee) ? employee : undefined;
}

/**
 * The ONE place the actors a member may see are decided, for REST reads and live frames alike. An actor
 * (creator, author, uploader, event actor) is built from an allowed set and nothing else: an employee on the roster,
 * `operator`, a `user:<id>` on the reader's boards (or the reader), or a generic `agent` / `system` / `member`. Any other
 * person reads as "member". A session reads as its employee when it has one, else "agent". Anything else (an app, a
 * cron job, a workflow, the gateway's own machinery, a name no longer on the roster) becomes "system" or "agent", with
 * no identifier. Known-bad values are not filtered: only what is allowed passes.
 */
export function memberWho(identity: string, viewer: Viewer): string {
  const person = memberIdOf(identity);
  if (person !== undefined) return viewer.knows(person) ? identity : "member";
  if (ALLOWED_ACTORS.has(identity)) return identity;
  if (identity.startsWith("session:")) return sessionEmployee(identity) ?? "agent";
  if (isEmployee(identity)) return identity;
  return identity.includes(":") ? "system" : "agent";
}

/**
 * A Todo's own department as a member reads it: a department that is not one of the reader's boards is never named, so a
 * sub-task that sits in another department reads as having none of its own (it is on its root's board, which is theirs).
 */
function memberDepartment(department: string | null, viewer: Viewer): string | null {
  return department !== null && !viewer.holdsBoard(department) ? null : department;
}

/** Labels as a member reads them: a label scoped to a department that is not one of their boards reads as unscoped. */
function memberLabels(labels: Label[], viewer: Viewer): Label[] {
  return labels.map((label) => ({ ...label, department: memberDepartment(label.department, viewer) }));
}

/** The person responsible as a member reads them: the operator stays, a user on the reader's boards (or the reader) stays, any other person is the generic `member`. */
export function memberHuman(person: string | null, viewer: Viewer): string | null {
  if (person === null || person === OPERATOR_ASSIGNEE) return person;
  return memberIdOf(person) !== undefined ? memberWho(person, viewer) : null;
}

/**
 * The employee a Todo is given to as a member reads it. A member's own employee that they removed, whose Todo in review or done keeps it, is
 * no one: the app names an employee by what the roster says, and would show the file's name where its name was. Anything else is as it was.
 */
function memberAgent(assignee: string | null): string | null {
  return assignee !== null && assignee.startsWith(MEMBER_NAME_PREFIX) && !isEmployee(assignee) ? null : assignee;
}

/** A Todo as a member reads it: the operator's row without the session-bearing `sourceRef`, budget, session creator or another board's name. */
export function memberWorkItem<T extends WorkItem>(item: T, viewer: Viewer): T {
  return {
    ...item, sourceRef: null, budgetUsd: null, createdBy: memberWho(item.createdBy, viewer), department: memberDepartment(item.department, viewer),
    assignee: memberAgent(item.assignee),
    humanAssignee: memberHuman(item.humanAssignee, viewer),
    project: memberProject(item, "project" in item ? item.project as TodoProject | null : projectOfTodo(item.id), viewer),
    ...creatorLabelOf(item),
    ...movedMarker(item, viewer),
  };
}

/** A Todo's project is its board's: one that has left the reader's boards names none. */
function memberProject(item: Pick<WorkItem, "id" | "rootId" | "department">, project: TodoProject | null, viewer: Viewer): TodoProject | null {
  return viewer.movedOff(item) ? null : project;
}

/** A Todo a board member's employee made: what it is shown as made by, beside the member it is the Todo of. */
function creatorLabelOf(item: Pick<WorkItem, "sourceRef">): { createdByLabel?: string } {
  const label = heldCreatorLabel(initDb(), item);
  return label ? { createdByLabel: label } : {};
}

/**
 * `movedToAnotherBoard: true` on a Todo the reader reads only as its creator, after it left the board they filed it on, with
 * `memberCanComment` saying whether their role there lets them comment. The destination is never named: the Todo's own
 * department reads `null`, and nothing here says where it went.
 */
function movedMarker(item: Pick<WorkItem, "id" | "rootId" | "department">, viewer: Viewer): { movedToAnotherBoard?: true; memberCanComment?: boolean } {
  if (!viewer.movedOff(item)) return {};
  const access = viewer.creatorAccessOf(item.rootId);
  return access ? { movedToAnotherBoard: true, memberCanComment: access.canComment } : {};
}

type CompactExtras = Parameters<typeof compactWorkItem>[1];

/** The Todos a dependency wait waits on, kept only where the reader may read them (the rule relations follow); the
 *  field is absent when none is left, so a member never learns a Todo they cannot open exists. */
function memberWaitingOn(waitingOn: readonly string[] | undefined, viewer: Viewer): { waitingOn?: string[] } {
  const readable = (waitingOn ?? []).filter((id) => viewer.holdsTodo(id));
  return readable.length > 0 ? { waitingOn: readable } : {};
}

/** One compact board row for a member. */
function memberCompact(item: WorkItem, extras: CompactExtras, viewer: Viewer): Record<string, unknown> {
  // `sessionRef` is a session field and `autoStart` an operator-only dispatch setting (every member-made Todo is
  // written off): both removed, not nulled, so an absent `autoStart` reads as the default and no row is marked.
  // `scheduledDispatch` names who armed it (an operator's or a session's identity), which a member never reads: removed too.
  const { sessionRef: _sessionRef, autoStart: _autoStart, scheduledDispatch: _scheduledDispatch, waitingOn, ...row } = compactWorkItem(item, extras, () => decisionReaderOf(viewer, item));
  return {
    ...row,
    ...memberWaitingOn(waitingOn as string[] | undefined, viewer),
    labels: memberLabels(row.labels as Label[], viewer),
    createdBy: memberWho(item.createdBy, viewer),
    assignee: memberAgent(item.assignee),
    humanAssignee: memberHuman(item.humanAssignee, viewer),
    department: memberDepartment(item.department, viewer),
    project: memberProject(item, row.project as TodoProject | null, viewer),
    sourceRef: null,
    kept: false,
    attentionLane: null,
    ...creatorLabelOf(item),
    ...movedMarker(item, viewer),
  };
}

/** One page of compact rows, with every batched projection read in one query each, as the operator's list does. */
export function memberPagePayload(page: ReturnType<typeof queryWorkItems>, viewer: Viewer): Record<string, unknown> {
  const ids = page.workItems.map((item) => item.id);
  const extras: NonNullable<CompactExtras> = {
    blocked: blockedSet(ids),
    labels: labelSets(ids),
    sprints: sprintRefs(ids),
    kept: new Set<string>(),
    // Not read for members: `memberCompact` drops `autoStart`, so there is nothing to look up.
    autoStartOff: new Set<string>(),
    // One query for the page, as the operator's list reads it, rather than one per row (the lane itself is not shown to members).
    recovery: recoveryByItem(ids),
    waitingOn: dependencyWaitsFor(page.workItems.filter((item) => item.status === "blocked").map((item) => item.id)),
    dateOnly: readDateOnlyOf(initDb(), ids),
    personal: onPersonalBoards(initDb(), ids),
    projects: projectsOfTodos(ids),
  };
  const workItems = page.workItems.map((item) => memberCompact(item, extras, viewer));
  // As the operator's list does: the names of the people the rows name, so a reader can say who they are.
  const members = membersNamed(workItems.map((row) => row.humanAssignee as string | null));
  return {
    workItems,
    ...(Object.keys(members).length > 0 ? { members } : {}),
    total: page.total,
    totals: page.totals,
    limit: page.limit,
    offset: page.offset,
    nextOffset: page.nextOffset,
    ...(page.matches ? { matches: page.matches } : {}),
  };
}

function memberTreeNode(node: WorkItemTreeNodePayload, viewer: Viewer): WorkItemTreeNodePayload {
  return { ...node, ...memberWorkItem(node, viewer), children: node.children.map((child) => memberTreeNode(child, viewer)) };
}

/** A subtree for a member. Spend is money the operator spent on sessions: a member reads null. */
export function memberTreePayload(payload: ReturnType<typeof workItemTreePayload>, viewer: Viewer): ReturnType<typeof workItemTreePayload> {
  return { ...payload, spendUsd: null as unknown as number, root: memberTreeNode(payload.root, viewer) };
}

/** A comment as a member reads it: the member kind derived from the stored author (before it is mapped), and no session behind it. */
export function memberComment(comment: WorkItemComment, viewer: Viewer): ReturnType<typeof outwardComment<WorkItemComment>> {
  const { sessionId: _sessionId, editedBy, ...rest } = comment;
  const label = heldAuthorLabel(initDb(), comment.sessionId);
  // Who edited it, when that was not the one who wrote it: read as an author is (a person this reader does not know is the generic member).
  return { ...outwardComment(rest as WorkItemComment), author: memberWho(comment.author, viewer), ...(label ? { authorLabel: label } : {}), ...(editedBy ? { editedBy: memberWho(editedBy, viewer) } : {}) };
}

export function memberCommentPage(page: { comments: WorkItemComment[]; total: number }, viewer: Viewer, item?: Pick<WorkItem, "id" | "rootId" | "department">): { comments: Array<ReturnType<typeof memberComment> & { decision?: DecisionWire }>; total: number } {
  const comments = page.comments.map((comment) => memberComment(comment, viewer));
  // A comment that is a decision carries it, read as this member (the Todo's board decides whether they may answer).
  const reader = item ? decisionReaderOf(viewer, item) : undefined;
  return { ...page, comments: reader ? withComments(viewer.db, comments, reader) : comments };
}

/** Event kinds that are the operator's own machinery: a member's timeline does not show them. */
const INTERNAL_EVENT_KINDS: ReadonlySet<string> = new Set([
  "session_linked", "session_detached", "session_reattached", "delegation_landed", "approval_requested", "approval_decided", "verify_result", "claim_rejected", "claim_expired",
  "respawn_guard_held", "availability_resumed", "kept_changed", "recovery_classified", "recovery_attempted",
  "recovery_exhausted", "anomaly_observed", "quiet_nudged", "quiet_escalated",
  "dispatch_scheduled", "dispatch_schedule_cancelled", "dispatch_schedule_fired", "dispatch_schedule_skipped", "dispatch_schedule_failed",
]);

/** Detail keys that name a session, a run or the surface a write came from. */
const SESSION_DETAIL_KEYS: ReadonlySet<string> = new Set([
  "runId", "runIds", "deliveryId", "sourceRef", "origin", "todoProvenance",
]);

/** Any key that names a session, at any depth (sessionId, childSessionId, releasedSessions, callerSessionId...). */
const SESSION_KEY = /session/i;

/** A key a member's event detail never carries, wherever it sits. */
function isSessionKey(key: string): boolean {
  return SESSION_DETAIL_KEYS.has(key) || SESSION_KEY.test(key);
}

/** A bare session id, or an internal identity a member never reads (a session, cron job or workflow, and a plugin in what
 *  was stored while plugins ran). */
const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTERNAL_IDENTITY = /^(session|plugin|cron|workflow):/;
/** An app's whole identity, `app:<id>`, or `app:<id>:<tail>` as a row records what made it. Only the whole value: a note
 *  may well open "app:login crashes". */
const APP_IDENTITY = /^app:[a-z0-9][a-z0-9-]{1,38}(:[0-9a-f]{12})?$/;

function memberEventActor(event: WorkItemEvent, createdBy: string, viewer: Viewer): string | null {
  // A created event records the write's source (connector, human, cron...) as its actor: the creator is the Todo's `created_by`.
  if (event.kind === "created") return memberWho(createdBy, viewer);
  if (!event.actor) return null;
  const employee = event.detail?.actorEmployee;
  if (event.actor.startsWith("session:") && typeof employee === "string" && isEmployee(employee)) return employee;
  return memberWho(event.actor, viewer);
}

const DROPPED = Symbol("dropped");

/** Whether a string in an event detail is one of those identities. */
function namesMachinery(value: string, key: string | undefined): boolean {
  if (SESSION_UUID.test(value) || INTERNAL_IDENTITY.test(value)) return true;
  // A label's name is typed by a person, and "app:billing" has the shape of an app's id.
  return key !== "labels" && APP_IDENTITY.test(value);
}

/** One string in an event detail: a department under a department key, or a Todo id anywhere, the reader may not be told of is dropped. */
function memberDetailString(value: string, viewer: Viewer, key: string | undefined): string | typeof DROPPED {
  if (key !== undefined && DEPARTMENT_KEY.test(key)) return viewer.holdsBoard(value) ? value : DROPPED;
  if (namesMachinery(value, key)) return DROPPED;
  if (isMemberIdentity(value)) return memberWho(value, viewer);
  return TODO_ID_PATTERN.test(value) && !viewer.holdsTodo(value) ? DROPPED : value;
}

/** Event detail keys whose value is a department: `department`, `movedTo`, and any `...Department`. */
const DEPARTMENT_KEY = /^(department|movedTo)$|Department$/;

/**
 * An event detail value with everything the reader may not be told taken out, at any depth, judged by value as well as
 * by key: a session key goes wherever it sits; a bare session id, or an internal identity (above), goes whatever key
 * carries it; a person reads as the actor rule says; a Todo id is kept only when that Todo is on a board the
 * reader holds (the rule relations follow); a department under a department key only when it is one of the reader's
 * boards. An array loses such entries and an object such keys.
 */
function memberDetailValue(value: unknown, viewer: Viewer, key?: string): unknown {
  if (typeof value === "string") return memberDetailString(value, viewer, key);
  if (Array.isArray(value)) return value.map((entry) => memberDetailValue(entry, viewer, key)).filter((entry) => entry !== DROPPED);
  if (!value || typeof value !== "object") return value;
  const kept: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (isSessionKey(name)) continue;
    const scrubbed = memberDetailValue(entry, viewer, name);
    if (scrubbed !== DROPPED) kept[name] = scrubbed;
    // A pair's skip still reads as one where its earlier Todo is not theirs to read.
    else if (name === "skippedFor") kept[name] = null;
  }
  return kept;
}

/**
 * The detail keys a member's timeline carries, per event kind: what the member web renders, and nothing else. Every other
 * key, and every key of a kind not listed, is dropped, whatever it holds. What is kept is then judged by value as well
 * (a Todo id the member cannot read, another board's name, a session or internal identity are dropped; a person reads
 * as the actor rule says), so an allowed key carrying something unexpected still leaks nothing.
 */
const MEMBER_DETAIL_KEYS: Readonly<Record<string, readonly string[]>> = {
  child_created: ["childId"],
  comment_added: ["commentId"],
  comment_edited: ["commentId"],
  comment_deleted: ["commentId"],
  relation_added: ["srcId", "dstId", "kind"],
  relation_removed: ["srcId", "dstId", "kind"],
  label_changed: ["labels"],
  project_changed: ["project", "from", "reason"],
  sprint_changed: ["sprint", "from", "reason"],
  attachment_added: ["attachmentId", "filename", "commentId", "supersedes"],
  attachment_removed: ["attachmentId", "filename"],
  metadata_edited: ["updatedFields"],
  status_change: ["bounce", "rounds", "note", "reason", "undoneClose", "skippedFor"],
  escalated: ["reason", "note"],
  note: ["assignee", "note", "updatedFields", "department"],
  person_changed: ["from", "to", "assigneeCleared", "reason", "withAgent"],
};

/** An assignee named on a member's timeline: the operator's reserved value, or an employee through the actor rule. */
function memberAssignee(value: unknown, viewer: Viewer): unknown {
  return value === OPERATOR_ASSIGNEE || typeof value !== "string" ? value : memberWho(value, viewer);
}

function memberEventDetail(event: WorkItemEvent, viewer: Viewer): WorkItemEvent["detail"] {
  if (!event.detail) return event.detail;
  const picked: Record<string, unknown> = {};
  for (const key of MEMBER_DETAIL_KEYS[event.kind] ?? []) {
    if (key in event.detail) picked[key] = key === "assignee" ? memberAssignee(event.detail[key], viewer) : event.detail[key];
  }
  return memberDetailValue(picked, viewer) as WorkItemEvent["detail"];
}

/**
 * An event as a member reads it, built field by field: nothing the operator's row carries passes unless it is named here.
 * A write by a board member's employee is stored as the member's, but one that goes through the calendar names the employee
 * by its slug, as any employee's is: the words are the label, and the actor is the generic `agent`, never a slug the reader has no use for.
 */
function memberEvent(event: WorkItemEvent, createdBy: string, viewer: Viewer, creatorLabel?: string): WorkItemEvent {
  const label = event.kind === "created" ? creatorLabel : heldEventLabel(initDb(), event);
  return {
    id: event.id, workItemId: event.workItemId, kind: event.kind, fromStatus: event.fromStatus, toStatus: event.toStatus,
    actor: label && event.kind !== "created" && event.actor && !isMemberIdentity(event.actor) ? "agent" : memberEventActor(event, createdBy, viewer),
    detail: memberEventDetail(event, viewer), createdAt: event.createdAt,
    ...(label ? { actorLabel: label } : {}),
  } as WorkItemEvent;
}

export function memberEvents(events: WorkItemEvent[], createdBy: string, viewer: Viewer, creatorLabel?: string): WorkItemEvent[] {
  return events.filter((event) => !INTERNAL_EVENT_KINDS.has(event.kind)).map((event) => memberEvent(event, createdBy, viewer, creatorLabel));
}

/** An attachment as a member reads it: where it sits on the gateway's disk is not theirs to know. */
export function memberAttachment(attachment: WorkItemAttachment, viewer: Viewer): Omit<WorkItemAttachment, "storagePath"> {
  const { storagePath: _storagePath, ...rest } = attachment;
  return { ...rest, uploadedBy: memberWho(attachment.uploadedBy, viewer) };
}

/** Relations to Todos on a board the member also holds: a relation must not tell them the title of a Todo they cannot open. */
function memberRelations(viewer: Viewer, item: WorkItem): WorkItemRelationView[] {
  return visibleRelations(item.id, (other) => viewer.holdsTodo(other))
    .map((relation) => ({ ...relation, createdBy: memberWho(relation.createdBy, viewer) }));
}

function membersNamed(identities: ReadonlyArray<string | null | undefined>): Record<string, { kind: "member"; displayName: string }> {
  const named: Record<string, { kind: "member"; displayName: string }> = {};
  for (const identity of identities) {
    if (isMemberIdentity(identity) && !named[identity]) named[identity] = { kind: "member", displayName: memberDisplayName(identity) };
  }
  return named;
}

function memberBlockReason(item: WorkItem, viewer: Viewer): TodoBlockReason | null {
  const reason = blockReasonOf(item, listWorkItemEvents(item.id));
  if (!reason) return null;
  // The actor goes through the same filter as an event detail value: a session identity is dropped, a member is named.
  const actor = reason.actor === null ? DROPPED : memberDetailString(reason.actor, viewer, undefined);
  return { ...reason, actor: actor === DROPPED ? null : actor };
}

/** `GET /api/member/todos/:id`: the operator's detail shape (comments and events included) minus the session fields. */
export function memberDetailPayload(viewer: Viewer, item: WorkItem, tell: MayTell = (department) => viewer.holdsBoard(department)): Record<string, unknown> {
  const told = toldEvents(memberEvents(listWorkItemEvents(item.id), item.createdBy, viewer, heldCreatorLabel(initDb(), item)), tell);
  const events = visibleEvents(told, viewer.canSeePrivate);
  const comments = memberCommentPage(commentsTail(item.id), viewer, item);
  const workItem: WorkItem & { project?: TodoProject | null } = { ...memberWorkItem(withDateOnly(initDb(), item), viewer), ...personalBoardOf(item) };
  const members = membersNamed([workItem.createdBy, workItem.humanAssignee, ...events.map((event) => event.actor), ...comments.comments.map((comment) => comment.author)]);
  const stop = item.status === "blocked" ? readStopCause(initDb(), item.id) ?? {} : {};
  return {
    workItem,
    spendUsd: null,
    events,
    comments,
    ...(Object.keys(members).length > 0 ? { members } : {}),
    relations: memberRelations(viewer, item),
    labels: memberLabels(getWorkItemLabels(item.id), viewer),
    sprint: getWorkItemSprint(item.id),
    project: workItem.project,
    kept: false,
    attentionLane: null,
    reviewAddressee: reviewAddressee(item),
    // The reason a blocked Todo states. A member who reads this Todo reads its comments above, so the blocker comment's
    // text is theirs too; who stated it goes through the same actor rule as every other author.
    blockReason: memberBlockReason(item, viewer),
    ...openDecisionField(item, () => decisionReaderOf(viewer, item)),
    ...stop,
    ...memberWaitingOn(dependencyWaitOn(item.id), viewer),
  };
}

export function memberAttachments(workItemId: string, includeSuperseded: boolean, viewer: Viewer): Array<Omit<WorkItemAttachment, "storagePath">> {
  return listAttachments(workItemId, { includeSuperseded }).map((attachment) => memberAttachment(attachment, viewer));
}
