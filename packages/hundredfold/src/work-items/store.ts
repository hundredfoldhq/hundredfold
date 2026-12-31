import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { initDb } from '../shared/db.js';
import { loadConfig } from '../shared/config.js';
import { CONFIG_PATH } from '../shared/paths.js';
import { assertDepartmentTakesNewTodos, usableDefaultDepartment } from './department-archive.js';
import { assertCreateMayFile, projectEditChanges, projectIdOfTodo, settleProject, settleProjectAfterEdit } from './project-membership.js';
import { assertTodoDepartmentAllowed, resolveTodoDepartmentPolicy, type TodoDepartmentPolicy } from '../shared/todo-departments-config.js';
import { parseTodoId, resolveTodoIdPrefix } from './id.js';
import { resolveDepartmentPrefix, resolveSubtaskDepartment } from './departments.js';
import { isPrivacyBoard } from '../calendar/privacy/private-board.js';
import { assertCreateMayHold, assertSessionMayLink, guardWorkItemUpdate } from './department-guard.js';
import { canonicalUpdateFingerprint, idempotencyKeyDigest, UPDATE_FIELD_COLUMNS, updateChangesItem } from './update-fields.js';
import { allocateWorkItemId, useWorkItemAllocationClaim } from './migrate.js';
import { actorSession, createdEventDetail, onBehalfOf, type WriteOrigin } from './origin.js';
import { HOME_SCOPE_SQL, KEPT_EXISTS_SQL } from './kept.js';
import { sprintFilterCondition } from './sprints-schema.js';
import { isNoSprint, placeNewTodoInTxn, subTaskSprintRefusal } from './sprint-membership.js';
import { dateCondition, matchConditions, type DateFilter, type MatchFilter } from './list-match-filters.js';
import { HUMAN_ASSIGNEE_COLUMN_SQL, HUMAN_ASSIGNEE_EXPR_SQL, storedTodoPerson } from './todo-people.js';
import { planOwnership, writeOwnership } from './person-write.js';
import { boardPersonRefusal, fillBoardPerson, landingOwner, treeOf } from './board-person.js';
import { applyStartAtEdit, assertTodoDateOrder, START_AT_COLUMN_SQL, startAtInstant, writeWorkItemStartAt } from './start-date.js';
import { toWorkItemLinkRole, type WorkItemLinkRole } from './link-role.js';
import { searchWorkItemIds, workItemMatchReasons, type WorkItemMatch } from './search.js';
import type { WorkItemEventKind } from './event-log.js';
import { OPERATOR_ASSIGNEE, UNASSIGNED_FILTER } from './operator-assignee.js';
import { tapBoardEvent } from './board-event-tap.js';
import { REVIEW_ADDRESSEE_REASON_PREFIX } from './recovery.js';
import { unansweredOperatorTagSql } from './operator-tag.js';
import { dependencyWaitSql } from './dependency-wait.js';
import { DETACHED_SPEND_ROWS_SQL } from './todo-detachments-schema.js';
import { applyDateOnly, dateOnlyChanges } from '../calendar/precision.js';
import { deadlineAttentionSql } from '../calendar/attention.js';
import { keepLinkMark } from "../calendar/privacy/marks.js";
import { keepTodoPeople } from "../notes/human/chat-people.js";
import { LEGACY_PORTAL_NAME } from "../shared/brand.js";
import { decisionsTableExists } from '../decisions/store.js';
import { recordText, type TextWriters } from '../notes/human/authors.js';

/**
 * Work-item store — the substrate of the Todos ledger (GRS-002, elevated by
 * GRS-021a design §1).
 *
 * A work item ("Todo" in surface language) is the durable unit of intended
 * work; a session is one execution attempt against it (linked via the nullable
 * `sessions.work_item_id` FK). This module and the guarded
 * `work-items/transitions.ts` are the ONLY write paths.
 *
 * GRS-021a additions: the 8-status vocabulary + 7-value provenance enum
 * (`migrate.ts` owns the DDL + rebuild), rounds, budget (spend is NEVER
 * stored — always derived live from linked sessions' total_cost), and the
 * append-only `work_item_events` audit.
 *
 * The `acceptance` and `verify_policy` columns are retired: they stay in the
 * DDL so existing rows keep their data, but nothing reads or writes them.
 * Acceptance criteria belong in the body.
 *
 * Trust the DB, not just TS callers: status/priority/source are enforced by
 * CHECK constraints and machine-minted idempotency by a partial UNIQUE index
 * (DDL in `migrate.ts`).
 */

/** The statuses the gateway writes. The CHECK still admits the retired `assigned`
 *  and `escalated`; the boot migration (`retired-statuses.ts`) moves those rows. */
export type WorkItemStatus =
  | 'backlog'
  | 'executing'
  | 'in_review'
  | 'done'
  | 'blocked'
  | 'cancelled';
export type WorkItemSource = 'human' | 'delegation' | 'cron' | 'workflow' | 'session' | 'connector' | 'goal';

/** Statuses that close an item — writes stamp/clear `closed_at` on these. */
const CLOSED_STATUSES: ReadonlySet<WorkItemStatus> = new Set<WorkItemStatus>(['done', 'cancelled']);
/** Sticky terminals (design §1.1): the reconciler never derives an item OUT of
 *  these, and leaving one is the operator's decision — `done`/`cancelled` are
 *  decisions, not states session churn may undo. */
export const STICKY_STATUSES: ReadonlySet<WorkItemStatus> = new Set<WorkItemStatus>(['done', 'cancelled']);

/** Whether a clean settle closes the item without operator review. Machine
 *  pulses (one cron fire each) are trusted; everything a mind delegates or
 *  Todos goes to the operator, legacy `workflow` provenance included. */
export function autoClosesOnSuccess(item: Pick<WorkItem, 'source'>): boolean {
  return item.source === 'cron';
}

