import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { NavigateFunction } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import type { SidebarOrder } from '@/components/chat/chat-sidebar-types'
import { opensByItself } from '@/components/chat/session-sources'
import type { SessionDeleteOptions } from '@/components/chat/pane-session-actions'
import { pickDeleteFallbackId } from '@/components/chat/session-delete-fallback'
import { removeFromSessionsCache, useArchiveSession, useDeleteSession, useUnarchiveSession } from '@/hooks/use-sessions'
import type { useChatTabs } from '@/hooks/use-chat-tabs'
import { clearIntermediateMessages } from '@/lib/conversations'
import { queryKeys } from '@/lib/query-keys'

type SelectSession = (id: string, options?: { replace?: boolean; navigateMobile?: boolean }) => void
type Tabs = Pick<ReturnType<typeof useChatTabs>, 'closeTabBySessionId'>

interface LifecycleOptions {
  selectedIdRef: RefObject<string | null>
  pendingNavRef: RefObject<string | null | undefined>
  sidebarOrderRef: RefObject<SidebarOrder>
  sessionRows: Array<{ id?: unknown; source?: unknown }> | undefined
  /** Whether a session is a console, however far down the list it is (`useIsConsole`). */
  isConsole?: (sessionId: string) => boolean
  /** The chat the route moves to once a session's tab closes (empty when none): where a console falls back to. */
  routeAfterClose?: (sessionId: string) => string
  /** Says the bare address is meant to stay empty, so no chat is picked to fill it. */
  markNoChat?: () => void
  tabs: Tabs
  navigate: NavigateFunction
  selectSession: SelectSession
  /** Drops the pane; a replacement id takes the departing pane's slot. */
  removePane: (sessionId: string, replacementId?: string | null) => void
  setMenuOpen: Dispatch<SetStateAction<boolean>>
}

function useDeleteAction({ selectedIdRef, pendingNavRef, removePane, setMenuOpen, selectSession, navigate }: LifecycleOptions, closeTab: (id: string) => void, fallbackFor: (id: string, knownConsole?: boolean) => string | null) {
  const mutation = useDeleteSession()
  const qc = useQueryClient()
  return useCallback(async (id: string, options?: SessionDeleteOptions) => {
    const wasActive = selectedIdRef.current === id
    const fallback = wasActive ? fallbackFor(id, options?.console) : null
    if (wasActive) pendingNavRef.current = fallback
    try { await mutation.mutateAsync(id) } catch { /* it may already be gone */ }
    clearIntermediateMessages(id)
    // Hand the fallback to the working set with the removal: dropping the pane
    // first advances focus to a sibling, and the fallback navigation would then
    // replace THAT pane instead of the one being deleted.
    removePane(id, fallback)
    closeTab(id)
    setMenuOpen(false)
    if (wasActive && fallback) selectSession(fallback, { replace: true, navigateMobile: false })
    else if (wasActive) {
      pendingNavRef.current = null
      void navigate('/', { replace: true })
    }
    void qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
  }, [closeTab, fallbackFor, mutation, navigate, pendingNavRef, qc, removePane, selectSession, selectedIdRef, setMenuOpen])
}

/** What an archived session leaves behind: its pane and tab go, and the selection moves off it if it was the one open. */
function useArchivedExit({ pendingNavRef, removePane, setMenuOpen, selectSession, navigate }: LifecycleOptions, closeTab: (id: string) => void) {
  const qc = useQueryClient()
  return useCallback((id: string, wasActive: boolean, fallback: string | null, byPerson = true) => {
    removePane(id, fallback)
    closeTab(id)
    if (byPerson) setMenuOpen(false) // a menu the person has open is theirs, not the gateway's to close
    if (wasActive && fallback) selectSession(fallback, { replace: true, navigateMobile: false })
    else if (wasActive) {
      pendingNavRef.current = null
      void navigate('/', { replace: true })
    }
    void qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
  }, [closeTab, navigate, pendingNavRef, qc, removePane, selectSession, setMenuOpen])
}

