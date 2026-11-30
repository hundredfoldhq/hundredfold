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

/** Shown on a child's page when the parent that spawned it stopped listening. */
export function ParentDetachedNotice({ at }: { at: string }) {
  return (
    <div role="status" data-testid="parent-detached-notice" style={NOTICE}>
      Parent stopped listening at {when(at)}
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
 * Detach state for one session: a marker per child it stopped listening to, a
 * detach control on every other child, and the notice when this session is the
 * detached child. Acts as the operator through the session routes.
 */
function useDetachState(sessionId: string) {
  const view = useQuery({
    queryKey: queryKeys.sessionDetach(sessionId),
    queryFn: () => getSessionDetachView(sessionId),
    refetchInterval: REFRESH_MS,
  })
  const children = useQuery({
    queryKey: [...queryKeys.sessionDetach(sessionId), 'children'],
    queryFn: () => listSessionChildren(sessionId),
    refetchInterval: REFRESH_MS,
  })
  return {
    detachments: view.data?.detachments ?? [],
    parentDetached: view.data?.parentDetached ?? null,
    byId: new Map((children.data ?? []).map((c) => [String(c.id), c])),
  }
}

export function SessionDetachPanel({ sessionId }: { sessionId: string }) {
  const { detachments, parentDetached, byId } = useDetachState(sessionId)
  const actions = useDetachActions(sessionId)
  if (!parentDetached && byId.size === 0 && detachments.length === 0) return null
  const { refusal } = actions
  // The server's refusal already names its blocking Todos; list only any it left out.
  const unnamed = refusal ? refusal.blocking.filter((id) => !names(refusal.message, id)) : []
  return (
    <div data-testid="session-detach-panel" style={PANEL}>
      {parentDetached && <ParentDetachedNotice at={parentDetached.createdAt} />}
      {/* Above the scrolling rows, so a refusal is in view whichever row was clicked. */}
      {refusal && (
        <div role="alert" data-testid="detach-refusal" style={ALERT}>
          <span data-testid="detach-refusal-message" style={ALERT_TEXT}>
            {refusal.message}
            {unnamed.length > 0 && <> Blocking Todos: {unnamed.join(', ')}</>}
          </span>
          <button type="button" style={BTN} aria-label="Dismiss" onClick={actions.dismiss}>×</button>
        </div>
      )}
      <div data-testid="detach-child-list" style={LIST}>
        <ChildRows detachments={detachments} byId={byId} actions={actions} />
      </div>
    </div>
  )
}

/** Floats under the pane's title bar so it is visible over the transcript without moving it. */
const PANEL = {
  position: 'absolute', top: 64, left: 12, right: 12, zIndex: 20, maxHeight: '35%', overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 6,
  padding: '8px 12px', fontSize: 12, borderRadius: 12, border: '1px solid var(--separator)',
  background: 'var(--bg-secondary, var(--bg))', boxShadow: '0 4px 16px rgba(0,0,0,.25)',
} as const
/** Only the rows scroll; the notice and any refusal stay pinned above them. */
const LIST = { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 } as const
const ROW = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } as const
const NOTICE = { flexShrink: 0, color: 'var(--text-secondary)' } as const
const ALERT = { ...ROW, flexShrink: 0, color: 'var(--system-red)' } as const
/** A long refusal scrolls inside about three lines, leaving room for the rows. */
const ALERT_TEXT = { maxHeight: '4.5em', overflowY: 'auto' } as const
const BTN = { color: 'var(--accent)', background: 'none', border: 'none', cursor: 'pointer', fontSize: 12 } as const