export interface WorkItem {
  id: string;
  title: string;
  body: string | null;
  status: WorkItemStatus;
  department: string | null;
  assignee: string | null;
  /** The person responsible, `@operator` or `user:<id>`: the `todo_people` row, else the operator when `assignee` is. Held beside the agent, not instead of it. */
  humanAssignee: string | null;
  /** Who asked for this item: 'operator', an employee slug, or 'system'. */
  createdBy: string;
  /** Sub-task tree (Todos v2): parent link, denormalized root, and depth 0..3. */
  parentId: string | null;
  rootId: string;
  depth: number;
  dueAt: string | null;
  /** Nothing starts it before this ISO instant (start-date.ts). */
  startAt: string | null;
  priority: number;
  /** Nullable manual order key. Lower ranked values render first. */
  rank: number | null;
  /** Monotonic row revision used for whole-Todo optimistic concurrency. */
  version: number;
  source: WorkItemSource;
  sourceRef: string | null;
  /** Times the operator has sent this item back from review. A count only:
   *  nothing caps it. */
  rounds: number;
  budgetUsd: number | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface CreateWorkItemInput {
  title: string;
  body?: string | null;
  status?: WorkItemStatus;
  department?: string | null;
  assignee?: string | null;
  /** The caller will put a session that is no member of any dedicated department to work on it, so the create is refused in one. */
  workedByNonMember?: boolean;
  /** Creator identity; defaults to 'operator' for source=human, 'system' otherwise. */
  createdBy?: string;
  /** Create as a sub-task of an existing Todo (depth ≤ 3). Department is
   *  inherited from the parent when not given explicitly. */
  parentId?: string | null;
  /** Optional ISO 8601 deadline. */
  dueAt?: string | null;
  /** Optional ISO 8601 instant before which nothing starts it. */
  startAt?: string | null;
  /** `dueAt` or `startAt` names a whole day, not a time (calendar/precision.ts). */
  dueDateOnly?: boolean;
  startDateOnly?: boolean;
  /** The zone of whoever is writing the dates, which the order rule reads a time's day in (start-date.ts). UTC when absent. */
  dateZone?: () => string;
  priority?: number;
  source?: WorkItemSource;
  /**
   * Stable key for machine-minted items (e.g. `cron:<jobId>:<fireIso>`,
   * `workflow:<defId>:<runId>`). When set, `createWorkItem` is idempotent on
   * `(source, sourceRef)` — a repeat insert returns the existing row instead of
   * creating a duplicate. NULL refs never collide.
   */
  sourceRef?: string | null;
  budgetUsd?: number | null;
  /**
   * The sprint a top-level Todo is placed in, in the create's own transaction. Left out it is
   * the active sprint (unless `gateway.todoDefaultSprint` is false, or none is running: then no
   * sprint, no error). A sprint id, name or `active` names one; `null` or `none` is no sprint.
   * Not applied when the create returns an existing Todo (an idempotent replay). A sub-task
   * follows its root and takes none: the default skips it and naming one is refused.
   */
  sprint?: string | null;
  /** Who the `sprint_changed` event is attributed to; defaults to the creator. */
  sprintActor?: string;
  /** The project of its department a root is filed in (project-membership.ts). A sub-Todo follows its root and takes
   *  none: naming one, or null for none, is refused. */
  projectId?: string | null;
  origin?: WriteOrigin;
  /** The board a board member filed a root Todo on, kept on its `created` event: where a board member's creator access is anchored. */
  createdOnBoard?: string;
  /** The session behind the write, when the actor is not the session's own name (a board member's employee writes as its member): kept beside the actor on the events this create causes on other Todos. */
  actorSessionId?: string;
}

export interface ListWorkItemsFilter {
  status?: WorkItemStatus;
  department?: string;
  /** The agent slot: an employee, `@operator`, or `@unassigned` for none. */
  assignee?: string;
  /** The person slot (`@operator` or `user:<id>`), as `humanAssignee` reads: the stored person, else the operator when
   *  the agent slot is. `@unassigned` matches Todos with no person. Several, comma-separated, match any of them (the
   *  operator's "Me" with one owner account is `@operator,user:<owner>`). Composes with `assignee` (AND). */
  humanAssignee?: string;
  source?: WorkItemSource;
  needsAttentionFor?: string;
  /** The queue is the operator's own: blocked Todos assigned to `@operator`, or to nobody, count too. */
  needsAttentionOperator?: boolean;
  /** Exact creator identity (`created_by`). */
  createdBy?: string;
  /** Direct children of this Todo. */
  parentId?: string;
  /** Whole family sharing this root Todo. */
  rootId?: string;
  /** Every Todo strictly below this one (children, grandchildren, …), never the Todo itself. */
  descendantOf?: string;
  /** Only Todos whose root sits in this department: a Todo's scope is its root's (FR-002). */
  rootDepartment?: string;
  /** The departments a `project` condition names. The query does not read it: a private board asked for this way is named. */
  projectBoards?: readonly string[];
  /** Boards to leave out, by their root's department: the private boards this reader may not see. */
  excludeBoards?: readonly string[];
  /** Only tree roots (parentless items). */
  rootsOnly?: boolean;
  /** Board scopes — `kept`: pinned. `home`: pinned OR operator-created. */
  kept?: boolean;
  home?: boolean;
  /** Items carrying this label, matched by exact label id (`lbl_…`) or stored
   *  (normalized kebab-case) name — callers normalize display names first. */
  label?: string;
  /** Items in this sprint (a sub-task reads its root's): id, name, `active` or `none`. A list matches
   *  an item in any of them (OR); an empty list is no filter. */
  sprint?: string | readonly string[];
  /** Several values per field, each entry any-of (or none-of with `not`); entries AND with each other and with
   *  every other filter. */
  match?: readonly MatchFilter[];
  /** Where the start date or due date falls, already resolved to plain bounds (list-match-filters.ts). */
  start?: DateFilter;
  due?: DateFilter;
  /** Free text, matched by the FTS5 indexes over title, body and comments. Relevance-ordered, exact Todo id first. */
  text?: string;
  /** Inclusive ISO timestamp bounds over `updated_at`. */
  since?: string;
  until?: string;
  /** `closed`: newest-closed first (the time each Todo entered its current status, `updated_at` when the
   *  log has none), ignoring manual rank. For done and cancelled lists, where a leftover rank from the
   *  Todo's open days and a later comment must not bury recently closed work.
   *  `kept`: the manual order, with the Todos the operator kept (pinned) in front of the rest, so a
   *  board column pages pinned-first. Rank orders each of the two groups on its own. */
  order?: 'closed' | 'kept';
  /** Cap rows in SQL (LIMIT) instead of the caller slicing after a full-table load. */
  limit?: number;
  /** Zero-based row offset, applied after the canonical ordering. */
  offset?: number;
}

export interface SearchWorkItemsFilter extends ListWorkItemsFilter {}

export type WorkItemTotals = Record<WorkItemStatus, number>;

export interface WorkItemPage {
  workItems: WorkItem[];
  /** Exact count matching the filters, before LIMIT/OFFSET. */
  total: number;
  /** Exact matching counts by raw stored status, before LIMIT/OFFSET. */
  totals: WorkItemTotals;
  limit: number;
  offset: number;
  nextOffset: number | null;
  /** Why each returned Todo matched, best reason first, keyed by Todo id.
   *  Present only when the query carried `text`. */
  matches?: Record<string, WorkItemMatch[]>;
}

function rowToWorkItem(row: Record<string, unknown>): WorkItem {
  return {
    id: row.id as string,
    title: row.title as string,
    body: (row.body as string) ?? null,
    status: row.status as WorkItemStatus,
    department: (row.department as string) ?? null,
    assignee: (row.assignee as string) ?? null,
    humanAssignee: (row.human_assignee as string) ?? null,
    createdBy: row.created_by as string,
    parentId: (row.parent_id as string) ?? null,
    rootId: row.root_id as string,
    depth: (row.depth as number) ?? 0,
    dueAt: (row.due_at as string) ?? null,
    startAt: (row.start_at as string) ?? null,
    priority: row.priority as number,
    rank: (row.rank as number) ?? null,
    version: row.version as number,
    source: row.source as WorkItemSource,
    sourceRef: (row.source_ref as string) ?? null,
    rounds: (row.rounds as number) ?? 0,
    budgetUsd: (row.budget_usd as number) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    closedAt: (row.closed_at as string) ?? null,
  };
}

/** True only for a UNIQUE-constraint violation — NOT a CHECK violation (those must
 *  still surface as errors, e.g. an invalid status). better-sqlite3 sets `.code`. */
function isUniqueConstraintError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/* ── Events (append-only audit, design §1.2) ────────────────────────────────── */

export interface WorkItemEvent {
  id: string;
  workItemId: string;
  kind: WorkItemEventKind;
  fromStatus: WorkItemStatus | null;
  toStatus: WorkItemStatus | null;
  actor: string | null;
  /** Parsed JSON payload (critique text, session id, policy note, …). */
  detail: Record<string, unknown> | null;
  createdAt: string;
  /** As `AppendWorkItemEventInput.startMoved`: only on the event as it is written, never on one read back. */
  startMoved?: boolean;
}

export interface AppendWorkItemEventInput {
  workItemId: string;
  kind: WorkItemEventKind;
  fromStatus?: WorkItemStatus | null;
  toStatus?: WorkItemStatus | null;
  actor?: string | null;
  detail?: Record<string, unknown> | null;
  /** The write behind a scheduled dispatch's event moved the Todo's start date too. Told to whoever follows the trail
   * (the board hooks) and not stored, so the history reads as it did. */
  startMoved?: boolean;
  /** `state` advances the Todo revision for a standalone operator-visible note
   * or verification result. `companion` records the audit for a row mutation
   * that already advanced it. `audit` is telemetry/visibility only. */
  versionEffect?: 'state' | 'companion' | 'audit';
}

/** Append one audit event. Callers inside a transaction compose naturally
 *  (better-sqlite3 nests via savepoints). Never throws on payload shape — the
 *  detail is stringified verbatim. */
export function appendWorkItemEvent(input: AppendWorkItemEventInput): WorkItemEvent {
  const db = initDb();
  const workItemId = parseTodoId(input.workItemId);
  const now = new Date().toISOString();
  const event: WorkItemEvent = {
    id: `wie_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    workItemId,
    kind: input.kind,
    fromStatus: input.fromStatus ?? null,
    toStatus: input.toStatus ?? null,
    actor: input.actor ?? null,
    detail: input.detail ?? null,
    createdAt: now,
    ...(input.startMoved ? { startMoved: true } : {}),
  };
  const versionEffect = input.versionEffect
    ?? (input.kind === 'note' || input.kind === 'verify_result' ? 'state' : 'companion');
  const txn = db.transaction((): WorkItemEvent => {
    if (versionEffect === 'state') {
      const touched = db.prepare('UPDATE work_items SET updated_at = ?, version = version + 1 WHERE id = ?').run(now, input.workItemId);
      if (touched.changes === 0) throw new Error('cannot append state event for an unknown Todo');
    }
    db.prepare(
      `INSERT INTO work_item_events (id, work_item_id, kind, from_status, to_status, actor, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.id,
      event.workItemId,
      event.kind,
      event.fromStatus,
      event.toStatus,
      event.actor,
      event.detail ? JSON.stringify(event.detail) : null,
      event.createdAt,
    );
    return event;
  });
  const written = txn();
  tapBoardEvent(written);
  return written;
}

