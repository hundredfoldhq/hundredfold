/**
 * The two host doors of `@hundredfold/app`, re-exported by `index.d.ts`.
 *
 * `AppHost` is `ctx.host`, for code that runs in the gateway. `PageHost` is `host`, for code that runs in the page.
 * Their records differ: the gateway hands over the whole row, the page the columns a view draws. Every record is spelled
 * out here, because an app cannot install the gateway's own types.
 */

/* ── Shared by both ─────────────────────────────────────────────────────────────────────────────────────────────── */

export type TodoStatus = 'backlog' | 'executing' | 'in_review' | 'done' | 'blocked' | 'cancelled'

export type NoticeLevel = 'info' | 'warning' | 'error'

/** A message for a configured connector. */
export interface ConnectorMessage {
  /** The channel as that connector spells it: a Slack channel id, a chat id. */
  channel: string
  text: string
  /** Reply into a thread rather than to the channel, where the connector has threads at all. */
  thread?: string
}

/** A cron job as apps read it. Its prompt, model and delivery target are not included. */
export interface CronJob {
  id: string
  name: string
  schedule: string
  enabled: boolean
  employee: string | null
  engine: string | null
  timezone: string | null
}

/** A note as `notes.list` returns it: everything but the body. */
export interface NoteSummary {
  /** Path below the instance home, for example `knowledge/product/brief.md`. */
  path: string
  title: string
  /** The first lines of the body. */
  preview: string
  /** Folder below `knowledge/`; the empty string at the top level. */
  folder: string
  updatedAt: string
  /** The version an update must name to win. */
  revision: string
}

/** A note with its Markdown. */
export interface NoteDocument extends NoteSummary {
  body: string
}

export interface NoteDraft {
  title: string
  body: string
  /** A folder under the notes root. Omitted, the note lands at the top level. */
  folder?: string
}

/** One match of a knowledge search. */
export interface KnowledgeHit {
  path: string
  title: string
  /** A few words around the first match, with the matched word wrapped in «». */
  snippet: string
  matchCount: number
}

/* ── `ctx.host`, in the gateway ─────────────────────────────────────────────────────────────────────────────────── */

export interface Todo {
  id: string
  title: string
  body: string | null
  status: TodoStatus
  department: string | null
  assignee: string | null
  /** The person responsible, `@operator` or `user:<id>`. */
  humanAssignee: string | null
  createdBy: string
  parentId: string | null
  rootId: string
  depth: number
  dueAt: string | null
  /** Nothing starts the Todo before this ISO instant. */
  startAt: string | null
  priority: number
  rank: number | null
  version: number
  source: 'human' | 'delegation' | 'cron' | 'workflow' | 'session' | 'connector' | 'goal'
  sourceRef: string | null
  /** Times the Todo was sent back from review. */
  rounds: number
  budgetUsd: number | null
  createdAt: string
  updatedAt: string
  closedAt: string | null
}

export interface TodoFilter {
  status?: TodoStatus
  department?: string
  /** An employee, `@operator`, or `@unassigned`. */
  assignee?: string
  /** `@operator` or `user:<id>`; several, comma-separated, match any of them. */
  humanAssignee?: string
  source?: Todo['source']
  createdBy?: string
  parentId?: string
  rootId?: string
  /** Every Todo below this one, never the Todo itself. */
  descendantOf?: string
  rootsOnly?: boolean
  /** Pinned Todos only. */
  kept?: boolean
  /** Pinned or created by the operator. */
  home?: boolean
  label?: string
  /** A sprint's id or name, `active` or `none`; a list matches any of them. */
  sprint?: string | readonly string[]
  /** Full-text search over title, body and comments. */
  text?: string
  since?: string
  until?: string
  /** `closed`: newest closed first. `kept`: pinned first. */
  order?: 'closed' | 'kept'
  limit?: number
  offset?: number
}

/** What an app may set when it creates a Todo. The gateway records which app made it. */
export interface TodoDraft {
  title: string
  body?: string
  assignee?: string
  department?: string
  parentId?: string
  /** 0 (highest) to 3 (lowest). */
  priority?: number
}

export interface TodoComment {
  id: string
  workItemId: string
  parentCommentId: string | null
  authorKind: 'operator' | 'employee' | 'system'
  author: string
  body: string
  createdAt: string
  editedAt: string | null
  deletedAt: string | null
  sessionId?: string
  repliedToId?: string
  editedBy?: string
}

export interface SpawnRequest {
  prompt: string
  /** An employee from the org. Omitted, the session runs on the gateway's defaults. */
  employee?: string
  engine?: string
  model?: string
}

