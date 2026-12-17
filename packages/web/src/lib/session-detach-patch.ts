import type { QueryClient } from '@tanstack/react-query'
import type { SessionsResponse } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'
import { patchChildren } from '@/lib/session-detach-cache'
import type { ParentDetached, SessionDetachment } from '@/lib/session-detach-api'

/* Apart from session-detach-cache.ts, which every page loads with the gateway's events: only a session tree makes these changes. */

type Row = Record<string, unknown>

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
  patchChildren(qc, (rows) => rows.map((row) => changed(row, change)))
}
