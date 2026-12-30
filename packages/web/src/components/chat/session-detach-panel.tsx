import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query-keys'
import { detachedWhen } from '@/components/chat/session-detach-state'
import { type SessionDetachment, getSessionDetachView, listSessionChildren } from '@/lib/session-detach-api'
import { Banner } from '@/components/ui/banner'

const REFRESH_MS = 15_000
// One object each, so what is worked out from them is not worked out again on every render.
const NO_DETACHMENTS: SessionDetachment[] = []
const NO_CHILDREN: Record<string, unknown>[] = []

/**
 * Shown on a child's page when the parent that spawned it stopped listening. It sits in the pane's flow,
 * under the title bar, so it moves the transcript down rather than covering it. With `belowFloatingHeader`
 * (a lone chat, whose page header floats over the top of the pane) it starts below that header instead of under it.
 */
export function ParentDetachedNotice({ at, belowFloatingHeader = false }: { at: string; belowFloatingHeader?: boolean }) {
  return (
    <Banner level="info" data-testid="parent-detached-notice" className={NOTICE} style={belowFloatingHeader ? { marginTop: 'var(--pane-header-band)' } : undefined}>
      Parent stopped listening at {detachedWhen(at)}
    </Banner>
  )
}

/** Shown when the operator took this session off a Todo: it still runs, but the Todo no longer counts it. */
export function TodoDetachedNotice({ workItemId, at, belowFloatingHeader = false }: { workItemId: string; at: string; belowFloatingHeader?: boolean }) {
  return (
    <Banner level="info" data-testid="todo-detached-notice" className={NOTICE} style={belowFloatingHeader ? { marginTop: 'var(--pane-header-band)' } : undefined}>
      Detached from {workItemId} at {detachedWhen(at)}
    </Banner>
  )
}

/**
 * Detach state for one session: the children it spawned (archived ones and those past the sessions list's first
 * page included), those it stopped listening to, and whether this session is itself the detached child.
 * Pass null for a chat with no session yet.
 */
export function useSessionChildren(sessionId: string | null) {
  const enabled = sessionId !== null
  const id = sessionId ?? ''
  const view = useQuery({
    queryKey: queryKeys.sessionDetach(id),
    queryFn: () => getSessionDetachView(id),
    refetchInterval: REFRESH_MS,
    enabled,
  })
  const children = useQuery({
    queryKey: [...queryKeys.sessionDetach(id), 'children'],
    queryFn: () => listSessionChildren(id),
    refetchInterval: REFRESH_MS,
    enabled,
  })
  return {
    /** False until the session has been read: the fields below then say nothing yet. */
    known: view.data !== undefined,
    detachments: view.data?.detachments ?? NO_DETACHMENTS,
    parentDetached: view.data?.parentDetached ?? null,
    todoDetachment: view.data?.todoDetachment ?? null,
    children: children.data ?? NO_CHILDREN,
  }
}

/** In flow, one line under the title bar: it moves the transcript down rather than covering it. */
const NOTICE = 'shrink-0 rounded-none border-b border-[var(--separator)] px-3 py-1 text-[12px]'