/** Reading the trail back lives in event-log.ts, along with the actors whose
 *  writes are derived rather than declared. Re-exported here so the audit
 *  surface stays one import for every caller. */
export {
  RECONCILER_ACTOR,
  WORKFLOW_RUN_ACTOR,
  isBlockDeclared,
  isReviewBounceDeclared,
  listWorkItemEvents,
  listWorkItemEventsForItems,
} from './event-log.js';
export type { WorkItemEventKind } from './event-log.js';

/** The sub-task depth cap (a root is depth 0). */
export const MAX_SUBTASK_DEPTH = 3;

/* ── Create / read ──────────────────────────────────────────────────────────── */

/**
 * Create a work item (status defaults to `backlog`, source to `human`).
 * Idempotent for machine-minted items: when `sourceRef` is set and a row already
 * exists for that `(source, sourceRef)` pair, the existing row is returned
 * unchanged — a repeat for the same key never duplicates AND never re-appends a
 * `created` event. The check+insert(+event) runs in one transaction; if a
 * concurrent writer wins the `(source, source_ref)` race between our SELECT and
 * INSERT, the UNIQUE violation is caught and we re-select the winner's row.
 * Invalid enum values are rejected by the table's CHECK constraints.
 */
export function createWorkItem(input: CreateWorkItemInput, { writers }: { writers?: TextWriters } = {}): WorkItem {
  const db = initDb();
  const now = new Date().toISOString();
  // Before the allocator: a refused create must not burn a Todo number.
  const startAt = startAtInstant(input.startAt);
  assertTodoDateOrder({ startAt, dueAt: input.dueAt, startDateOnly: input.startDateOnly, dueDateOnly: input.dueDateOnly }, input.dateZone?.());
  // The burn commits before the create. An idempotent hit or a lost race discards the
  // claim and leaves a permanent gap in the company Todo sequence, which is valid by design.
  // A configless disposable/test home retains the historical JIN default. Once a
  // real config exists, malformed configuration must still fail closed rather than
  // silently allocating from the wrong company namespace.
  let parent: WorkItem | undefined;
  if (input.parentId) {
    parent = getWorkItem(input.parentId);
    if (!parent) throw new Error(`parent Todo ${input.parentId} not found`);
    // Closed parents refuse new children (the roll-up gate would otherwise be
    // violable by construction order). A blocked parent stays creatable-under:
    // decomposing it into sub-tasks is a legitimate part of resolving it.
    if (parent.status === 'done' || parent.status === 'cancelled') {
      throw new Error(`parent Todo ${parent.id} is ${parent.status} — sub-Todos cannot be added under a closed Todo`);
    }
    if (parent.depth >= MAX_SUBTASK_DEPTH) {
      throw new Error(`parent Todo ${parent.id} is at depth ${parent.depth} — the sub-Todo tree is capped at depth ${MAX_SUBTASK_DEPTH}`);
    }
    if (typeof input.sprint === 'string' && !isNoSprint(input.sprint)) {
      throw new Error(subTaskSprintRefusal('a new sub-Todo cannot take its own sprint', parent.rootId));
    }
  }
  const companyPrefix = resolveCompanyPrefix();
  const departmentPolicy = resolveTodoDepartments();
  // Only a department the caller names is checked: a sub-task inheriting a
  // parent classified before the policy existed stays with its parent. Under a
  // policy with a default, nothing lands unclassified in the company namespace.
  if (input.department !== undefined && !(input.department && isPrivacyBoard(db, input.department))) assertTodoDepartmentAllowed(departmentPolicy, input.department);
  const named = resolveSubtaskDepartment(parent, input.department, getWorkItem);
  const department = named ?? usableDefaultDepartment(db, departmentPolicy?.defaultDepartment);
  // Every create path lands here — routes, MCP, delegation, cron, apps — and a
  // sub-task inheriting an archived parent's department is a new Todo in it too.
  assertDepartmentTakesNewTodos(db, department);
  assertCreateMayHold(db, parent, department, input);
  assertCreateMayFile(db, parent, department, input.projectId);
  const prefix = department ? resolveDepartmentPrefix(db, department, companyPrefix) : companyPrefix;
  const claim = allocateWorkItemId(db, now, prefix);
  const id = claim.id;
  const status: WorkItemStatus = input.status ?? 'backlog';
  const source: WorkItemSource = input.source ?? 'human';
  const sourceRef = input.sourceRef ?? null;
  const priority = input.priority ?? 2;
  const closedAt = CLOSED_STATUSES.has(status) ? now : null;
  const createdBy = input.createdBy ?? (source === 'human' ? 'operator' : 'system');

  const selectExisting = (): WorkItem | undefined => {
    const row = db
      .prepare(`SELECT work_items.*, ${START_AT_COLUMN_SQL}, ${HUMAN_ASSIGNEE_COLUMN_SQL} FROM work_items WHERE source = ? AND source_ref = ?`)
      .get(source, sourceRef) as Record<string, unknown> | undefined;
    return row ? rowToWorkItem(row) : undefined;
  };

  const txn = db.transaction((): WorkItem => {
    if (sourceRef !== null) {
      const existing = selectExisting();
      if (existing) return existing;
    }
    try {
      db.prepare(
        `INSERT INTO work_items
           (id, title, body, status, department, assignee, created_by, parent_id, root_id, depth, due_at,
            priority, source, source_ref, budget_usd, created_at, updated_at, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.title,
        input.body ?? null,
        status,
        department,
        input.assignee ?? null,
        createdBy,
        parent?.id ?? null,                       // parent_id
        parent ? parent.rootId : id,              // root_id
        parent ? parent.depth + 1 : 0,            // depth
        input.dueAt ?? null,
        priority,
        source,
        sourceRef,
        input.budgetUsd ?? null,
        now,
        now,
        closedAt,
      );
    } catch (err) {
      // Lost the idempotency race — another writer inserted the same key. Return
      // theirs rather than surfacing a constraint error. CHECK violations (bad
      // status/priority/source) are NOT unique errors, so they still throw.
      if (sourceRef !== null && isUniqueConstraintError(err)) {
        const existing = selectExisting();
        if (existing) return existing;
      }
      throw err;
    }
    recordText(db, { kind: 'todo', ref: id }, null, [input.title, input.body], writers);
    if (startAt) writeWorkItemStartAt(db, id, startAt);
    applyDateOnly(db, id, input);
    // On a personal board the owner is the person from the start, before the `created` event that calendars react to.
    fillBoardPerson(db, [id], { setBy: createdBy });
    appendWorkItemEvent({ workItemId: id, kind: 'created', toStatus: status, actor: source, detail: createdEventDetail(sourceRef, input.origin, input.createdOnBoard) });
    // Only a Todo this call inserted is placed: the early returns above hand back an existing one untouched.
    if (!parent) placeNewTodoInTxn(db, id, input.sprint, todoDefaultSprintEnabled, { actor: input.sprintActor ?? input.createdBy ?? source, origin: input.origin });
    if (input.projectId !== undefined) settleProject(db, { id, before: null, named: input.projectId, actor: input.createdBy ?? source, origin: input.origin, versionEffect: 'state' });
    if (parent) {
      // Re-verify the parent under the write lock before auditing the link.
      const liveParent = db.prepare('SELECT depth FROM work_items WHERE id = ?').get(parent.id) as { depth: number } | undefined;
      if (!liveParent) throw new Error(`parent Todo ${parent.id} disappeared during create`);
      appendWorkItemEvent({
        workItemId: parent.id,
        kind: 'child_created',
        actor: input.createdBy ?? source,
        detail: { childId: id, ...actorSession(input.actorSessionId) },
        versionEffect: 'state',   // bump the parent so tree views resort
      });
    }
    return getWorkItem(id)!;
  });
  return useWorkItemAllocationClaim(db, claim, () => txn());
}

/** The company Todo namespace: derived from configured company name, or the
 *  explicit `portal.companyPrefix` override; configless homes keep `JIN`. */
export function resolveCompanyPrefix(): string {
  const portal = fs.existsSync(CONFIG_PATH) ? loadConfig().portal : undefined;
  return resolveTodoIdPrefix(portal?.companyName ?? LEGACY_PORTAL_NAME, portal?.companyPrefix);
}

/** `gateway.todoDefaultSprint`: on unless the config says false (and always on in a configless home). */
function todoDefaultSprintEnabled(): boolean {
  return !fs.existsSync(CONFIG_PATH) || loadConfig().gateway?.todoDefaultSprint !== false;
}

/** The closed-department policy (`gateway.todoDepartments`, JIN-1), or null
 *  when departments are open — including in a configless home, or a config
 *  with no `gateway:` block, which validateConfigShape allows. */
export function resolveTodoDepartments(): TodoDepartmentPolicy | null {
  return fs.existsSync(CONFIG_PATH) ? resolveTodoDepartmentPolicy(loadConfig().gateway?.todoDepartments) : null;
}

/** Register a department in the registry if it is not there yet (review F2):
 *  EVERY write that lands a non-null department calls this inside its own
 *  transaction, so /api/departments can never omit a department that holds
 *  live Todos. Items keep their birth ID prefix — this only mints the row. */
export function ensureDepartmentRegistered(slug: string | null | undefined): void {
  if (typeof slug !== 'string' || !slug) return;
  resolveDepartmentPrefix(initDb(), slug, resolveCompanyPrefix());
}

export function getWorkItem(id: string): WorkItem | undefined {
  const db = initDb();
  const todoId = parseTodoId(id);
  const row = db.prepare(`SELECT work_items.*, ${START_AT_COLUMN_SQL}, ${HUMAN_ASSIGNEE_COLUMN_SQL} FROM work_items WHERE id = ?`).get(todoId) as Record<string, unknown> | undefined;
  return row ? rowToWorkItem(row) : undefined;
}

/** Read a bounded set of Todos in caller order with one row query. Unknown
 * ids are omitted. */
export function getWorkItems(ids: readonly string[]): WorkItem[] {
  const requestedIds = [...new Set(ids.map((id) => parseTodoId(id)))];
  if (requestedIds.length === 0) return [];
  const db = initDb();
  const placeholders = requestedIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT work_items.*, ${START_AT_COLUMN_SQL}, ${HUMAN_ASSIGNEE_COLUMN_SQL} FROM work_items WHERE id IN (${placeholders})`)
    .all(...requestedIds) as Record<string, unknown>[];
  const byId = new Map(rows.map(rowToWorkItem).map((item) => [item.id, item]));
  return requestedIds.flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
}

/** Look up a machine-minted item by its stable key — how the workflow bridge
 *  resolves a run's Todo without threading ids through the driver. */
export function getWorkItemBySourceRef(source: WorkItemSource, sourceRef: string): WorkItem | undefined {
  const db = initDb();
  const row = db
    .prepare(`SELECT work_items.*, ${START_AT_COLUMN_SQL}, ${HUMAN_ASSIGNEE_COLUMN_SQL} FROM work_items WHERE source = ? AND source_ref = ?`)
    .get(source, sourceRef) as Record<string, unknown> | undefined;
  return row ? rowToWorkItem(row) : undefined;
}

export const WORK_ITEM_STATUS_VALUES: readonly WorkItemStatus[] = [
  'backlog',
  'executing',
  'in_review',
  'done',
  'blocked',
  'cancelled',
];

/** Filter keys that are a plain equality on the column they name. */
const EQUALITY_FILTERS = [['status', 'status'], ['department', 'department'], ['assignee', 'assignee'],
  ['source', 'source'], ['createdBy', 'created_by']] as const;

function workItemWhere(filter: ListWorkItemsFilter, textIds?: readonly string[]): { sql: string; values: unknown[] } {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (textIds) {
    conditions.push('work_items.id IN (SELECT value FROM json_each(?))');
    values.push(JSON.stringify(textIds));
  }
  for (const [key, column] of EQUALITY_FILTERS) {
    const value = filter[key];
    if (!value) continue;
    if (key === 'assignee' && value === UNASSIGNED_FILTER) {
      conditions.push(`${column} IS NULL`);
      continue;
    }
    conditions.push(`${column} = ?`);
    values.push(value);
  }
  if (filter.humanAssignee) {
    const people = [...new Set(filter.humanAssignee.split(',').map((person) => person.trim()).filter(Boolean))];
    const named = people.filter((person) => person !== UNASSIGNED_FILTER);
    const either: string[] = [];
    if (people.includes(UNASSIGNED_FILTER)) either.push(`${HUMAN_ASSIGNEE_EXPR_SQL} IS NULL`);
    if (named.length > 0) {
      either.push(`${HUMAN_ASSIGNEE_EXPR_SQL} IN (${named.map(() => '?').join(', ')})`);
      values.push(...named);
    }
    // Only commas: no person named, so it matches nothing rather than everything.
    conditions.push(either.length > 0 ? `(${either.join(' OR ')})` : '0');
  }
  if (filter.parentId) {
    conditions.push('parent_id = ?');
    values.push(parseTodoId(filter.parentId));
  }
  if (filter.rootId) {
    conditions.push('root_id = ?');
    values.push(parseTodoId(filter.rootId));
  }
  if (filter.descendantOf) {
    // Walks parent_id downward from the anchor; an unknown anchor walks nothing, so the list is empty, not an error.
    conditions.push(
      'work_items.id IN (WITH RECURSIVE below(id) AS (SELECT id FROM work_items WHERE parent_id = ? UNION SELECT w.id FROM work_items w JOIN below ON w.parent_id = below.id) SELECT id FROM below)',
    );
    values.push(parseTodoId(filter.descendantOf));
  }
  if (filter.rootDepartment) {
    conditions.push('work_items.root_id IN (SELECT scope_root.id FROM work_items scope_root WHERE scope_root.department = ?)');
    values.push(filter.rootDepartment);
  }
  if (filter.excludeBoards && filter.excludeBoards.length > 0) {
    conditions.push('work_items.root_id NOT IN (SELECT hidden_root.id FROM work_items hidden_root WHERE hidden_root.department IN (SELECT value FROM json_each(?)))');
    values.push(JSON.stringify(filter.excludeBoards));
  }
  if (filter.rootsOnly) conditions.push('parent_id IS NULL');
  if (filter.kept) conditions.push(KEPT_EXISTS_SQL);
  if (filter.home) conditions.push(HOME_SCOPE_SQL);
  if (filter.label) {
    conditions.push(
      'EXISTS (SELECT 1 FROM work_item_labels wil JOIN labels l ON l.id = wil.label_id WHERE wil.work_item_id = work_items.id AND (l.id = ? OR l.name = ?))',
    );
    values.push(filter.label, filter.label);
  }
  if (filter.sprint && filter.sprint.length > 0) {
    const sprint = sprintFilterCondition(filter.sprint);
    conditions.push(sprint.sql);
    values.push(...sprint.values);
  }
  for (const condition of matchConditions(filter.match ?? [])) {
    conditions.push(condition.sql);
    values.push(...condition.values);
  }
  for (const field of ['start', 'due'] as const) {
    const date = filter[field];
    if (!date) continue;
    const condition = dateCondition(field, date);
    conditions.push(condition.sql);
    values.push(...condition.values);
  }
  if (filter.needsAttentionFor) {
    // A blocked Todo held by the caller, or one recovery routed to a human; the operator's own queue
    // adds blocked Todos held by @operator or by nobody (a Dispatcher dead end), and blocked Todos whose
    // `@operator` tag is still unanswered, whoever holds them (`operator-tag.ts`). An unexpired
    // park is a clock-wait and leaves this set outright; an unreadable one is not a park.
    // A review addressed to an employee (the parent's owner) waits on that employee, not on a person's inbox: its row is left out, and the parent surfaces if its owner never acts.
    // A recovery row only counts while the Todo is in a status the sweep visits — the sweep
    // statuses are RECOVERY_SWEPT_STATUSES in work-items/recovery.ts; keep this list in step with it.
    // A dependency wait (`dependency-wait.ts`) is on other work, not on a person, and is left out whatever recovery says of it.
    // A Todo blocked on an open decision waits on the operator whoever it is assigned to: only the operator can answer it.
    // A read never creates the table: until a decision has been asked there is none, and nothing is waiting on one.
    const openDecision = decisionsTableExists(initDb())
      ? "EXISTS (SELECT 1 FROM decisions dec WHERE dec.work_item_id = work_items.id AND dec.state = 'open')"
      : '0';
    const operatorTag = filter.needsAttentionOperator
      ? ` OR (status = 'blocked' AND ${unansweredOperatorTagSql(initDb(), 'work_items')})`
      : '';
    conditions.push(
      `((((((assignee IN (?, ?) OR (? = 1 AND assignee IS NULL)) AND status = 'blocked') OR (? = 1 AND status = 'blocked' AND ${openDecision}) OR EXISTS (SELECT 1 FROM work_item_recovery rec WHERE rec.work_item_id = work_items.id AND rec.lane IN ('recovering', 'manager') AND rec.reason NOT LIKE ? AND work_items.status IN ('executing', 'in_review', 'blocked'))${operatorTag}) AND NOT EXISTS (SELECT 1 FROM work_item_stop_cause sc WHERE sc.work_item_id = work_items.id AND strftime('%s', sc.parked_until) > strftime('%s', ?) AND NOT EXISTS (SELECT 1 FROM work_item_recovery rec2 WHERE rec2.work_item_id = work_items.id AND rec2.lane IN ('recovering', 'manager')))) AND NOT ${dependencyWaitSql('work_items')})${filter.needsAttentionOperator ? ` OR ${deadlineAttentionSql()}` : ''})`,
    );
    const operatorQueue = filter.needsAttentionOperator ? 1 : 0;
    values.push(filter.needsAttentionFor, filter.needsAttentionOperator ? OPERATOR_ASSIGNEE : filter.needsAttentionFor, operatorQueue, operatorQueue, `${REVIEW_ADDRESSEE_REASON_PREFIX}%`, new Date().toISOString());
  }
  if (filter.since) {
    conditions.push('updated_at >= ?');
    values.push(filter.since);
  }
  if (filter.until) {
    conditions.push('updated_at <= ?');
    values.push(filter.until);
  }
  return {
    sql: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    values,
  };
}

/** Newest-closed first: the latest event that moved the Todo into the status it is in now. */
const CLOSED_ORDER_SQL = `COALESCE((SELECT MAX(e.created_at) FROM work_item_events e WHERE e.work_item_id = work_items.id AND e.kind IN ('status_change', 'created') AND e.to_status = work_items.status), work_items.updated_at) DESC`;

/** Paginated, deterministic AND-composed Todo query. Counts are computed from
 * the identical WHERE clause before pagination, so a capped page can never
 * masquerade as the full ledger. */
export function queryWorkItems(filter: ListWorkItemsFilter = {}): WorkItemPage {
  const db = initDb();
  const textIds = filter.text ? searchWorkItemIds(db, filter.text) : null;
  const { sql: where, values } = workItemWhere(filter, textIds ?? undefined);
  const limit = typeof filter.limit === 'number' && Number.isFinite(filter.limit)
    ? Math.max(0, Math.floor(filter.limit))
    : 20;
  const offset = typeof filter.offset === 'number' && Number.isFinite(filter.offset)
    ? Math.max(0, Math.floor(filter.offset))
    : 0;
  // Relevance leads only when text was given; otherwise the order is byte-identical to before, and it still breaks relevance ties.
  const relevance = textIds ? '(SELECT key FROM json_each(?) WHERE value = work_items.id) ASC, ' : '';
  const orderValues = textIds ? [JSON.stringify(textIds)] : [];
  const order = filter.order === 'closed'
    ? CLOSED_ORDER_SQL
    : `${filter.order === 'kept' ? `${KEPT_EXISTS_SQL} DESC, ` : ''}(rank IS NULL) ASC, rank ASC, updated_at DESC`;
  const rows = db
    .prepare(`SELECT work_items.*, ${START_AT_COLUMN_SQL}, ${HUMAN_ASSIGNEE_COLUMN_SQL} FROM work_items ${where} ORDER BY ${relevance}${order}, created_at DESC, id ASC LIMIT ? OFFSET ?`)
    .all(...values, ...orderValues, limit, offset) as Record<string, unknown>[];
  const counts = db
    .prepare(`SELECT status, COUNT(*) AS total FROM work_items ${where} GROUP BY status`)
    .all(...values) as Array<{ status: WorkItemStatus; total: number }>;
  const totals = Object.fromEntries(WORK_ITEM_STATUS_VALUES.map((status) => [status, 0])) as WorkItemTotals;
  for (const count of counts) totals[count.status] = count.total;
  const total = counts.reduce((sum, count) => sum + count.total, 0);
  const workItems = rows.map(rowToWorkItem);
  const consumed = offset + workItems.length;
  const page: WorkItemPage = {
    workItems,
    total,
    totals,
    limit,
    offset,
    nextOffset: workItems.length > 0 && consumed < total ? consumed : null,
  };
  // Reasons are asked for the page, not for the whole match set: `snippet()` is
  // the expensive half, and only the rows actually returned need one.
  if (filter.text) page.matches = workItemMatchReasons(db, filter.text, workItems.map((item) => item.id));
  return page;
}

/** List work items, recently-updated first, optionally filtered. Compatibility
 * wrapper: an omitted limit still means the full matching set. */
export function listWorkItems(filter?: ListWorkItemsFilter): WorkItem[] {
  return queryWorkItems({ ...(filter ?? {}), limit: filter?.limit ?? 2_147_483_647 }).workItems;
}

/** Deterministic AND-composed Todo search (GRS-021c). */
export function searchWorkItems(filter: SearchWorkItemsFilter, limit = 20): WorkItem[] {
  if (!filter.text && !filter.status && !filter.source && !filter.assignee && !filter.humanAssignee && !filter.department && !filter.needsAttentionFor && !filter.since && !filter.until) {
    throw new Error('searchWorkItems requires at least one filter');
  }
  return queryWorkItems({ ...filter, limit }).workItems;
}

export type WorkItemTreeNode = WorkItem & { children: WorkItemTreeNode[] };

export interface WorkItemTree {
  root: WorkItemTreeNode;
  /** Status counts over the returned subtree (root included). */
  totals: WorkItemTotals;
  /** Live derived spend over every session linked anywhere in the subtree. */
  spendUsd: number;
}

/** Read multiple work-item subtrees without query fan-out. One indexed query
 *  fetches every requested family via root_id, then one grouped session query
 *  fetches spend for those families; each requested subtree is assembled and
 *  totalled in memory. Unknown IDs are omitted from the returned record. */
export function getWorkItemTrees(ids: readonly string[]): Record<string, WorkItemTree> {
  const requestedIds = [...new Set(ids.map((id) => parseTodoId(id)))];
  if (requestedIds.length === 0) return {};
  const db = initDb();
  const placeholders = requestedIds.map(() => '?').join(', ');
  const requestedRoots = `SELECT root_id FROM work_items WHERE id IN (${placeholders})`;
  const family = (db
    .prepare(`SELECT work_items.*, ${START_AT_COLUMN_SQL}, ${HUMAN_ASSIGNEE_COLUMN_SQL} FROM work_items WHERE root_id IN (${requestedRoots})`)
    .all(...requestedIds) as Record<string, unknown>[])
    .map(rowToWorkItem);
  if (family.length === 0) return {};
  const itemsById = new Map(family.map((item) => [item.id, item]));
  const childrenByParent = new Map<string, WorkItem[]>();
  for (const member of family) {
    if (!member.parentId) continue;
    const siblings = childrenByParent.get(member.parentId) ?? [];
    siblings.push(member);
    childrenByParent.set(member.parentId, siblings);
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id));
  }
  const build = (node: WorkItem): WorkItemTreeNode => ({
    ...node,
    children: (childrenByParent.get(node.id) ?? []).map(build),
  });

  const spendRows = db
    .prepare(
      `SELECT spent.work_item_id AS work_item_id, COALESCE(SUM(spent.total_cost), 0) AS spend
       FROM (SELECT work_item_id, total_cost FROM sessions WHERE work_item_id IS NOT NULL
             UNION ALL ${DETACHED_SPEND_ROWS_SQL}) spent
       JOIN work_items ON work_items.id = spent.work_item_id
       WHERE work_items.root_id IN (${requestedRoots})
       GROUP BY spent.work_item_id`,
    )
    .all(...requestedIds) as Array<{ work_item_id: string; spend: number }>;
  const spendByItem = new Map(spendRows.map((row) => [row.work_item_id, row.spend]));

  const trees: Record<string, WorkItemTree> = {};
  for (const id of requestedIds) {
    const item = itemsById.get(id);
    if (!item) continue;
    const root = build(item);
    const totals = Object.fromEntries(WORK_ITEM_STATUS_VALUES.map((status) => [status, 0])) as WorkItemTotals;
    let spendUsd = 0;
    const walk = (node: WorkItemTreeNode): void => {
      totals[node.status] += 1;
      spendUsd += spendByItem.get(node.id) ?? 0;
      node.children.forEach(walk);
    };
    walk(root);
    trees[id] = { root, totals, spendUsd };
  }
  return trees;
}

/** Read one work item's subtree. The batch implementation is the source of
 *  truth so the additive batch route stays byte-for-byte shape-compatible. */
export function getWorkItemTree(id: string): WorkItemTree | undefined {
  return getWorkItemTrees([id])[id];
}

export interface UpdateWorkItemInput {
  title?: string;
  body?: string | null;
  assignee?: string | null;
  department?: string | null;
  priority?: number;
  rank?: number | null;
  /** Todos v2 slice 4 — the widened metadata pen also covers this. */
  dueAt?: string | null;
  /** Held in its own table (start-date.ts), not a `work_items` column. */
  startAt?: string | null;
  /** The person responsible, `@operator` or `user:<id>`; held in `todo_people` (todo-people.ts). Changes nothing about the agent. */
  humanAssignee?: string | null;
  /** The date written beside it names a whole day; held in `todo_time_precision` (calendar/precision.ts). A write that names the date without this clears it. */
  dueDateOnly?: boolean;
  startDateOnly?: boolean;
  /** A root's project within its department, null for none; held in `work_item_projects` (project-membership.ts). */
  projectId?: string | null;
}

export interface ConditionalWorkItemUpdateOptions {
  expectedVersion: number;
  idempotencyKey?: string;
  actor?: string | null; origin?: WriteOrigin;
  /** The session that made the edit, which `actor` does not say when it names the session's employee. */
  sessionId?: string;
  /** As `CreateWorkItemInput.dateZone`. */
  dateZone?: () => string;
  /** Who wrote the new title or text (notes/human/authors.ts); left out, nobody can be named. */
  writers?: TextWriters;
}

export interface ConditionalWorkItemUpdateResult {
  item: WorkItem;
  replayed: boolean;
}

export class WorkItemVersionConflictError extends Error {
  readonly currentVersion: number;

  constructor(currentVersion: number) {
    super('Todo changed since it was loaded');
    this.name = 'WorkItemVersionConflictError';
    this.currentVersion = currentVersion;
  }
}

export class WorkItemIdempotencyConflictError extends Error {
  readonly currentVersion: number;

  constructor(currentVersion: number) {
    super('Todo edit idempotency key was already used for a different request');
    this.name = 'WorkItemIdempotencyConflictError';
    this.currentVersion = currentVersion;
  }
}

/** Atomic row-level compare-and-update for the operator metadata surface.
 * Partial fields are patch semantics, but `expectedVersion` protects the whole
 * Todo row: any intervening editable or lifecycle mutation conflicts. An exact
 * idempotency replay is resolved before that guard and never writes again. */
export function updateWorkItemConditional(
  id: string,
  input: UpdateWorkItemInput,
  opts: ConditionalWorkItemUpdateOptions,
): ConditionalWorkItemUpdateResult | undefined {
  const db = initDb();
  const fingerprint = canonicalUpdateFingerprint(id, input, opts.expectedVersion);
  const keyDigest = opts.idempotencyKey ? idempotencyKeyDigest(opts.idempotencyKey) : undefined;
  const txn = db.transaction((): ConditionalWorkItemUpdateResult | undefined => {
    const current = getWorkItem(id);
    if (!current) return undefined;

    if (keyDigest) {
      const receipt = db
        .prepare('SELECT request_fingerprint FROM work_item_edit_receipts WHERE key_digest = ?')
        .get(keyDigest) as { request_fingerprint: string } | undefined;
      if (receipt) {
        if (receipt.request_fingerprint !== fingerprint) {
          throw new WorkItemIdempotencyConflictError(current.version);
        }
        return { item: current, replayed: true };
      }
    }

    if (current.version !== opts.expectedVersion) {
      throw new WorkItemVersionConflictError(current.version);
    }
    // Leaving a pre-policy department in place is not a reclassification.
    if (typeof input.department === 'string' && input.department !== current.department) {
      if (!(input.department && isPrivacyBoard(db, input.department))) assertTodoDepartmentAllowed(resolveTodoDepartments(), input.department);
      assertDepartmentTakesNewTodos(db, input.department);
    }

    let item = current;
    if (updateChangesItem(current, input) || dateOnlyChanges(db, id, input) || projectEditChanges(db, current, input.projectId)) {
      // Both slots move by the ownership rules (person-write.ts): an edit of one can move the other, never by a second writer.
      // On a personal board the person is the owner and stays so: a change of it is refused, the agent slot moves alone.
      const refusal = boardPersonRefusal(db, current, input);
      if (refusal) throw refusal;
      const owner = landingOwner(db, current, input.department);
      const plan = planOwnership(current, storedTodoPerson(db, id), input, owner);
      const projectBefore = projectIdOfTodo(db, current.id);
      const changesBesideProject = updateChangesItem(current, input) || dateOnlyChanges(db, id, input);
      const assignee = plan.assignee !== current.assignee ? plan.assignee : undefined;
      const owned: UpdateWorkItemInput = { ...input, assignee };
      const fields = (Object.keys(UPDATE_FIELD_COLUMNS) as Array<keyof typeof UPDATE_FIELD_COLUMNS>)
        .filter((key) => owned[key] !== undefined)
        .map((key) => ({ column: UPDATE_FIELD_COLUMNS[key], name: key, value: owned[key] }));
      guardWorkItemUpdate(db, current, owned, opts.actor, appendWorkItemEvent);
      const startDateEdit = applyStartAtEdit(db, current, input, opts.dateZone);
      applyDateOnly(db, id, input);
      if (typeof input.department === 'string') ensureDepartmentRegistered(input.department);
      const now = new Date().toISOString();
      const result = db
        .prepare(`UPDATE work_items SET ${[...fields.map((field) => `${field.column} = ?`), 'updated_at = ?'].join(', ')}, version = version + 1 WHERE id = ? AND version = ?`)
        .run(...fields.map((field) => field.value), now, id, opts.expectedVersion);
      if (result.changes === 0) {
        const latest = getWorkItem(id);
        if (!latest) return undefined;
        throw new WorkItemVersionConflictError(latest.version);
      }
      recordTodoText(db, current, input, opts.writers);
      const projectMoved = settleProjectAfterEdit(db, current, input, { before: projectBefore, actor: opts.actor ?? null, origin: opts.origin });
      const releasedSessions = releaseOnOwnerChange(db, current, owned.assignee);
      // The person is a label beside the agent: its own `person_changed` event, never `metadata_edited`, which a board hook reads.
      // An assignee the person slot cleared is not an assignment either; one it set (the operator chosen with no agent) is.
      const clearedByPerson = input.assignee === undefined && owned.assignee !== undefined && owned.assignee !== OPERATOR_ASSIGNEE;
      const updatedFields = [...fields.map((field) => field.name).filter((name) => !(name === 'assignee' && clearedByPerson)), ...(startDateEdit.edited ? ['startAt'] : [])];
      writeOwnership(db, current, plan, { actor: opts.actor ?? 'operator', effect: 'companion', append: appendWorkItemEvent });
      // A root moved onto a personal board brings its whole tree with it: every Todo in it takes the owner as its person.
      if (owner !== null && typeof input.department === 'string' && input.department !== current.department) {
        fillBoardPerson(db, treeOf(db, id), { setBy: opts.actor ?? 'operator', skipClosed: true, bumpVersion: true, except: id });
      }
      // Clearing the start date took a scheduled dispatch with it: say so, since nothing will start the Todo now.
      if (startDateEdit.disarmed) {
        appendWorkItemEvent({
          workItemId: id,
          kind: 'dispatch_schedule_cancelled',
          actor: opts.actor ?? null,
          detail: { at: startDateEdit.disarmed, reason: 'start date cleared' },
          versionEffect: 'companion',
        });
      }
      // A change of person or of project alone has its own event, and is no metadata edit.
      const projectAlone = projectMoved && !changesBesideProject;
      if (!projectAlone && (updatedFields.length > 0 || input.humanAssignee === undefined)) {
        appendWorkItemEvent({
          workItemId: id,
          kind: 'metadata_edited',
          actor: opts.actor ?? null,
          detail: {
            updatedFields,
            ...actorSession(opts.sessionId),
            ...(opts.origin ? { origin: opts.origin } : {}),
            ...(releasedSessions.length > 0 ? { releasedSessions } : {}),
          },
          versionEffect: 'companion',
        });
      }
      item = getWorkItem(id)!;
    }

    if (keyDigest) {
      db.prepare(
        `INSERT INTO work_item_edit_receipts (key_digest, request_fingerprint, result_version, created_at)
         VALUES (?, ?, ?, ?)`,
      ).run(keyDigest, fingerprint, item.version, new Date().toISOString());
    }
    return { item, replayed: false };
  });
  return txn.immediate();
}

/** Who wrote a Todo's words, after a write that named its title or body. */
function recordTodoText(db: ReturnType<typeof initDb>, before: WorkItem, input: UpdateWorkItemInput, writers: TextWriters | undefined): void {
  if (input.title === undefined && input.body === undefined) return;
  recordText(db, { kind: 'todo', ref: before.id }, [before.title, before.body], [input.title ?? before.title, input.body === undefined ? before.body : input.body], writers);
}

/** Internal compatibility write for migration and trusted non-HTTP callers.
 * Public operator edits use updateWorkItemConditional. Status is deliberately
 * absent: lifecycle changes belong to the guarded transitions module. */
export function updateWorkItem(id: string, input: UpdateWorkItemInput, actor?: string | null, person?: string, writers?: TextWriters): WorkItem | undefined {
  const db = initDb();
  const fields: Array<{ column: string; name: keyof typeof UPDATE_FIELD_COLUMNS; value: unknown }> = [];
  if (input.title !== undefined) fields.push({ column: 'title', name: 'title', value: input.title });
  if (input.body !== undefined) fields.push({ column: 'body', name: 'body', value: input.body });
  if (input.assignee !== undefined) fields.push({ column: 'assignee', name: 'assignee', value: input.assignee });
  if (input.department !== undefined) fields.push({ column: 'department', name: 'department', value: input.department });
  if (input.priority !== undefined) fields.push({ column: 'priority', name: 'priority', value: input.priority });
  if (input.rank !== undefined) fields.push({ column: 'rank', name: 'rank', value: input.rank });
  if (fields.length === 0 && input.projectId === undefined) return getWorkItem(id);

  const txn = db.transaction((): WorkItem | undefined => {
    const current = getWorkItem(id);
    if (!current) return undefined;
    // The agent slot's change settles the person with it (person-write.ts).
    const owner = landingOwner(db, current, input.department);
    const plan = planOwnership(current, storedTodoPerson(db, id), { assignee: input.assignee }, owner);
    const changedFields = fields
      .map((field) => (field.name === 'assignee' ? { ...field, value: plan.assignee } : field))
      .filter((field) => current[field.name] !== field.value);
    if (changedFields.length === 0 && !projectEditChanges(db, current, input.projectId)) return current;
    guardWorkItemUpdate(db, current, { ...input, ...(input.assignee !== undefined ? { assignee: plan.assignee } : {}) }, actor, appendWorkItemEvent);
    if (changedFields.some((field) => field.name === 'department' && typeof field.value === 'string')) {
      ensureDepartmentRegistered(input.department as string);
    }
    const now = new Date().toISOString();
    const projectBefore = projectIdOfTodo(db, current.id);
    const result = db
      .prepare(`UPDATE work_items SET ${[...changedFields.map((field) => `${field.column} = ?`), 'updated_at = ?'].join(', ')}, version = version + 1 WHERE id = ?`)
      .run(...changedFields.map((field) => field.value), now, id);
    if (result.changes === 0) return undefined;
    recordTodoText(db, current, input, writers);
    settleProjectAfterEdit(db, current, input, { before: projectBefore, actor: actor ?? null });
    const releasedSessions = releaseOnOwnerChange(db, current, input.assignee !== undefined ? plan.assignee : undefined);
    writeOwnership(db, current, plan, { actor: actor ?? 'operator', effect: 'companion', append: appendWorkItemEvent });
    if (owner !== null && changedFields.some((field) => field.name === 'department')) {
      fillBoardPerson(db, treeOf(db, id), { setBy: actor ?? 'operator', skipClosed: true, bumpVersion: true, except: id });
    }
    if (changedFields.length > 0) {
      appendWorkItemEvent({
        workItemId: id,
        kind: 'note',
        actor: actor ?? null,
        detail: { updatedFields: changedFields.map((field) => field.name), ...onBehalfOf(person), ...(releasedSessions.length > 0 ? { releasedSessions } : {}) },
        versionEffect: 'companion',
      });
    }
    return getWorkItem(id);
  });
  return txn();
}

/** Live spend over an item's execution attempts: `SUM(total_cost)` across linked
 *  sessions, and the sessions an open detachment still holds to it. Never stored (design §1.6) — always derived, never stale. */
export function getWorkItemSpend(id: string): number {
  const db = initDb();
  const workItemId = parseTodoId(id);
  const row = db
    .prepare(`SELECT COALESCE(SUM(total_cost), 0) AS spend FROM (
      SELECT total_cost FROM sessions WHERE work_item_id = ?
      UNION ALL SELECT total_cost FROM (${DETACHED_SPEND_ROWS_SQL}) WHERE work_item_id = ?)`)
    .get(workItemId, workItemId) as { spend: number };
  return row.spend;
}

/* ── Link + raw status write ────────────────────────────────────────────────── */

/**
 * Link an execution attempt (session) to a work item. Touches two rows
 * (`sessions.work_item_id` + `work_items.updated_at`) so it runs in one
 * transaction: if the work item does not exist, the session write is rolled back
 * and nothing is half-linked. Throws when either the session or the work item is
 * missing. Appends a `session_linked` audit event on an ACTUAL write.
 *
 * Idempotent-in-writes: if the session already carries this exact `work_item_id`,
 * the call verifies both rows exist and then returns WITHOUT writing — so a
 * redundant re-link (e.g. a cron re-fire re-linking the same item to the same session)
 * does not churn `work_items.updated_at` or the event log.
 *
 * `via` (`delegation` | `dispatch` | `hook`) is recorded on the event: board hooks key on it (a `hook` link, which
 * names the hook as `hook`, fires none). Returns whether the link was written (false for a redundant re-link, which records nothing).
 *
 * `selfStarted` marks the link as one a session made by starting its own Todo
 * with no dispatch (`gateway/todo-self-start.ts`); any other link clears the
 * mark. A marked link holds only while the Todo is being worked: the move that
 * puts the Todo back in the backlog releases it ({@link releaseSelfStartedLinks}).
 */
export function linkSession(
  workItemId: string,
  sessionId: string,
  actor?: string | null,
  role: WorkItemLinkRole = 'execute',
  opts: { selfStarted?: boolean; via?: 'delegation' | 'dispatch' | 'hook'; hook?: string; actorSessionId?: string } = {},
): boolean {
  const db = initDb();
  const todoId = parseTodoId(workItemId);
  const now = new Date().toISOString();
  const txn = db.transaction((): boolean => {
    const session = db
      .prepare('SELECT work_item_id, work_item_role, employee FROM sessions WHERE id = ?')
      .get(sessionId) as { work_item_id: string | null; work_item_role: string | null; employee: string | null } | undefined;
    if (!session) throw new Error(`linkSession: session ${sessionId} not found`);
    const workItemExists = db.prepare('SELECT 1 FROM work_items WHERE id = ?').get(todoId);
    if (!workItemExists) throw new Error(`linkSession: work item ${todoId} not found`);
    assertSessionMayLink(db, sessionId, todoId, role);
    // Already linked to this exact item, for the same reason → no write, no
    // `updated_at` bump. A re-link that CHANGES the role still writes: the role
    // is what the self-review ban reads, and a stale one is not a detail.
    if (session.work_item_id === todoId && toWorkItemLinkRole(session.work_item_role) === role) return false;
    const meta = opts.selfStarted
      ? `json_set(COALESCE(transport_meta, '{}'), '$.${SELF_STARTED_META_KEY}', ?)`
      : `json_remove(transport_meta, '$.${SELF_STARTED_META_KEY}')`;
    keepLinkMark(db, sessionId);
    keepTodoPeople(db, sessionId);
    db.prepare(`UPDATE sessions SET work_item_id = ?, work_item_role = ?, transport_meta = ${meta} WHERE id = ?`)
      .run(todoId, role, ...(opts.selfStarted ? [todoId] : []), sessionId);
    db.prepare('UPDATE work_items SET updated_at = ?, version = version + 1 WHERE id = ?').run(now, todoId);
    // The employee is stamped at link time: the self-review ban reads who
    // worked a Todo from this event, and a session row can be deleted later.
    appendWorkItemEvent({
      workItemId: todoId,
      kind: 'session_linked',
      actor,
      detail: { sessionId, role, ...(session.employee ? { employee: session.employee } : {}), ...(opts.selfStarted ? { selfStarted: true } : {}), ...(opts.via ? { via: opts.via } : {}), ...(opts.hook ? { hook: opts.hook } : {}), ...actorSession(opts.actorSessionId) },
    });
    return true;
  });
  return txn();
}

/** The session meta key naming the Todo a session linked itself to by starting it. */
export const SELF_STARTED_META_KEY = 'selfStartedTodo';

/**
 * Release the self-started links on a Todo that is going back to the backlog
 * or to another owner, and return the sessions released. Called inside the
 * status or assignment write's own transaction; `exceptEmployee` keeps the
 * links of the employee the Todo now belongs to.
 *
 * A chat session that started its own Todo keeps running turns after the Todo
 * is put down, by the agent or by the operator, and a linked session in flight
 * derives `executing`: left linked, every later turn would pull a parked Todo
 * back to work. A dispatched attempt's link is not marked and is left alone.
 * The session's run stays on the Todo's ledger and settles with the session.
 */
export function releaseSelfStartedLinks(
  db: ReturnType<typeof initDb>,
  workItemId: string,
  { exceptEmployee }: { exceptEmployee?: string } = {},
): string[] {
  const rows = db
    .prepare(`SELECT id FROM sessions WHERE work_item_id = ? AND json_extract(transport_meta, '$.${SELF_STARTED_META_KEY}') = ?
      AND (? IS NULL OR employee IS NULL OR employee <> ?)`)
    .all(workItemId, workItemId, exceptEmployee ?? null, exceptEmployee ?? null) as { id: string }[];
  const release = db.prepare(
    `UPDATE sessions SET work_item_id = NULL, work_item_role = NULL, transport_meta = json_remove(transport_meta, '$.${SELF_STARTED_META_KEY}') WHERE id = ?`,
  );
  for (const row of rows) {
    keepLinkMark(db, row.id);
    keepTodoPeople(db, row.id);
    release.run(row.id);
  }
  return rows.map((row) => row.id);
}

/** The self-started links an assignee write releases: none unless it changed
 *  the assignee. Every writer of `assignee` calls this, in its own transaction,
 *  so a Todo given to someone else — or to nobody — never keeps the old owner's
 *  chat as its executor. */
export function releaseOnOwnerChange(db: ReturnType<typeof initDb>, current: WorkItem, assignee: string | null | undefined): string[] {
  if (assignee === undefined || assignee === current.assignee) return [];
  return releaseSelfStartedLinks(db, current.id, { exceptEmployee: assignee ?? undefined });
}
