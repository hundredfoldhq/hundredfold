import { queryOptions, useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query-keys'
import { api, type BackgroundActivity, type SessionsResponse } from '@/lib/api'
import { dropFromChildren, refreshDetachReads } from '@/lib/session-detach-cache'

// The query cache holds the full SessionsResponse; both hooks below select from
// the same cached object so there is only ever one network request. Sidebar
// "load more" appends pages into `sessions` via queryClient.setQueryData.
//
// The default payload is only the top-N most-recent sessions per group (server
// SESSION_LIST_PER_GROUP=50). The sidebar augments it client-side via "load more"
// + live WS patches. A plain refetch would REPLACE that augmented cache with the
// bare top-N again, silently trimming everything the user paged in (and, in a busy
// org where session events fire every second, snapping the list back to the 50
// newest on a ~1s debounce). So every refetch MERGES the fresh top-N with the
// sessions already in cache, keyed by id — fresh rows win (newest status /
// activity), previously-loaded extras are preserved. Render-time sorting in the
// sidebar keeps the final order correct regardless of merge order.

const sessionId = (s: Record<string, unknown>) => s.id as string

/** Union the fresh top-N payload with already-cached sessions, fresh rows winning. */
export function mergeSessionsResponse(
  old: SessionsResponse | undefined,
  fresh: SessionsResponse,
): SessionsResponse {
  if (!old || old.sessions.length === 0) return fresh
  const freshIds = new Set(fresh.sessions.map(sessionId))
  const extras = old.sessions.filter((s) => !freshIds.has(sessionId(s)))
  if (extras.length === 0) return fresh
  return { ...fresh, sessions: [...fresh.sessions, ...extras] }
}

/** Shared, merge-on-refetch query fn so loaded pages survive every invalidation. */
function fetchAndMergeSessions(qc: QueryClient) {
  return async (): Promise<SessionsResponse> => {
    const fresh = await api.getSessions()
    const old = qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)
    return mergeSessionsResponse(old, fresh)
  }
}

/** The sessions list. Read again by the first view to mount after a change it was not mounted for: the list is asked for before
 *  there is one (client-providers.tsx), and what the gateway says meanwhile only marks it stale. */
const sessionsRead = (qc: QueryClient) => queryOptions({ queryKey: queryKeys.sessions.all, queryFn: fetchAndMergeSessions(qc), refetchOnMount: true })

/** Asks for the sessions list ahead of the views that show it. */
export const prefetchSessions = (qc: QueryClient): Promise<void> => qc.prefetchQuery(sessionsRead(qc))

/** Surgically patch one cached row's backgroundActivity on a session:background
 *  WS event — no refetch, no invalidation (these can fire frequently while
 *  background agents work). Rows not in the cache are ignored; the next merge
 *  refetch will carry the field. */
export function patchSessionBackgroundActivity(
  qc: QueryClient,
  id: string,
  backgroundActivity: BackgroundActivity | null,
  transportState?: string,
  reportedStatus?: string,
) {
  qc.setQueryData<SessionsResponse>(queryKeys.sessions.all, (old) => {
    if (!old) return old
    let changed = false
    const sessions = old.sessions.map((s) => {
      if (sessionId(s) !== id) return s
      changed = true
      const active = (backgroundActivity?.activeStreams ?? 0) > 0
      const status = typeof s.status === 'string' ? s.status : undefined
      const queueDepth = typeof s.queueDepth === 'number' ? s.queueDepth : 0
      // A session paused on a limit holds its queue slot, so its transport is still running.
      const nextTransportState = transportState ?? (active
        ? 'running'
        : status === 'running' || status === 'waiting'
          ? 'running'
          : status === 'error'
            ? 'error'
            : status === 'interrupted'
              ? 'interrupted'
              : queueDepth > 0
                ? 'queued'
                : 'idle')
      // The gateway reports a session running while its background sub-agents
      // work, and idle again once they are done.
      return { ...s, backgroundActivity, transportState: nextTransportState, ...(reportedStatus ? { status: reportedStatus } : {}) }
    })
    return changed ? { ...old, sessions } : old
  })
}

/** Drop sessions from the cached list immediately (deletes must beat the merge). */
export function removeFromSessionsCache(qc: QueryClient, ids: Iterable<string>) {
  const idSet = new Set(ids)
  qc.setQueryData<SessionsResponse>(queryKeys.sessions.all, (old) =>
    old ? { ...old, sessions: old.sessions.filter((s) => !idSet.has(sessionId(s))) } : old,
  )
}

/** Reflect a successful stop immediately; the authoritative refetch follows. */
export function patchStoppedSession(qc: QueryClient, id: string) {
  qc.setQueryData<SessionsResponse>(queryKeys.sessions.all, (old) => {
    if (!old) return old
    let changed = false
    const sessions = old.sessions.map((session) => {
      if (sessionId(session) !== id) return session
      changed = true
      return {
        ...session,
        status: 'interrupted',
        transportState: 'interrupted',
        turnProgress: null,
      }
    })
    return changed ? { ...old, sessions } : old
  })
}