export interface SessionSummary {
  id: string
  engine: string
  model: string | null
  employee: string | null
  title: string | null
  status: 'idle' | 'running' | 'error' | 'waiting' | 'interrupted'
  source: string
  sourceRef: string
  parentSessionId: string | null
  createdAt: string
  lastActivity: string
  lastError: string | null
}

export interface Employee {
  name: string
  displayName: string
  department: string
  rank: 'executive' | 'manager' | 'senior' | 'employee'
  engine: string
  model?: string
  persona: string
  emoji?: string
  effortLevel?: string
  reportsTo?: string | string[]
}

/** The gateway's verbs, as `ctx.host`. Every one is a promise. */
export interface AppHost {
  todos: {
    list(filter?: TodoFilter): Promise<Todo[]>
    create(draft: TodoDraft): Promise<Todo>
    comment(todoId: string, body: string): Promise<TodoComment>
  }
  sessions: { spawn(request: SpawnRequest): Promise<SessionSummary> }
  employees: { list(): Promise<Employee[]> }
  notes: {
    list(query?: string): Promise<NoteSummary[]>
    read(path: string): Promise<NoteDocument>
    create(draft: NoteDraft): Promise<NoteDocument>
  }
  connectors: { send(connector: string, message: ConnectorMessage): Promise<void> }
  cron: {
    jobs(): Promise<CronJob[]>
    runs(jobId: string, limit?: number): Promise<Record<string, unknown>[]>
  }
  knowledge: { search(query: string): Promise<KnowledgeHit[]> }
  /** Show a notice on the dashboard. Never rejects. */
  notify(message: string, level?: NoticeLevel): Promise<void>
}

/* ── `host`, in the page ────────────────────────────────────────────────────────────────────────────────────────── */

export interface HostState {
  readonly activeSession: string | null
  readonly gatewayStatus: 'connected' | 'disconnected'
}

/** A gateway event as an app sees it. Narrow `payload` yourself. */
export interface HostEvent {
  readonly event: string
  readonly payload: unknown
}

export interface HostNotice {
  title: string
  description?: string
  level?: NoticeLevel
}

/** A Todo as the page's list returns it. */
export interface HostTodo {
  id: string
  title: string
  status: TodoStatus
  assignee: string | null
  department: string | null
  parentId: string | null
  updatedAt: string
}

export interface HostTodoFilter {
  status?: TodoStatus
  assignee?: string
  rootsOnly?: boolean
  /** Defaults to 20; at most 100. */
  limit?: number
}

export interface HostTodoDraft {
  title: string
  body?: string
  department?: string
  parentId?: string
  priority?: number
}

export interface HostTodoComment {
  id: string
  workItemId: string
  author: string
  body: string
  createdAt: string
}

export interface HostSession {
  id: string
  engine: string
  employee: string | null
  status: string
  title: string | null
}

export interface HostEmployee {
  name: string
  displayName: string
  department: string
  rank: string
  engine: string
  model: string
  role?: string
}

/** One past run of a cron job. A field the run log did not record is absent. */
export interface HostCronRun {
  id?: string
  jobId?: string
  timestamp?: string
  startedAt?: string
  finishedAt?: string
  sessionKey?: string
  status?: 'success' | 'error' | 'started' | 'skipped' | 'duplicate' | 'expired'
  exitCode?: number
  durationMs?: number
  duration?: string
}

export interface PageHost {
  readonly state: {
    getSnapshot(): HostState
    subscribe(listener: (state: HostState) => void): () => void
  }
  /** Subscribe to one gateway event type; returns the unsubscribe. */
  onEvent(type: string, handler: (frame: HostEvent) => void): () => void
  /** Navigate the dashboard. */
  navigate(path: string): void
  notify(message: string, level?: NoticeLevel): void
  notify(notice: HostNotice): void
  todos: {
    list(filter?: HostTodoFilter): Promise<HostTodo[]>
    create(draft: HostTodoDraft): Promise<HostTodo>
    comment(todoId: string, body: string): Promise<HostTodoComment>
  }
  sessions: { spawn(request: SpawnRequest): Promise<HostSession> }
  employees: { list(): Promise<HostEmployee[]> }
  notes: {
    list(query?: string): Promise<NoteSummary[]>
    read(path: string): Promise<NoteDocument>
    create(draft: NoteDraft): Promise<NoteDocument>
  }
  connectors: { send(connector: string, message: ConnectorMessage): Promise<void> }
  cron: {
    jobs(): Promise<CronJob[]>
    runs(jobId: string, limit?: number): Promise<HostCronRun[]>
  }
  knowledge: { search(query: string): Promise<KnowledgeHit[]> }
}
