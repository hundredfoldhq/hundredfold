import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query-keys'
import {
  DetachError, type SessionDetachment, detachChild, getSessionDetachView, listSessionChildren, reattachChild,
} from '@/lib/session-detach-api'

const REFRESH_MS = 15_000

function when(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

function childLabel(child: Record<string, unknown> | undefined, id: string): string {
  const title = typeof child?.title === 'string' && child.title ? child.title : null
  const employee = typeof child?.employee === 'string' && child.employee ? child.employee : null
  return title ?? employee ?? id
}

/**
 * Shown on a child's page when the parent that spawned it stopped listening. It sits in the pane's flow,
 * under the title bar, so it moves the transcript down rather than covering it. With `belowFloatingHeader`
 * (a lone chat, whose page header floats over the top of the pane) it starts below that header instead of under it.
 */
export function ParentDetachedNotice({ at, belowFloatingHeader = false }: { at: string; belowFloatingHeader?: boolean }) {
  return (
    <div role="status" data-testid="parent-detached-notice" style={belowFloatingHeader ? { ...NOTICE, marginTop: 'var(--pane-header-band)' } : NOTICE}>
      Parent stopped listening at {when(at)}
    </div>
  )
}

/** Shown when the operator took this session off a Todo: it still runs, but the Todo no longer counts it. */
export function TodoDetachedNotice({ workItemId, at, belowFloatingHeader = false }: { workItemId: string; at: string; belowFloatingHeader?: boolean }) {
  return (
    <div role="status" data-testid="todo-detached-notice" style={belowFloatingHeader ? { ...NOTICE, marginTop: 'var(--pane-header-band)' } : NOTICE}>
      Detached from {workItemId} at {when(at)}
    </div>
  )
}

/** Whether `text` names `id` as a whole token, so `T-1` is not found inside `T-10`. */
function names(text: string, id: string): boolean {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\w-])${escaped}(?![\\w-])`).test(text)
}

interface Refusal { child: string; message: string; blocking: string[] }

function useDetachActions(sessionId: string) {
  const qc = useQueryClient()
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const act = useMutation({
    mutationFn: ({ child, detach }: { child: string; detach: boolean }) =>
      detach ? detachChild(sessionId, child) : reattachChild(sessionId, child),
    onMutate: () => setRefusal(null),
    onError: (err, { child }) => {
      setRefusal(err instanceof DetachError
        ? { child, message: err.message, blocking: err.blockingTodos }
        : { child, message: err instanceof Error ? err.message : 'Request failed', blocking: [] })
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.sessionDetach(sessionId) }),
  })
  return {
    refusal,
    pending: act.isPending,
    run: (child: string, detach: boolean) => act.mutate({ child, detach }),
    dismiss: () => setRefusal(null),
  }
}

function ChildRows({ detachments, byId, actions }: {
  detachments: SessionDetachment[]
  byId: Map<string, Record<string, unknown>>
  actions: ReturnType<typeof useDetachActions>
}) {
  const detachedIds = new Set(detachments.map((d) => d.childSessionId))
  const attached = [...byId.keys()].filter((c) => !detachedIds.has(c))
  return (
    <>
      {detachments.map((d) => (
        <div key={d.childSessionId} data-testid="detached-child" style={ROW}>
          <span>
            <strong>{childLabel(byId.get(d.childSessionId), d.childSessionId)}</strong>{' '}
            detached {when(d.createdAt)} · {d.suppressed} suppressed {d.suppressed === 1 ? 'wake' : 'wakes'}
          </span>
          <button type="button" style={BTN} disabled={actions.pending} onClick={() => actions.run(d.childSessionId, false)}>Re-attach</button>
        </div>
      ))}
      {attached.map((c) => (
        <div key={c} data-testid="attached-child" style={ROW}>
          <span>{childLabel(byId.get(c), c)}</span>
          <button type="button" style={BTN} disabled={actions.pending} onClick={() => actions.run(c, true)}>Detach</button>
        </div>
      ))}
    </>
  )
}

/**
 * Detach state for one session: the children it spawned, a marker per child it
 * stopped listening to, and whether this session is itself the detached child.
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
  const detachments = view.data?.detachments ?? []
  const byId = new Map((children.data ?? []).map((c) => [String(c.id), c]))
  return {
    detachments,
    parentDetached: view.data?.parentDetached ?? null,
    todoDetachment: view.data?.todoDetachment ?? null,
    byId,
    /** Whether the session has any child to list, attached or detached. */
    hasChildren: byId.size > 0 || detachments.length > 0,
  }
}

/** The child list with Detach / Re-attach, and a refused detach's message above it. */
export function ChildSessionsList({ sessionId, state }: { sessionId: string; state: ReturnType<typeof useSessionChildren> }) {
  const { detachments, byId } = state
  const actions = useDetachActions(sessionId)
  const { refusal } = actions
  // The server's refusal already names its blocking Todos; list only any it left out.
  const unnamed = refusal ? refusal.blocking.filter((id) => !names(refusal.message, id)) : []
  return (
    <div data-testid="session-detach-panel" style={PANEL}>
      {/* Above the scrolling rows, so a refusal is in view whichever row was clicked. */}
      {refusal && (
        <div role="alert" data-testid="detach-refusal" style={ALERT}>
          <span data-testid="detach-refusal-message" style={ALERT_TEXT}>
            {refusal.message}
            {unnamed.length > 0 && <> Blocking Todos: {unnamed.join(', ')}</>}
          </span>
          <button type="button" style={BTN} aria-label="Dismiss message" onClick={actions.dismiss}>×</button>
        </div>
      )}
      <div data-testid="detach-child-list" style={LIST}>
        <ChildRows detachments={detachments} byId={byId} actions={actions} />
      </div>
    </div>
  )
}

const PANEL = { display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0, fontSize: 13 } as const
/** Only the rows scroll; any refusal stays pinned above them. */
const LIST = { flex: '1 1 auto', minHeight: 0, maxHeight: '50vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 } as const
const ROW = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } as const
/** In flow, one line under the title bar: it moves the transcript down rather than covering it. */
const NOTICE = { flexShrink: 0, padding: '4px 12px', fontSize: 12, color: 'var(--text-secondary)', borderBottom: '1px solid var(--separator)' } as const
const ALERT = { ...ROW, flexShrink: 0, color: 'var(--system-red)' } as const
/** A long refusal scrolls inside about three lines, leaving room for the rows. */
const ALERT_TEXT = { maxHeight: '4.5em', overflowY: 'auto' } as const
const BTN = { color: 'var(--accent)', background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 } as const
