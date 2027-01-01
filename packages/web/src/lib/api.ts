import type { SeriesRuleWire } from "@/lib/calendar-api"
import { authFetch, isMemberSession } from "@/lib/auth"
import { toolDetailFromWire, type ToolDetailView } from "@/lib/tool-summary"
import { memberAttachmentPath } from "@/lib/member-source"
import type { TodoStopCauseWire } from "@/lib/parked"
import type { DecisionWire } from "@/lib/decision-wire"
import type { TodoDispatchWire } from "@/lib/session-tree-api"
import type {
  HumanNote,
  CreateNoteInput,
  NoteDocumentResponse,
  NotesListResponse,
  UpdateNoteInput,
} from "@/routes/notes/types"
import { createConfigApi } from "@/lib/api-config"
import { createDictationApi } from "@/lib/api-dictation"
import { createSkillsApi } from "./api-skills"
import { createVoiceApi } from "@/lib/api-voice"
import type { EngineLimitReadState, EngineLimitsResponse } from "@/lib/api-engine-limits"
import type { SessionWaitsResponse } from "@/lib/session-waits"
export type { EngineLimitAccountSnapshot, EngineLimitsResponse, EngineLogin, EngineLoginState, LoginRetry, ProviderUsage, StoppedSession } from "@/lib/api-engine-limits"
import type { EnginesResponse, ModelInfo } from "@/lib/engine-registry"
import {
  isPositiveTodoVersion,
  requireWorkItemEditResult,
  type WorkItemEditRequest,
  type WorkItemEditResultWire,
} from "@/lib/work-item-edit-wire"
import type { WorkItemCommentPageWire, WorkItemCommentWire } from "@/lib/work-item-comment-wire"
import type { WorkItemRunWire } from "@/lib/work-item-runs-wire"
import type { WorkItemSprintRefWire } from "./sprint-api"
import { browserTimeZone } from "./todo-dates"
import type { WireField } from "./todo-filter-params"

/** One repeating Todo as the Cron list tells it: not a job, the calendar's own, opened in its editor. */
export interface CronSeriesWire {
  id: string
  title: string
  /** The calendar it is on, `@operator` or `user:<id>`. */
  owner: string
  employee: string
  board: string
  rule: SeriesRuleWire
  fixedTime: string | null
  paused: boolean
  /** When it next starts its employee, an instant; null while it is paused or over. */
  nextAt: string | null
}

export interface TranscriptContentBlock {
  type: 'text' | 'tool_use' | 'tool_result' | 'thinking'
  text?: string
  name?: string
  input?: Record<string, unknown>
}

export interface TranscriptEntry {
  role: 'user' | 'assistant' | 'system'
  content: TranscriptContentBlock[]
}

export interface QueueItem {
  id: string;
  sessionId: string;
  prompt: string;
  status: 'pending' | 'running' | 'cancelled' | 'completed';
  position: number;
  createdAt: string;
  /** The transcript row this item will run, when the enqueuing path had one. */
  messageId: string | null;
}

/** A message the operator (or a session) scheduled to be sent later: `GET /api/sessions/:id/scheduled-messages`. */
export interface ScheduledMessageWire {
  id: string
  sessionId: string
  message: string
  /** File ids, as the message route takes them. */
  attachments: string[]
  /** ISO instant it is due. */
  sendAt: string
  /** `sending` is the instant between the claim and the answer; `sent` and `cancelled` rows are not listed. */
  status: 'pending' | 'sending' | 'sent' | 'cancelled' | 'failed'
  /** Why a `failed` row did not go. */
  error?: string
  sentAt?: string
  from: { kind: 'operator' } | { kind: 'session'; sessionId: string; employee: string | null }
  createdAt: string
  updatedAt: string
}

export interface WorkspaceInfo {
  id: string
  name: string
  displayName: string
  port: number
  running: boolean
  current: boolean
  switchUrl: string
  warning?: string
}

export interface CreateWorkspaceResult {
  instance: WorkspaceInfo
  launchUrl: string
  warning?: string
}

export interface Employee {
  name: string;
  system?: boolean;
  displayName: string;
  department: string;
  rank: "executive" | "manager" | "senior" | "employee";
  engine: string;
  model: string;
  persona: string;
  emoji?: string;
  effortLevel?: string;
  cliFlags?: string[];
  alwaysNotify?: boolean;
  closeTodos?: boolean; // may close a Todo as done (YAML only, so not in EmployeeUpdate)
  reportsTo?: string | string[];
  parentName?: string | null;
  directReports?: string[];
  depth?: number;
  chain?: string[];
  claudeProfile?: { path: string; key: string } | null; // named Claude profile (YAML only); null = the gateway's own
  remoteHost?: string; // set: the employee runs on this host (YAML only)
  remoteUser?: string;
  remoteClaudeConfigDir?: string; // the employee's Claude profile directory on that host
  fallback?: import("@hundredfold/fallback-chain-wire").FallbackWrittenEntry[]; // chain override; absent inherits, [] is none
  fallbackReports?: string[]; // who a fallback saved with applyToReports reaches: the employee's reports, by the gateway's rules
}

/** Editable employee fields accepted by PATCH /api/org/employees/:name; `name` is immutable and omitted. */
export interface EmployeeUpdate {
  displayName?: string;
  department?: string;
  rank?: "executive" | "manager" | "senior" | "employee";
  engine?: string;
  model?: string;
  effortLevel?: string;
  persona?: string;
  reportsTo?: string | string[];
  cliFlags?: string[];
  alwaysNotify?: boolean;
  fallback?: import("@hundredfold/fallback-chain-wire").FallbackWrittenEntry[] | null; // null removes the override (inherit)
  /** Not a field: with `fallback`, writes that chain to the employee's reports too. */
  applyToReports?: boolean;
}

/** What `applyToReports` did: the reports written, and those whose file could not be (the status is 207 then). */
/** What `applyToChildren` on a session update did to the sessions beneath it. */
export interface SessionFallbackCascade {
  changed: { sessionId: string; employee: string | null; title: string | null }[]
  failed: { sessionId: string; error: string }[]
}

export interface FallbackCascadeResult {
  changed: string[];
  failed: { name: string; error: string }[];
}

export interface OrgWarning {
  employee: string;
  type: string;
  message: string;
  ref?: string;
}

export interface OrgHierarchy {
  root: string | null;
  sorted: string[];
  warnings: OrgWarning[];
}

/** The portal as a comment `@mention`s it, when it is the org root: `name` as
 *  the portal shows it, `mention` the lowercased slug that wakes it. */
export interface MentionRoot {
  name: string;
  mention: string;
}

export interface OrgData {
  departments: string[];
  /** Each department's scope; older gateways omit it, and a department missing from it is open. */
  departmentScopes?: Record<string, "open" | "scoped" | "dedicated">;
  employees: Employee[];
  hierarchy: OrgHierarchy;
  /** Absent from older gateways and from a department-scoped view. */
  virtualRoot?: MentionRoot | null;
}

