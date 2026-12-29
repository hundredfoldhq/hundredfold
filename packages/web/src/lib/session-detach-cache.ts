import type { QueryClient } from '@tanstack/react-query'

type Row = Record<string, unknown>

/** The detach reads of every chat on screen: each one's own view, and the children it spawned. */
const DETACH_READS = ['session-detach'] as const

/** Change every cached list of a chat's children; its other reads are left alone. */
export function patchChildren(qc: QueryClient, patch: (rows: Row[]) => Row[]): void {
  qc.setQueriesData<Row[] | Row>({ queryKey: DETACH_READS }, (old) => (Array.isArray(old) ? patch(old) : old))
}

/** A deleted session leaves the children it was listed among at once, as it leaves the sessions list. */
export function dropFromChildren(qc: QueryClient, ids: Iterable<string>): void {
  const gone = new Set(ids)
  patchChildren(qc, (rows) => rows.filter((row) => !gone.has(String(row.id))))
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