function useArchiveAction(options: LifecycleOptions, closeTab: (id: string) => void, fallbackFor: (id: string) => string | null) {
  const { selectedIdRef, pendingNavRef } = options
  const mutation = useArchiveSession()
  const exit = useArchivedExit(options, closeTab)
  return useCallback(async (id: string) => {
    const wasActive = selectedIdRef.current === id
    const fallback = wasActive ? fallbackFor(id) : null
    if (wasActive) pendingNavRef.current = fallback
    try { await mutation.mutateAsync(id) } catch {
      if (wasActive) pendingNavRef.current = undefined
      return
    }
    exit(id, wasActive, fallback)
  }, [exit, fallbackFor, mutation, pendingNavRef, selectedIdRef])
}

/** A session the gateway archived on its own (its Todo finished): the same exit as an archive the person asked for. */
function useArchivedByGateway(options: LifecycleOptions, closeTab: (id: string) => void, fallbackFor: (id: string) => string | null) {
  const { selectedIdRef, pendingNavRef } = options
  const qc = useQueryClient()
  const exit = useArchivedExit(options, closeTab)
  return useCallback((id: string) => {
    removeFromSessionsCache(qc, [id])
    const wasActive = selectedIdRef.current === id
    const fallback = wasActive ? fallbackFor(id) : null
    if (wasActive) pendingNavRef.current = fallback
    exit(id, wasActive, fallback, false)
  }, [exit, fallbackFor, pendingNavRef, qc, selectedIdRef])
}

function useUnarchiveAction({ setMenuOpen }: LifecycleOptions) {
  const mutation = useUnarchiveSession()
  const qc = useQueryClient()
  return useCallback(async (id: string) => {
    try {
      await mutation.mutateAsync(id)
      setMenuOpen(false)
      void qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
    } catch { /* retain archived state until the gateway confirms restoration */ }
  }, [mutation, qc, setMenuOpen])
}

export function useSessionLifecycleActions(options: LifecycleOptions) {
  const closeTabBySessionId = options.tabs.closeTabBySessionId
  const closeTab = useCallback((id: string) => {
    closeTabBySessionId(id)
  }, [closeTabBySessionId])
  const { sessionRows, sidebarOrderRef, routeAfterClose, isConsole, markNoChat } = options
  // A console is in no chat list, so it has no neighbour there: the tab that takes its tab's place takes over, as
  // when its tab closes, never the newest session of any kind. A caller that knows says which it is (`console`);
  // without a word, the page's `isConsole` decides.
  const fallbackFor = useCallback((id: string, knownConsole?: boolean) => {
    if (routeAfterClose && (knownConsole ?? isConsole?.(id))) {
      const next = routeAfterClose(id) || null
      // With no tab left, the chat list's next report would open its newest chat on the bare address.
      if (!next) markNoChat?.()
      return next
    }
    // A chat the page would not open on its own is not one to move to either. The deleted one stays in, to keep its place.
    const rows = (sessionRows ?? []).map((session) => ({ id: String(session.id ?? ''), source: session.source as string | undefined }))
    const { sessionIds, readerOnlyIds = [] } = sidebarOrderRef.current
    const readerOnly = new Set([...readerOnlyIds, ...rows.filter((row) => !opensByItself(row)).map((row) => row.id)])
    const landable = (ids: string[]) => ids.filter((other) => other === id || !readerOnly.has(other))
    return pickDeleteFallbackId(landable(sessionIds), landable(rows.map((row) => row.id)), id)
  }, [isConsole, markNoChat, routeAfterClose, sessionRows, sidebarOrderRef])
  const deleteSession = useDeleteAction(options, closeTab, fallbackFor)
  const archiveSession = useArchiveAction(options, closeTab, fallbackFor)
  const closeArchivedSession = useArchivedByGateway(options, closeTab, fallbackFor)
  const unarchiveSession = useUnarchiveAction(options)
  return { deleteSession, archiveSession, closeArchivedSession, unarchiveSession }
}