export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly currentVersion?: number
  /** Operator-actionable guidance from the server, when the failure is one the
   *  operator can fix locally (e.g. a missing OS privilege). Shown verbatim. */
  readonly remedy?: string
  /** The connector instance a refused config save is about. */
  instanceId?: string
  /** How many open Todos hold up archiving a project (409 `project_has_open_todos`). */
  openTodos?: number

  constructor(status: number, message: string, code?: string, currentVersion?: number, remedy?: string) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.currentVersion = currentVersion
    this.remedy = remedy
  }
}

/** Structured conditional-edit failure for the Todos surface. */
export class TodoApiError extends ApiError {
  constructor(status: number, message: string, code?: string, currentVersion?: number) {
    super(status, message, code, currentVersion)
    this.name = "TodoApiError"
  }
}

async function responseError(res: Response): Promise<ApiError> {
  let message = `API error: ${res.status}`
  let code: string | undefined
  let currentVersion: number | undefined
  let remedy: string | undefined
  let instanceId: string | undefined
  let openTodos: number | undefined
  try {
    const body = await res.json();
    if (body.error) message = String(body.error)
    else if (body.message) message = String(body.message)
    if (typeof body.code === "string" && body.code.trim()) code = body.code
    if (typeof body.openTodos === "number") openTodos = body.openTodos
    if (typeof body.currentVersion === "number" && Number.isSafeInteger(body.currentVersion) && body.currentVersion >= 0) {
      currentVersion = body.currentVersion
    }
    if (typeof body.remedy === "string" && body.remedy.trim()) remedy = body.remedy.trim()
    if (typeof body.instanceId === "string") instanceId = body.instanceId
  } catch {
    // Response wasn't JSON; status remains the typed UI-safe discriminator.
  }
  return Object.assign(new ApiError(res.status, message, code, currentVersion, remedy), { instanceId, openTodos })
}

export async function get<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(path, init);
  if (!res.ok) throw await responseError(res);
  return res.json();
}

export async function post<T>(path: string, body?: unknown): Promise<T> {
  const res = await authFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}

