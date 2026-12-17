import type { QueryClient } from '@tanstack/react-query'
import type { SessionsResponse } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'
import type { ParentDetached, SessionDetachment } from '@/lib/session-detach-api'

type Row = Record<string, unknown>

/** The detach reads of every chat on screen: each one's own view, and the children it spawned. */
const DETACH_READS = ['session-detach'] as const

export interface DetachChange {
  parentId: string
  childId: string
  /** When the parent detached, or null once it has re-attached. */
  at: string | null
}

function changed(row: Row, { parentId, childId, at }: DetachChange): Row {
  if (row.id === parentId) {
    const others = (Array.isArray(row.detachments) ? (row.detachments as SessionDetachment[]) : []).filter((one) => one.childSessionId !== childId)
    return { ...row, detachments: at === null ? others : [...others, { childSessionId: childId, createdAt: at, createdBy: 'operator', suppressed: 0 }] }
  }
  if (row.id !== childId) return row
  if (at !== null) return { ...row, parentDetached: { parentSessionId: parentId, createdAt: at } }
  return (row.parentDetached as ParentDetached | null | undefined)?.parentSessionId === parentId ? { ...row, parentDetached: null } : row
}

/**
 * Show a detach or re-attach at once wherever either session is listed; the gateway's own events bring the
 * authoritative rows after. The sessions list keeps rows past its first page as they were loaded, so for those
 * this is the only thing that moves them.
 */
export function patchDetachment(qc: QueryClient, change: DetachChange): void {
  qc.setQueryData<SessionsResponse>(queryKeys.sessions.all, (old) => old && { ...old, sessions: old.sessions.map((row) => changed(row, change)) })
  qc.setQueryData<Row[]>([...queryKeys.pins, 'sessions'], (old) => old?.map((row) => changed(row, change)))
  qc.setQueryData<Row>(queryKeys.sessionDetach(change.parentId), (old) => old && changed({ ...old, id: change.parentId }, change))
  qc.setQueryData<Row>(queryKeys.sessionDetach(change.childId), (old) => old && changed({ ...old, id: change.childId }, change))
  qc.setQueriesData<Row[] | Row>({ queryKey: DETACH_READS, predicate: ({ queryKey }) => queryKey[2] === 'children' }, (old) => (Array.isArray(old) ? old.map((row) => changed(row, change)) : old))
}

/** A deleted session leaves the children it was listed among at once, as it leaves the sessions list. */
export function dropFromChildren(qc: QueryClient, ids: Iterable<string>): void {
  const gone = new Set(ids)
  qc.setQueriesData<Row[] | Row>({ queryKey: DETACH_READS, predicate: ({ queryKey }) => queryKey[2] === 'children' }, (old) => (Array.isArray(old) ? old.filter((row) => !gone.has(String(row.id))) : old))
}

/** The chats on screen whose detach reads name `sessionId`: the chat itself, or one it is a child of. */
export function detachReadsNaming(qc: QueryClient, sessionId: string): string[] {
  const found = new Set<string>()
  for (const query of qc.getQueryCache().findAll({ queryKey: DETACH_READS, type: 'active' })) {
    const chat = String(query.queryKey[1])
    const rows = query.state.data
    if (chat === sessionId || (Array.isArray(rows) && rows.some((row: Row) => row.id === sessionId))) found.add(chat)
  }
  return [...found]
}

export function refreshDetachReads(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: DETACH_READS })
}
