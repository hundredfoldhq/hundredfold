export const TODO_WRITE_KEY = ['todo-write'] as const

/** Todo surfaces resync when you return to them: an invalidation that lands
 * while the surface is unmounted must not survive its next mount. */
export const TODO_QUERY_FRESHNESS = { staleTime: 10_000, refetchOnMount: true } as const

export const queryKeys = {
  pins: ['pins'] as const,
  workGrants: {
    all: ['work-grants'] as const,
    overview: ['work-grants', 'overview'] as const,
    history: (range: string) => ['work-grants', 'history', range] as const,
  },
  sessions: {
    all: ['sessions'] as const,
    search: (q: string) => ['sessions', 'search', q] as const,
    detail: (id: string) => ['sessions', id] as const,
    children: (id: string) => ['sessions', id, 'children'] as const,
    transcript: (id: string) => ['sessions', id, 'transcript'] as const,
    queue: (id: string) => ['sessions', id, 'queue'] as const,
    contextUsage: (id: string) => ['sessions', id, 'context-usage'] as const,
    inspector: (id: string) => ['sessions', id, 'inspector'] as const,
  },
  /** A session's name for a link in a transcript; its own root so a sessions invalidation does not refetch every link. */
  sessionLinkName: (id: string) => ['session-link-name', id] as const,
  sessionDetach: (id: string) => ['session-detach', id] as const,
  /** Titles this page saved, by session id, for what shows a session the sessions list does not carry. Never fetched. */
  sessionRenames: ['session-renames'] as const,
  /** The session a `~` tag's eight-character prefix names. Its own root, refreshed only by that session's events. */
  sessionTag: (prefix: string) => ['session-tag', prefix] as const,
  /** What a session's status is waiting on; only fetched while its popup is open. */
  sessionWaitsAll: ['session-waits'] as const,
  sessionWaits: (id: string) => ['session-waits', id] as const,
  subagentTranscript: (sessionId: string, agentId: string) => ['subagent-transcript', sessionId, agentId] as const,
  org: {
    all: ['org'] as const,
    employee: (name: string) => ['org', 'employees', name] as const,
    board: (dept: string) => ['org', 'departments', dept, 'board'] as const,
  },
  cron: {
    all: ['cron'] as const,
    jobs: ['cron-jobs'] as const,
    runs: (id: string) => ['cron', id, 'runs'] as const,
  },
  hooks: {
    all: ['hooks'] as const,
    hooks: ['hooks', 'list'] as const,
    /** The run log for one filter set; the filters are part of the identity,
     *  so switching one reads that slice rather than showing the last one. */
    runs: (filters: Readonly<Record<string, string>>) => ['hooks', 'runs', filters] as const,
    run: (id: string) => ['hooks', 'run', id] as const,
  },
  skills: {
    all: ['skills'] as const,
    detail: (name: string) => ['skills', name] as const,
  },
  notes: {
    all: ['notes'] as const,
    list: (query = '') => query ? ['notes', { query }] as const : ['notes'] as const,
    document: (path: string) => ['note', path] as const,
  },
  engines: {
    all: ['engines'] as const,
  },
  /** GET /api/engine-limits, optionally narrowed to one engine. */
  engineLimits: (engine?: string) => ['engine-limits', engine ?? null] as const,
  /** GET /api/engine-limits/boost: the temporary account boost and the accounts it can name. */
  accountBoost: ['account-boost'] as const,
  /** GET /api/fallback-chains, optionally with an employee subject. */
  fallbackChains: (employee?: string) => ['fallback-chains', employee ?? null] as const,
  config: ['config'] as const,
  status: ['status'] as const,
  workspaces: ['workspaces'] as const,
  onboarding: ['onboarding'] as const,
} as const