export async function del<T>(path: string): Promise<T> {
  const res = await authFetch(path, {
    method: "DELETE",
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}

export async function put<T>(path: string, body: unknown): Promise<T> {
  const res = await authFetch(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}

export async function patch<T>(path: string, body: unknown): Promise<T> {
  const res = await authFetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}

interface UploadedFile {
  id: string
  filename: string
  size: number
  mimetype: string | null
}

/**
 * Background work still running after a session's turn officially ended
 * (agent API calls, background sub-agents, the re-run they wake, or tracked
 * Bash monitors). Present on session rows (list + detail) and pushed live via
 * the `session:background` WS event. null/absent = no background work.
 */
export interface BackgroundActivity {
  activeStreams: number
  activeAgents?: number
  activeMonitors?: number
  backgroundAgents?: number
  backgroundRerun?: boolean
  lastActivityAt: string
}

/** Active employee sessions anywhere below a parent session. Derived by the
 * gateway at read time; it is never part of the durable session status. */
export interface DelegatedActivity {
  activeSessions: number
  employees: string[]
}

export interface SessionsResponse {
  /** Top-N most-recent sessions per group (employee / direct / cron). */
  sessions: Record<string, unknown>[]
  /** Total session count per group key, so the UI can show accurate "+N more". */
  counts: Record<string, number>
  /** How many per group the server returned (the load-more threshold). */
  perGroup: number
}

export interface ChatPin {
  key: string
  kind: 'session' | 'employee'
  pinnedAt: string
}

export interface PinsResponse {
  pins: ChatPin[]
}

// --- Model + capability registry (GET /api/engines) ---
export type { EngineHealth, EngineRegistryEntry, EnginesResponse, ModelInfo } from "./engine-registry";

// --- Engine quota/limit snapshots (GET /api/engine-limits) ---
export interface EngineLimitWindow {
  name: string;
  usedPercent?: number;
  windowDurationMins?: number;
  resetsAt?: number;
  resetsAtIso?: string;
}

export interface EngineLimitContext {
  usedPercent?: number;
  remainingPercent?: number;
  contextWindowSize?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
}

export interface EngineLimitCredits {
  hasCredits?: boolean;
  unlimited?: boolean;
  balance?: string;
  limit?: number;
  used?: number;
  remainingPercent?: number;
  resetsAt?: number;
  resetsAtIso?: string;
}

export interface EngineLimitBucket {
  id: string;
  name?: string;
  planType?: string;
  primary?: EngineLimitWindow;
  secondary?: EngineLimitWindow;
  credits?: EngineLimitCredits;
  /** Every window, for a bucket metering more than two (an opencode model: 5h/7d/30d). */
  windows?: EngineLimitWindow[];
}

export interface EngineLimitEngineSnapshot extends EngineLimitReadState {
  name: string;
  available: boolean;
  // `unavailable` = engine CLI not installed (temporary); `unsupported` = CLI
  // installed but no local quota endpoint.
  status: "live" | "snapshot" | "static" | "unavailable" | "unsupported" | "error";
  source: string;
  refreshedAt: string;
  defaultModel?: string;
  models: ModelInfo[];
  accountPlan?: string;
  windows?: EngineLimitWindow[];
  buckets?: EngineLimitBucket[];
  credits?: EngineLimitCredits;
  context?: EngineLimitContext;
  costUsd?: number;
  unsupportedReason?: string;
  error?: string;
  stale?: boolean;
  /** The provider's own usage for opencode's default provider, when no account covers it (api-engine-limits.ts). */
  providerUsage?: import("./api-engine-limits").ProviderUsage;
  weeklyReset?: import("./api-engine-limits").WeeklyResetView;
  datedResets?: import("./api-engine-limits").DatedResetsView;
}

export type WorkItemStatusWire =
  | "backlog" | "executing" | "in_review" | "done" | "blocked" | "cancelled"
export type WorkItemSourceWire =
  | "human" | "delegation" | "cron" | "workflow" | "session" | "connector" | "goal"

/** The compact row's session provenance (gateway `sessionRef()`): the session
 *  id parsed from a `session:`/`delegate:` sourceRef, plus the optional
 *  human-readable ref suffix. */
export interface WorkItemSessionRefWire {
  sessionId: string
  ref?: string | null
}

/** The compact row GET /api/work-items returns (list/board/people). */
/** One label (Todos v2 slice 3). `department` null = company-wide. */
export interface WorkItemLabelWire {
  id: string
  name: string
  color: string | null
  department: string | null
  createdAt: string
}

export type WorkItemRelationKindWire = "blocks" | "relates" | "duplicates"

/** One relation as seen from a Todo: the other endpoint resolved to a compact
 *  ref. `relates` is symmetric and always reads as direction "out". */
export interface WorkItemRelationWire {
  kind: WorkItemRelationKindWire
  direction: "out" | "in"
  other: { id: string; title: string; status: WorkItemStatusWire }
  createdBy: string
  createdAt: string
}

/** A Todo armed to start its Dispatcher when its start date arrives. */
export interface ScheduledDispatchWire {
  /** An instant, or the day (`2026-12-20`) when the start date is a whole day. */
  at: string
  by: string
}

/** Who a Todo's review is addressed to (gateway `reviewAddressee`): the operator, or the employee that owns its parent. */
export type ReviewAddresseeWire = { kind: "operator" } | { kind: "employee"; employee: string }

export interface WorkItemProjectWire {
  id: string
  /** `<department>:<project slug>`. */
  ref: string
  name: string
  archived: boolean
}

/** One project as GET /api/projects answers it. */
export interface ProjectWire extends WorkItemProjectWire {
  department: string
  slug: string
  description: string | null
  /** Open Todos in it, sub-Todos included. */
  openTodos?: number
}

export interface WorkItemCompactWire extends TodoStopCauseWire {
  id: string
  /** Positive monotonic whole-row revision on CAS-capable gateways. */
  version?: number
  title: string
  status: WorkItemStatusWire
  /** The agent slot: an employee, or `@operator` on a Todo that needs the operator (which shows no agent). */
  assignee: string | null
  /** The person slot: `@operator`, `user:<id>`, or on a member's reads `member` for someone off their boards. Optional: older gateways omit it, which reads as nobody. */
  humanAssignee?: string | null
  department: string | null
  /** The root's project; null when it is in none. Older gateways omit it. */
  project?: WorkItemProjectWire | null
  /** Present on a Todo whose board (its root's) is a personal one: it is never given to an employee, so nothing offers to. */
  personalBoard?: true
  source: WorkItemSourceWire
  sourceRef: string | null
  sessionRef?: WorkItemSessionRefWire | null
  /** Todos v2 (optional: older gateways omit them). */
  createdBy?: string
  /** Set when a board member's employee made the Todo, whose `createdBy` is its member (`Pat (for Mia, a board member)`); never for the member's own. */
  createdByLabel?: string
  parentId?: string | null
  rootId?: string
  depth?: number
  dueAt?: string | null
  startAt?: string | null
  /** Whether each date names a whole day rather than a time; false without the date. Read-only; older gateways omit them. */
  dueDateOnly?: boolean
  startDateOnly?: boolean
  /** Present only while the Todo is armed to start its Dispatcher at `at` (its start date). `by` is who armed it. */
  scheduledDispatch?: ScheduledDispatchWire | null
  /** Board wire data (optional: older gateways omit them). `blocked` is true
   *  while an incoming `blocks` relation originates from an open Todo; `kept`
   *  is true while the Todo sits on the operator's Home board. */
  labels?: WorkItemLabelWire[]
  /** Optional: older gateways omit it. */
  sprint?: WorkItemSprintRefWire | null
  blocked?: boolean
  kept?: boolean
  /** False when the Todo opted out of the board walk's automatic starts. Optional: older gateways omit it, which reads as on. */
  autoStart?: boolean
  /** Optional: older gateways omit it, which reads as the operator. */
  reviewAddressee?: ReviewAddresseeWire
  /** A dependency wait only (blocked on other work): the open blockers, then the open sub-tasks, at most five Todo ids. Absent otherwise, and on a member's read when they may read none of them. */
  waitingOn?: string[]
  /** A board member's read only: the Todo left the board they filed it on and they read it as its creator. Never says where it went. */
  movedToAnotherBoard?: boolean
  /** With `movedToAnotherBoard`: whether their role on the board they filed it on lets them comment. */
  memberCanComment?: boolean
  updatedAt: string
  /** When a done or cancelled Todo closed. Absent on an open one, and on older gateways. */
  closedAt?: string | null
  /** Manual sort rank (design-todos §7.3). Null until the operator reorders. */
  rank?: number | null
  /** While a decision is open on this Todo: the whole decision, with what this reader may do. Absent otherwise. */
  openDecision?: DecisionWire
}

/** GET /api/work-items and /api/search/work-items page payload
 *  (`workItemPagePayload`): one page of rows plus the TRUE match counts for
 *  the whole filtered set and the offset to fetch next (null = exhausted). */
export interface WorkItemListWire {
  workItems: WorkItemCompactWire[]
  /** Names of the board members the rows name as their person, by `user:<id>`. Absent when none. */
  members?: Record<string, { kind: "member"; displayName: string; owner?: true }>
  total?: number
  totals?: Partial<Record<WorkItemStatusWire, number>>
  limit?: number
  offset?: number
  nextOffset?: number | null
  /** How many refs of the project filter name nothing the reader may read. */
  unavailable?: number
}

/** The full row GET /api/work-items/:id returns under `workItem`. */
export interface WorkItemFullWire {
  /** The root's project; null when it is in none. Older gateways omit it. */
  project?: WorkItemProjectWire | null
  id: string
  /** Positive monotonic whole-row revision on CAS-capable gateways. */
  version?: number
  title: string
  body: string | null
  status: WorkItemStatusWire
  department: string | null
  /** As on the compact row. */
  personalBoard?: true
  assignee: string | null
  /** The person slot, as on the compact row. */
  humanAssignee?: string | null
  priority: number
  /** Manual order is part of the whole-row CAS response and detail baseline. */
  rank: number | null
  source: WorkItemSourceWire
  sourceRef: string | null
  rounds: number
  budgetUsd: number | null
  /** Todos v2 (optional: older gateways omit them). */
  createdBy?: string
  /** Set when a board member's employee made the Todo, whose `createdBy` is its member (`Pat (for Mia, a board member)`); never for the member's own. */
  createdByLabel?: string
  parentId?: string | null
  rootId?: string
  depth?: number
  dueAt?: string | null
  startAt?: string | null
  /** As on the compact row. */
  dueDateOnly?: boolean
  startDateOnly?: boolean
  /** On tree nodes and the detail payload; optional: older gateways omit it. */
  reviewAddressee?: ReviewAddresseeWire
  /** A board member's read only: the Todo left the board they filed it on and they read it as its creator. Never says where it went. */
  movedToAnotherBoard?: boolean
  /** With `movedToAnotherBoard`: whether their role on the board they filed it on lets them comment. */
  memberCanComment?: boolean
  /** A board member's read of one Todo only: it is cancelled because it was skipped on their own calendar, and they may open it again. */
  memberCanReopen?: boolean
  createdAt: string
  updatedAt: string
  closedAt: string | null
}

/** The version-fenced edit lane's shapes and version rule live in
 *  work-item-edit-wire.ts; re-exported so the client surface stays one import. */
export { isPositiveTodoVersion } from "./work-item-edit-wire"
export type { VersionedWorkItemFullWire, WorkItemEditPatch, WorkItemEditRequest, WorkItemEditResultWire } from "./work-item-edit-wire"

/** The run ledger's shapes and its open/settled pairing rule live in
 *  work-item-runs-wire.ts; re-exported so the client surface stays one import. */
export type { WorkItemRunHandoffWire, WorkItemRunOutcomeWire, WorkItemRunWire } from "./work-item-runs-wire"

/** The comment thread's shapes live in work-item-comment-wire.ts; re-exported
 *  so the client surface stays one import. */
export type { WorkItemCommentAuthorKindWire, WorkItemCommentPageWire, WorkItemCommentWire } from "./work-item-comment-wire"

export interface WorkItemEventWire {
  id: string
  workItemId: string
  kind: string
  fromStatus: WorkItemStatusWire | null
  toStatus: WorkItemStatusWire | null
  actor: string | null
  detail: Record<string, unknown> | null
  createdAt: string
  /** Set when a board member's employee did it, whose `actor` is its member (`Pat (for Mia, a board member)`); never for the member's own. */
  actorLabel?: string
}

/** One node of GET /api/work-items/:id/tree — a full row plus nested children
 *  (rank-then-id ordered, depth-capped server-side). */
export interface WorkItemTreeNodeWire extends WorkItemFullWire {
  children: WorkItemTreeNodeWire[]
}

/** The tree payload: subtree + per-status counts + derived subtree spend. The counts are numbers for everyone; for a
 *  board member every cost figure is null, so readers treat a null spend as "nothing to show", not as zero spent. */
export interface WorkItemTreeWire {
  root: WorkItemTreeNodeWire
  totals: Partial<Record<WorkItemStatusWire, number>>
  spendUsd: number | null
}

/** One attachment row (Todos v2 slice 5) — content-addressed; `commentId`
 *  null = attached to the Todo, set = attached to that comment. */
export interface WorkItemAttachmentWire {
  id: string
  workItemId: string
  commentId: string | null
  filename: string
  mime: string
  bytes: number
  sha256: string
  storagePath: string
  uploadedBy: string
  createdAt: string
  /** Newer same-name attachment that replaced this row (listed only on request). */
  supersededBy?: string | null
  /** On a current row: ids of the earlier same-name versions it replaced. */
  earlierVersions?: string[]
}

/** One department row from GET /api/departments (Todos v2 slice 5). `selectable`
 *  is false for an archived department and outside a configured
 *  `gateway.todoDepartments` (JIN-1). */
export interface DepartmentSummaryWire {
  slug: string
  prefix: string
  createdAt: string
  todoCount: number
  selectable?: boolean
  /** Archived: no new Todos, out of the pickers; its Todos stay as they are. */
  archived?: boolean
  archivedAt?: string | null
}

/** Why a Todo is blocked, read once by the gateway: a legacy note stored on the move, or the comment the agent posted before blocking. */
export interface WorkItemBlockReasonWire {
  text: string
  /** `note`: stored on the blocked move (older Todos). `comment`: the comment posted before the move. */
  source: "note" | "comment"
  commentId?: string
  actor: string | null
  at: string
}

/** The GET /api/work-items/:id payload: full row + live-derived spend + audit.
 *  The stop cause and attention lane sit beside the row, as `kept` does, and
 *  match what the compact row carries for the same Todo. */
export interface WorkItemDetailWire extends TodoStopCauseWire {
  workItem: WorkItemFullWire
  /** The root's project, beside `workItem` here; `getWorkItem` puts it on the Todo too, where every page reads it. */
  project?: WorkItemProjectWire | null
  /** Present only while the Todo is armed to start its Dispatcher at `at` (its start date). Beside `workItem` here; on a list row it is on the row. */
  scheduledDispatch?: ScheduledDispatchWire | null
  kept?: boolean
  /** Who this Todo's review is addressed to (optional: older gateways omit it). */
  reviewAddressee?: ReviewAddresseeWire
  /** As on the compact row: what a dependency wait waits on; absent for any other Todo. */
  waitingOn?: string[]
  /** Null for a board member: cost is not theirs to see. */
  spendUsd: number | null
  events: WorkItemEventWire[]
  /** Last-10 comments tail + total (optional: older gateways omit it). */
  comments?: WorkItemCommentPageWire
  /** Both-direction relations (optional: older gateways omit it). */
  relations?: WorkItemRelationWire[]
  /** The Todo's labels, ordered by name (optional: older gateways omit it). */
  labels?: WorkItemLabelWire[]
  /** The Todo's sprint — a sub-task's is its root's (optional: older gateways omit it). */
  sprint?: WorkItemSprintRefWire | null
  /** The run ledger, oldest first (optional: older gateways omit it). */
  runs?: WorkItemRunWire[]
  /** Why it is blocked; null unless the Todo is blocked (optional: older gateways omit it). */
  blockReason?: WorkItemBlockReasonWire | null
  /** As on the compact row: present while a decision is open on this Todo. */
  openDecision?: DecisionWire
  /** Whether Dispatch would start now, or why not (optional: older gateways omit it; the session tree carries the same answer). */
  dispatch?: TodoDispatchWire
  /** Client-side: when the request that brought `dispatch` started (ms). Local cache writes keep it, so it dates the verdict, not the cache entry. */
  dispatchAsOf?: number
  /** A board member's read only: the work their own employees did on the Todo, newest first. `chat` opens it in the member's chat view and is never shown as text. */
  employeeWork?: EmployeeWorkWire[]
}

export interface EmployeeWorkWire {
  chat: string
  employeeName: string
  status: string
  lastActivity: string
}

/** Lightweight batch enrichment used by board/attention rows. */
export type WorkItemOpenDetailWire = Pick<WorkItemDetailWire, "workItem" | "events" | "blockReason">

/** A serialized session linked to a Todo (the sheet's "Executing session" link
 *  only needs the id + a status glance; the rest is passthrough). */
export interface LinkedSessionWire {
  id: string
  employee?: string | null
  status?: string
  title?: string | null
  lastActivity?: string | null
  /** Stopped on purpose and not started since: still `idle`, but it takes no message. */
  stopped?: boolean
  [key: string]: unknown
}

/** One field filter on the list: the field's name on the wire, and its values. */
export interface ListFieldMatch {
  field: WireField
  values: readonly string[]
  not?: boolean
}

/** One Todo's answer with its project on the Todo, as a list row and a tree node have it. */
const withProjectOnTodo = (detail: WorkItemDetailWire): WorkItemDetailWire =>
  detail.project === undefined ? detail : { ...detail, workItem: { ...detail.workItem, project: detail.project } }

/** Todo list params that pass straight through as a same-named query param. */
const TODO_LIST_PARAMS = ["status", "assignee", "humanAssignee", "department", "rootDepartment", "source", "needsAttentionFor", "since", "until", "q", "createdBy", "order", "offset", "parent", "descendantOf"] as const

/** `GET /api/onboarding`: whether setup has been done, and what it saved. */
export interface OnboardingStatus {
  needed: boolean
  onboarded: boolean
  sessionsCount: number
  hasEmployees: boolean
  companyName: string | null
  companyPrefix: string | null
  todoPrefix: string | null
  todoPrefixFrozen: boolean
  portalName: string | null
  operatorName: string | null
  operatorEmoji: string | null
  language?: string | null
  starterTeams?: StarterTeam[]
}

/** A ready-made team the setup wizard offers. `installed` when this home already has all of its agents. */
export interface StarterTeam {
  id: string
  name: string
  summary: string
  agents: { name: string; displayName: string; does: string }[]
  tryFirst: string[]
  installed: boolean
  /** What its board hooks start and use; null when the team is here and none of them is running. */
  hookNote: string | null
}

export const api = {
  listWorkspaces: () => get<WorkspaceInfo[]>('/api/instances'),
  createWorkspace: (input: { name: string }) => post<CreateWorkspaceResult>('/api/instances', input),
  startWorkspace: (id: string) => post<WorkspaceInfo>(`/api/instances/${encodeURIComponent(id)}/start`),
  listNotes: (query?: string) => {
    const params = new URLSearchParams()
    if (query?.trim()) {
      params.set("q", query.trim())
      params.set("found", "1")
    }
    const suffix = params.toString()
    return get<NotesListResponse>(`/api/notes${suffix ? `?${suffix}` : ""}`)
  },
  readNote: (path: string) =>
    get<NoteDocumentResponse>(`/api/notes/read?path=${encodeURIComponent(path)}`),
  createNote: (input: CreateNoteInput) =>
    post<NoteDocumentResponse>("/api/notes", input),
  updateNote: (input: UpdateNoteInput) =>
    put<NoteDocumentResponse>("/api/notes", input),
  listHumanNotes: () => get<{ notes: HumanNote[] }>("/api/human-notes"),
  searchHumanNotes: (query: string) =>
    get<{ notes: Array<HumanNote & { found?: { snippet: string } }> }>(`/api/human-notes?${new URLSearchParams({ q: query })}`),
  restoreHumanNote: (id: string) => post<unknown>(`/api/human-notes/${encodeURIComponent(id)}/restore`),
  getFeatures: () => get<{ notesEnabled: boolean; calendarEnabled: boolean; memoryEnabled: boolean; workGrantsEnabled?: boolean }>("/api/features"),
  getStatus: () => get<Record<string, unknown>>("/api/status"),
  /** Resolved model + capability registry (engines, their models, effort levels). */
  getEngines: () => get<EnginesResponse>("/api/engines"),
  /** The `fallback` view a new session with this engine, model and employee would start with. */
  getFallbackPreview: (selection: { engine?: string; model?: string; employee?: string }) => {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(selection)) if (value) query.set(key, value)
    return get<{ fallback?: unknown }>(`/api/fallback-preview${query.size ? `?${query}` : ""}`)
  },
  /** Force re-discovery of dynamic (pi) models, returning the rebuilt registry. */
  refreshEngines: () => post<EnginesResponse>("/api/engines/refresh"),
  getEngineLimits: (engine?: string, init?: RequestInit) =>
    get<EngineLimitsResponse>(`/api/engine-limits${engine ? `?engine=${encodeURIComponent(engine)}` : ""}`, init),
  refreshEngineLimits: (engine?: string) =>
    post<EngineLimitsResponse>(`/api/engine-limits/refresh${engine ? `?engine=${encodeURIComponent(engine)}` : ""}`, {}),
  /** Read a login again and restart the sessions its sign-out stopped. Answers at once; the login's `retry` carries the run. */
  retryLogin: (key: string) => post<{ key: string; retry: unknown }>("/api/engine-limits/logins/retry", { key }),
  getSessions: () => get<SessionsResponse>("/api/sessions"),
  getPinnedSessions: async () => {
    const payload = await get<unknown>("/api/sessions?pinned=1")
    if (Array.isArray(payload)) return payload as Record<string, unknown>[]
    if (payload && typeof payload === "object" && Array.isArray((payload as SessionsResponse).sessions)) {
      return (payload as SessionsResponse).sessions
    }
    return []
  },
  getPins: () => get<PinsResponse>("/api/pins"),
  pinChat: (key: string) => post<{ status: string }>("/api/pins", { key }),
  unpinChat: (key: string) => del<{ status: string }>(`/api/pins/${encodeURIComponent(key)}`),
  /** One group's sessions, newest first — used by the sidebar "load more" button. */
  getSessionsForGroup: (group: string, offset: number, limit = 50) =>
    get<Record<string, unknown>[]>(
      `/api/sessions?group=${encodeURIComponent(group)}&offset=${offset}&limit=${limit}`,
    ),
  /** Search across ALL sessions (title / employee / id), newest first. */
  searchSessions: (query: string) =>
    get<Record<string, unknown>[]>(`/api/sessions?q=${encodeURIComponent(query)}`),
  /** Sessions whose id starts with `prefix`, by id alone (no message search). With the default limit of 2 this is
   *  how the gateway resolves a `~` tag: one session delivers, two are ambiguous. */
  sessionsByIdPrefix: (prefix: string, limit = 2) =>
    get<Record<string, unknown>[]>(`/api/sessions?idPrefix=${encodeURIComponent(prefix)}&limit=${limit}`),
  getSession: (id: string, options?: { last?: number; messages?: boolean; signal?: AbortSignal }) => {
    const params = new URLSearchParams()
    if (options?.last) params.set("last", String(options.last))
    if (options?.messages === false) params.set("messages", "0")
    const query = params.toString()
    return get<Record<string, unknown>>(
      `/api/sessions/${id}${query ? `?${query}` : ""}`,
      options?.signal ? { signal: options.signal } : undefined,
    )
  },
  /** The whole input and output the gateway kept for a tool call whose card it had to cut. */
  getToolDetail: async (sessionId: string, toolId: string): Promise<ToolDetailView> => {
    const raw = await get<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/tool-details/${encodeURIComponent(toolId)}`)
    return toolDetailFromWire(raw)
  },
  getSessionMessages: (id: string, options: { before?: string; limit?: number }) => {
    const params = new URLSearchParams()
    if (options.before) params.set("before", options.before)
    if (options.limit) params.set("limit", String(options.limit))
    const query = params.toString()
    return get<{ messages: Record<string, unknown>[]; hasOlder: boolean }>(
      `/api/sessions/${id}/messages${query ? `?${query}` : ""}`,
    )
  },
  /** What the session's "waiting on" status names: sessions, background tasks, heartbeats. */
  getSessionWaits: (id: string, signal?: AbortSignal) =>
    get<SessionWaitsResponse>(`/api/sessions/${encodeURIComponent(id)}/waits`, signal ? { signal } : undefined),
  getSessionChildren: (id: string) => get<Record<string, unknown>[]>(`/api/sessions/${id}/children`),
  updateSession: (id: string, data: { title?: string; engine?: string; profile?: string | null; model?: string; effortLevel?: string; fallbackMode?: 'fallback' | 'fallback-children' | 'auto-resume'; fallbackTarget?: { engine: string; model: string } | null; applyToChildren?: boolean }) =>
    put<Record<string, unknown> & { cascade?: SessionFallbackCascade }>(`/api/sessions/${id}`, data),
  archiveSession: (id: string) => post<Record<string, unknown>>(`/api/sessions/${id}/archive`, {}),
  unarchiveSession: (id: string) => post<Record<string, unknown>>(`/api/sessions/${id}/unarchive`, {}),
  deleteSession: (id: string) => del<Record<string, unknown>>(`/api/sessions/${id}`),
  duplicateSession: (id: string) =>
    post<Record<string, unknown>>(`/api/sessions/${id}/duplicate`, {}),
  bulkDeleteSessions: (ids: string[]) =>
    post<{ status: string; count: number }>("/api/sessions/bulk-delete", { ids }),
  createSession: (data: Record<string, unknown>) =>
    post<Record<string, unknown>>("/api/sessions", data),
  sendMessage: (id: string, data: Record<string, unknown>) =>
    post<Record<string, unknown>>(`/api/sessions/${id}/message`, data),
  stopSession: (id: string) =>
    post<{ status: string; sessionId: string }>(`/api/sessions/${id}/stop`, {}),
  resetSession: (id: string) =>
    post<{ status: string; sessionId: string }>(`/api/sessions/${id}/reset`, {}),
  getCronJobs: () => get<Record<string, unknown>[]>("/api/cron"),
  /** The repeating Todos that start an employee and that this reader may read, for the Cron page. */
  getCronSeries: () => get<{ series: CronSeriesWire[] }>("/api/cron/series"),
  getCronRuns: (id: string) => get<Record<string, unknown>[]>(`/api/cron/${id}/runs`),
  updateCronJob: (id: string, data: Record<string, unknown>) =>
    put<Record<string, unknown>>(`/api/cron/${id}`, data),
  deleteCronJob: (id: string) => del<{ deleted: string; name: string }>(`/api/cron/${encodeURIComponent(id)}`),
  triggerCronJob: (id: string) => post<Record<string, unknown>>(`/api/cron/${id}/trigger`, {}),
  getOrg: () => get<OrgData>("/api/org"),
  getEmployee: (name: string) => get<Employee>(`/api/org/employees/${name}`),
  /** PATCH an employee's editable fields. `name` is immutable and must not be sent.
   *  Returns the updated employee as re-scanned from disk. */
  updateEmployee: (name: string, data: EmployeeUpdate) =>
    patch<{ status: string; employee: Employee | null; cascade?: FallbackCascadeResult }>(
      `/api/org/employees/${name}`,
      data,
    ),
  ...createSkillsApi({ get, post, put, del }),
  ...createConfigApi({ responseError }),
  getConnectors: () =>
    get<Array<{ name: string; instanceId: string; status: "running" | "stopped" | "error" | "qr_pending" }>>("/api/connectors"),
  /** The QR code of a WhatsApp connector waiting to be linked, as a data URL. */
  getConnectorQr: (id: string) => get<{ qr: string | null }>(`/api/connectors/${encodeURIComponent(id)}/qr`),
  reloadConnectors: () =>
    post<{ started: string[]; stopped: string[]; errors: string[] }>("/api/connectors/reload", {}),
  getLogs: (n?: number) =>
    get<{ lines: string[] }>(`/api/logs${n ? `?n=${n}` : ""}`),
  getOnboarding: () =>
    get<OnboardingStatus>("/api/onboarding"),
  completeOnboarding: (data: { companyName?: string; companyPrefix?: string | null; portalName?: string; operatorName?: string; operatorEmoji?: string; language?: string; engine?: string; model?: string; effortLevel?: string; team?: string }) =>
    post<{ status: string; portal: { companyName?: string; companyPrefix?: string; portalName?: string; operatorName?: string; operatorEmoji?: string; language?: string } }>("/api/onboarding", data),
  ...createDictationApi({ authFetch }),
  ...createVoiceApi({ get, post }),
  /** Pending messages, and failed ones from the last week, scheduled to this session. */
  listScheduledMessages: (sessionId: string) =>
    get<{ scheduledMessages: ScheduledMessageWire[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/scheduled-messages`),
  scheduleMessage: (sessionId: string, body: { message: string; sendAt: string; attachments?: string[] }) =>
    post<{ scheduledMessage: ScheduledMessageWire }>(`/api/sessions/${encodeURIComponent(sessionId)}/scheduled-messages`, body),
  /** Pending rows only: the text, the time, or both. */
  updateScheduledMessage: (id: string, body: { message?: string; sendAt?: string }) =>
    patch<{ scheduledMessage: ScheduledMessageWire }>(`/api/scheduled-messages/${encodeURIComponent(id)}`, body),
  /** A pending row is cancelled and comes back; a failed one is dismissed. */
  deleteScheduledMessage: (id: string) =>
    del<{ scheduledMessage: ScheduledMessageWire } | { id: string; dismissed: true }>(`/api/scheduled-messages/${encodeURIComponent(id)}`),
  /** A refused send answers the message route's status (502 when it has none) with `{error}`. */
  sendScheduledMessageNow: (id: string) =>
    post<{ scheduledMessage: ScheduledMessageWire }>(`/api/scheduled-messages/${encodeURIComponent(id)}/send`, {}),
  getSessionQueue: (id: string) => get<QueueItem[]>(`/api/sessions/${id}/queue`),
  cancelQueueItem: (sessionId: string, itemId: string) => del<{ status: string; messageId?: string }>(`/api/sessions/${sessionId}/queue/${itemId}`),
  editQueueItem: (sessionId: string, itemId: string, prompt: string) => patch<{ status: string; item: QueueItem }>(`/api/sessions/${sessionId}/queue/${itemId}`, { prompt }),
  sendQueueItemNow: (sessionId: string, itemId: string) => post<{ status: string }>(`/api/sessions/${sessionId}/queue/${itemId}/send-now`, {}),
  sendAllQueueItemsNow: (sessionId: string) => post<{ status: string; count: number }>(`/api/sessions/${sessionId}/queue/send-now`, {}),
  clearSessionQueue: (sessionId: string) => del<{ status: string; cancelled: number; messageIds?: string[] }>(`/api/sessions/${sessionId}/queue`),
  pauseSessionQueue: (sessionId: string) => post<{ status: string }>(`/api/sessions/${sessionId}/queue/pause`, {}),
  resumeSessionQueue: (sessionId: string) => post<{ status: string }>(`/api/sessions/${sessionId}/queue/resume`, {}),
  getSessionTranscript: (id: string) =>
    get<TranscriptEntry[]>(`/api/sessions/${id}/transcript`),

  // ── Work items (Todos) ──────────────────────────────────────────────────
  /** GRS-021c: compact Todo list, optionally filtered by status. The gateway
   *  caps `limit` at 20, so the board fetches one call per display status.
   *  `source`, `since`/`until`, `q`, and `offset` follow design-todos §7.1–2;
   *  older gateways ignore them (the view applies a defensive client pass). */
  listWorkItems: (params?: {
    status?: WorkItemStatusWire
    /** The agent slot: an employee, or `@unassigned` for none. */
    assignee?: string
    /** The person slot: `@operator`, `user:<id>`, or `@unassigned` for none. ANDs with `assignee`. */
    humanAssignee?: string
    department?: string
    /** The department of the Todo's root: what a department's board asks by. */
    rootDepartment?: string
    source?: WorkItemSourceWire
    needsAttentionFor?: string
    since?: string
    until?: string
    q?: string
    offset?: number
    limit?: number
    createdBy?: string
    rootsOnly?: boolean
    /** Only the direct children of this Todo. */
    parent?: string
    /** Every Todo strictly below this one, the Todo itself left out. */
    descendantOf?: string
    /** Field filters, ANDed with the params above and with each other: a Todo passes one when its field holds any of
     *  the values (`is.<field>`), or none of them (`not.<field>`). Narrows the list; never widens what a scope param names. */
    match?: readonly ListFieldMatch[]
    /** When a Todo may start: `today`, `week`, `month`, `none`, `ready`, `later`, or `<from>..<to>` (days, either end optional). */
    start?: string
    /** When a Todo is due: `today`, `week`, `month`, `none`, `overdue`, or `<from>..<to>`. */
    due?: string
    /** Where a day begins for `start` and `due` (IANA); the browser's when a date is asked for and this is left out. */
    zone?: string
    kept?: boolean
    /** `closed`: newest-closed first (done and cancelled lists). `kept`: manual order with pinned Todos in front. */
    order?: "closed" | "kept"
  }, signal?: AbortSignal) => {
    const q = new URLSearchParams()
    for (const key of TODO_LIST_PARAMS) if (params?.[key]) q.set(key, String(params[key]))
    // One param per value (names may hold commas): `is.label=a&is.label=b`.
    for (const { field, values, not } of params?.match ?? []) for (const value of values) q.append(`${not ? "not" : "is"}.${field}`, value)
    for (const flag of ["rootsOnly", "kept"] as const) if (params?.[flag]) q.set(flag, "true")
    if (params?.start) q.set("start", params.start)
    if (params?.due) q.set("due", params.due)
    if (params?.start || params?.due) q.set("zone", params.zone || browserTimeZone())
    q.set("limit", String(params?.limit ?? 20))
    return get<WorkItemListWire>(`/api/work-items?${q.toString()}`, signal ? { signal } : undefined)
  },
  /** Every project the reader may read, archived ones included: links and filters keep naming them. */
  listProjects: () => get<{ projects?: ProjectWire[] }>("/api/projects?includeArchived=true"),
  createProject: (department: string, input: { name: string; description?: string }) =>
    post<ProjectWire>(`/api/departments/${encodeURIComponent(department)}/projects`, input),
  updateProject: (id: string, input: { name?: string; description?: string | null }) =>
    patch<ProjectWire>(`/api/projects/${encodeURIComponent(id)}`, input),
  /** Refused with `project_has_open_todos` and their count until `confirm` says to archive it anyway. */
  archiveProject: (id: string, confirm = false) =>
    post<ProjectWire>(`/api/projects/${encodeURIComponent(id)}/archive`, confirm ? { confirm: true } : {}),
  unarchiveProject: (id: string) => post<ProjectWire>(`/api/projects/${encodeURIComponent(id)}/unarchive`, {}),
  /** The open Todos a board member filed on this board that have since left their boards (`movedToAnotherBoard` rows); the operator's list never sends this. */
  listMovedOffBoard: (department: string, signal?: AbortSignal) =>
    get<WorkItemListWire>(`/api/work-items?movedOff=true&department=${encodeURIComponent(department)}`, signal ? { signal } : undefined),
  /** GRS-021c: deterministic AND-composed Todo search (escaped-LIKE text over
   *  title + body). Same page params/payload as the list endpoint — the filter
   *  bar's search must carry the date window and page like any other query. */
  searchWorkItems: (params: {
    text: string
    status?: WorkItemStatusWire
    assignee?: string
    department?: string
    source?: WorkItemSourceWire
    since?: string
    until?: string
    offset?: number
    limit?: number
  }) => {
    const q = new URLSearchParams()
    q.set("text", params.text)
    if (params.status) q.set("status", params.status)
    if (params.assignee) q.set("assignee", params.assignee)
    if (params.department) q.set("department", params.department)
    if (params.source) q.set("source", params.source)
    if (params.since) q.set("since", params.since)
    if (params.until) q.set("until", params.until)
    if (params.offset) q.set("offset", String(params.offset))
    q.set("limit", String(params.limit ?? 20))
    return get<WorkItemListWire>(`/api/search/work-items?${q.toString()}`)
  },
  /** The operator's pen (design-todos §7.3–4): PATCH title/body/assignee/
   *  department/priority/rank. 404s on gateways that predate the endpoint —
   *  callers surface the failure quietly and keep the read view intact. */
  updateWorkItem: async (
    id: string,
    input: WorkItemEditRequest,
  ): Promise<WorkItemEditResultWire> => {
    if (!isPositiveTodoVersion(input.expectedVersion)) {
      throw new TypeError("Todo expectedVersion must be a positive safe integer")
    }
    try {
      const result = await patch<unknown>(`/api/work-items/${encodeURIComponent(id)}`, {
        ...input.patch,
        ...(input.confirm ? { confirm: true } : {}),
        expectedVersion: input.expectedVersion,
        idempotencyKey: input.idempotencyKey,
      })
      return requireWorkItemEditResult(result)
    } catch (error) {
      if (error instanceof ApiError) {
        throw new TodoApiError(error.status, error.message, error.code, error.currentVersion)
      }
      throw error
    }
  },
  /** Guarded status transition (legal edges only — the gateway owns legality); `cascade` closes the open descendants with it, which the gateway allows for done alone.
   *  `undoClose` takes back the close a done Todo stands on, to the status it was closed from and with everything closed along with it. */
  setWorkItemStatus: (id: string, status: WorkItemStatusWire, note?: string, options?: { cascade?: boolean; undoClose?: boolean }) =>
    put<{ workItem: WorkItemFullWire; escalated: boolean }>(
      `/api/work-items/${encodeURIComponent(id)}/status`,
      { ...(note ? { status, note } : { status }), ...(options?.cascade ? { cascade: true } : {}), ...(options?.undoClose ? { undoClose: true } : {}) },
    ),
  /** GRS-021c: create a Todo (the "+ New Todo" affordance). The operator caller
   *  mints a `human`-source item. */
  createWorkItem: (input: {
    title: string
    body?: string
    /** Todos v2 slice 6: board creation carries the board scope / parent. */
    parentId?: string
    department?: string
    priority?: number
    dueAt?: string
    labels?: string[]
    /** A sprint id or name. Left out, a top-level Todo joins the active sprint; `null` creates it in none. */
    sprint?: string | null
  }) =>
    post<{ workItem: WorkItemFullWire }>("/api/work-items", input),
  /** A board member names or clears the person responsible (`@operator`, `user:<id>`, null); the member source maps it to
   *  the member route. The operator edits the same field through the pen (`humanAssignee`). */
  setWorkItemPerson: (id: string, person: string | null) =>
    put<{ workItem: WorkItemFullWire }>(`/api/work-items/${encodeURIComponent(id)}/person`, { person }),
  /** Todos v2 slice 6: roster-validated assignment; status is unchanged. `@operator` assigns to the operator. */
  assignWorkItem: (id: string, assignee: string) =>
    post<{ workItem: WorkItemFullWire }>(`/api/work-items/${encodeURIComponent(id)}/assign`, { assignee }),
  /** Make a Todo a sub-task of another (`parentId`), or detach it to top level (null). Its own sub-tasks move with it; the gateway refuses cycles and the other unsafe moves with a 4xx whose message says why. */
  reparentWorkItem: (id: string, parentId: string | null, confirm = false) =>
    put<{ id: string; parentId: string | null; rootId: string; depth: number; version: number; changed: boolean; moved: string[] }>(
      `/api/work-items/${encodeURIComponent(id)}/parent`,
      confirm ? { parentId, confirm } : { parentId },
    ),
  /** Non-deleting archive: the row and its audit survive as `cancelled`. */
  archiveWorkItem: (id: string) =>
    post<{ workItem: WorkItemFullWire }>(`/api/work-items/${encodeURIComponent(id)}/archive`, {}),
  /** Todos v2 slice 6: the board's lazy tree expansion (roll-ups + spend). */
  getWorkItemTree: (id: string, signal?: AbortSignal) =>
    get<{ tree: WorkItemTreeWire }>(`/api/work-items/${encodeURIComponent(id)}/tree`, signal ? { signal } : undefined),
  /** All visible board trees in one request. */
  getWorkItemTrees: (ids: string[], signal?: AbortSignal) => {
    const q = new URLSearchParams({ ids: ids.join(",") })
    return get<{ trees: Record<string, WorkItemTreeWire> }>(
      `/api/work-items/trees?${q.toString()}`,
      signal ? { signal } : undefined,
    )
  },
  /** Todos v2 slice 6: the switcher's department boards. */
  // Every row, archived included: the prefixes parse Todo ids and a Todo in an archived
  // department still shows where it lives. Each surface filters for itself.
  getDepartments: () => get<{ departments: DepartmentSummaryWire[] }>("/api/departments?includeArchived=true"),
  /** GRS-021a: full Todo detail (property stack + live spend + audit). */
  getWorkItem: async (id: string, signal?: AbortSignal) =>
    withProjectOnTodo(await get<WorkItemDetailWire>(`/api/work-items/${encodeURIComponent(id)}`, signal ? { signal } : undefined)),
  /** Lightweight open-detail enrichment through the existing list route. */
  getWorkItems: (ids: string[], signal?: AbortSignal) => {
    const q = new URLSearchParams({ ids: ids.join(",") })
    return get<{ workItems: WorkItemOpenDetailWire[] }>(
      `/api/work-items?${q.toString()}`,
      signal ? { signal } : undefined,
    )
  },
  /** GRS-002: execution attempts linked to a Todo (the sheet's session link). */
  listWorkItemSessions: (id: string) =>
    get<LinkedSessionWire[]>(`/api/work-items/${encodeURIComponent(id)}/sessions`),
  dispatchTodo: (id: string) =>
    post<{ workItemId: string; sessionId: string; status: string; reused: boolean }>(
      `/api/work-items/${encodeURIComponent(id)}/dispatch`,
      {},
    ),
  /** Start the Dispatcher at `at` (an ISO instant; a past or nearly-now one starts it now). A repeat call reschedules. */
  scheduleDispatch: (id: string, at: string) =>
    post<{ scheduled: boolean; workItemId: string; at?: string }>(`/api/work-items/${encodeURIComponent(id)}/dispatch`, { at }),
  /** Todos v2 slice 2: the comment thread, chronological with limit/offset. */
  listWorkItemComments: (id: string, opts?: { limit?: number; offset?: number }) => {
    const params = new URLSearchParams()
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit))
    if (opts?.offset !== undefined) params.set("offset", String(opts.offset))
    const query = params.toString()
    return get<WorkItemCommentPageWire>(`/api/work-items/${encodeURIComponent(id)}/comments${query ? `?${query}` : ""}`)
  },
  /** Add a comment (or a single-level reply via parentCommentId). Author
   *  identity is stamped server-side from the operator surface. */
  addWorkItemComment: (id: string, body: string, parentCommentId?: string) =>
    post<{ comment: WorkItemCommentWire }>(
      `/api/work-items/${encodeURIComponent(id)}/comments`,
      parentCommentId ? { body, parentCommentId } : { body },
    ),
  editWorkItemComment: (id: string, commentId: string, body: string) =>
    patch<{ comment: WorkItemCommentWire }>(
      `/api/work-items/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`,
      { body },
    ),
  /** Tombstone: the row survives with an empty body; the UI renders [deleted]. */
  deleteWorkItemComment: (id: string, commentId: string) =>
    del<{ comment: WorkItemCommentWire }>(
      `/api/work-items/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`,
    ),
  /** Todos v2 slice 3: the shared label registry (existing labels only). */
  listLabels: () => get<{ labels: WorkItemLabelWire[] }>("/api/labels"),
  /** Make a label (the operator or a manager). A name some label already has answers with that label, unchanged. */
  createLabel: (label: { name: string; color: string | null }) => post<{ label: WorkItemLabelWire }>("/api/labels", label),
  /** Todos v2 slice 5: attachment rows (item-level and per-comment). Asks for
   *  every version: a same-name re-attach supersedes the earlier row, and the
   *  task page lists those under the current one (`supersededBy` names it). */
  listWorkItemAttachments: (id: string) =>
    get<{ attachments: WorkItemAttachmentWire[] }>(`/api/work-items/${encodeURIComponent(id)}/attachments?includeSuperseded=1`),
  /** Multipart upload; `commentId` attaches to that comment instead of the item. */
  uploadWorkItemAttachment: async (id: string, file: File, commentId?: string): Promise<WorkItemAttachmentWire> => {
    const form = new FormData()
    form.append("file", file)
    if (commentId) form.append("commentId", commentId)
    const res = await authFetch(`/api/work-items/${encodeURIComponent(id)}/attachments`, { method: "POST", body: form })
    if (!res.ok) throw await responseError(res)
    return (await res.json()).attachment as WorkItemAttachmentWire
  },
  deleteWorkItemAttachment: (id: string, attachmentId: string) =>
    del<{ removed: boolean }>(`/api/work-items/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`),
  /** Integrity-checked download path, root-relative: the native shell loads it through its transport (see useGatewayMediaSrc), a browser sends its session cookie. */
  workItemAttachmentUrl: (id: string, attachmentId: string): string =>
    isMemberSession()
      ? memberAttachmentPath(id, attachmentId)
      : `/api/work-items/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`,
  /** Todos v2 slice 3: relations (blocks is cycle-checked server-side). */
  addWorkItemRelation: (id: string, kind: WorkItemRelationKindWire, dstId: string) =>
    post<{ relation: unknown }>(`/api/work-items/${encodeURIComponent(id)}/relations`, { kind, dstId }),
  removeWorkItemRelation: async (id: string, kind: WorkItemRelationKindWire, dstId: string): Promise<{ removed: boolean }> => {
    const res = await authFetch(`/api/work-items/${encodeURIComponent(id)}/relations`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, dstId }),
    })
    if (!res.ok) throw await responseError(res)
    return res.json()
  },
  /** Put labels on a Todo, or take them off, by id or name; the others stay (nothing created implicitly). */
  changeWorkItemLabels: (id: string, change: { add: string[] } | { remove: string[] }) =>
    put<{ labels: WorkItemLabelWire[] }>(`/api/work-items/${encodeURIComponent(id)}/labels`, change),
  /** Put a Todo on the operator's Home board, or take it off. */
  setWorkItemKept: (id: string, kept: boolean) =>
    put<{ kept: boolean }>(`/api/work-items/${encodeURIComponent(id)}/kept`, { kept }),
  uploadFile: async (file: File, sessionId?: string): Promise<UploadedFile> => {
    const form = new FormData()
    form.append('file', file)
    // When known, scope the upload to the session so it lands in the date-bucketed uploads dir.
    if (sessionId) form.append('sessionId', sessionId)
    const res = await authFetch("/api/files", { method: 'POST', body: form })
    if (!res.ok) throw await responseError(res)
    return res.json()
  },
};