/** The pinned sessions, which the lists add to their loaded page (a pinned row may be on no page). */
const PINNED_SESSIONS_KEY = [...queryKeys.pins, 'sessions'] as const

type RenamedTitles = Readonly<Record<string, string>>

/**
 * Show a rename immediately, in the sessions list and in the pinned ones; the authoritative refetch follows. A session
 * on neither (one looked up once for its tab) has no refetch to bring the title, so the rename is also kept by id for
 * what shows such a session (useRenamedTitles).
 */
export function patchRenamedSession(qc: QueryClient, id: string, title: string) {
  qc.setQueryData<RenamedTitles>(queryKeys.sessionRenames, (old) => ({ ...old, [id]: title }))
  qc.setQueryData<Record<string, unknown>[]>(PINNED_SESSIONS_KEY, (old) => {
    if (!old || !old.some((session) => sessionId(session) === id)) return old
    return old.map((session) => (sessionId(session) === id ? { ...session, title } : session))
  })
  qc.setQueryData<SessionsResponse>(queryKeys.sessions.all, (old) => {
    if (!old) return old
    let changed = false
    const sessions = old.sessions.map((session) => {
      if (sessionId(session) !== id) return session
      changed = true
      return { ...session, title }
    })
    return changed ? { ...old, sessions } : old
  })
}

/** `enabled` is false where the list is not the reader's to ask for: a board member's app. */
export function useSessions(enabled = true) {
  const qc = useQueryClient()
  return useQuery({
    ...sessionsRead(qc),
    enabled,
    select: (d: SessionsResponse) => d.sessions,
  })
}

/** The titles this page saved, by session id (patchRenamedSession): read from the cache only, never fetched. */
export function useRenamedTitles(): RenamedTitles {
  return useQuery<RenamedTitles>({
    queryKey: queryKeys.sessionRenames,
    queryFn: () => ({}),
    enabled: false,
    initialData: {},
    staleTime: Infinity,
    gcTime: Infinity,
  }).data
}

export function usePinnedSessions() {
  return useQuery({
    queryKey: PINNED_SESSIONS_KEY,
    queryFn: api.getPinnedSessions,
  })
}

export function useSessionCounts() {
  const qc = useQueryClient()
  return useQuery({
    ...sessionsRead(qc),
    select: (d: SessionsResponse) => ({ counts: d.counts, perGroup: d.perGroup }),
  })
}

// Server-side search across ALL sessions (not just the loaded page). Enabled
// only when there's a query; results are short-lived since they reflect a search.
export function useSessionSearch(query: string) {
  const q = query.trim()
  return useQuery({
    queryKey: queryKeys.sessions.search(q),
    queryFn: () => api.searchSessions(q),
    enabled: q.length > 0,
    staleTime: 10_000,
  })
}

export function useUpdateSession() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: { title?: string } }) =>
      api.updateSession(id, data),
    onMutate: ({ id, data }) => { if (data.title !== undefined) patchRenamedSession(qc, id, data.title) },
    // A rename that did not save is not kept: the lists refetch below, and a looked-up session shows its own title again.
    onError: (_error, { id, data }) => {
      if (data.title === undefined) return
      qc.setQueryData<RenamedTitles>(queryKeys.sessionRenames, (old) => {
        if (!old || old[id] !== data.title) return old
        const { [id]: _dropped, ...rest } = old
        return rest
      })
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
      void qc.invalidateQueries({ queryKey: PINNED_SESSIONS_KEY })
    },
  })
}

export function useDeleteSession() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.deleteSession(id),
    // Drop the row before invalidating — otherwise the merge-on-refetch would
    // re-add it as a "previously loaded" extra and the delete wouldn't stick.
    onSuccess: (_data, id) => {
      removeFromSessionsCache(qc, [id])
      dropFromChildren(qc, [id])
      qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
    },
  })
}

export function useStopSession() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.stopSession(id),
    onSuccess: (_data, id) => {
      patchStoppedSession(qc, id)
      qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
    },
    onError: () => qc.invalidateQueries({ queryKey: queryKeys.sessions.all }),
  })
}

/** Archive hides a retained session from normal lists; search remains the
 * recovery surface, so invalidate both list and search query families. */
export function useArchiveSession() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.archiveSession(id),
    onSuccess: (_data, id) => {
      removeFromSessionsCache(qc, [id])
      qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
      // Its parent's inspector still lists it, now as archived.
      refreshDetachReads(qc)
    },
  })
}

export function useUnarchiveSession() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.unarchiveSession(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
      refreshDetachReads(qc)
    },
  })
}

export function useBulkDeleteSessions() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) => api.bulkDeleteSessions(ids),
    onSuccess: (_data, ids) => {
      removeFromSessionsCache(qc, ids)
      dropFromChildren(qc, ids)
      qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
    },
  })
}

export function useDuplicateSession() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.duplicateSession(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.sessions.all }),
  })
}
