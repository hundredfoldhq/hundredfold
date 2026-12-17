import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { beforeEach, describe, expect, it } from 'vitest'
import type { SessionsResponse } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'
import { detachReadsNaming, dropFromChildren } from '../session-detach-cache'
import { patchDetachment } from '../session-detach-patch'

const AT = '2026-01-02T03:04:05Z'
let qc: QueryClient
const list = () => qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)!.sessions
const children = (id: string) => qc.getQueryData<Record<string, unknown>[]>([...queryKeys.sessionDetach(id), 'children'])!

beforeEach(() => {
  qc = new QueryClient()
  const rows = () => [{ id: 'p', detachments: [] }, { id: 'c', parentSessionId: 'p', parentDetached: null }, { id: 'x' }]
  qc.setQueryData(queryKeys.sessions.all, { sessions: rows(), counts: {}, perGroup: 50 })
  qc.setQueryData([...queryKeys.pins, 'sessions'], rows())
  qc.setQueryData(queryKeys.sessionDetach('p'), { detachments: [], parentDetached: null, todoDetachment: null })
  qc.setQueryData(queryKeys.sessionDetach('c'), { detachments: [], parentDetached: null, todoDetachment: null })
  qc.setQueryData([...queryKeys.sessionDetach('p'), 'children'], [rows()[1]])
})

describe('patchDetachment', () => {
  it('shows a detach, then the re-attach, on both rows wherever they are cached', () => {
    const untouched = list()[2]
    patchDetachment(qc, { parentId: 'p', childId: 'c', at: AT })
    const parent = { parentSessionId: 'p', createdAt: AT }
    expect(list()[0].detachments).toEqual([expect.objectContaining({ childSessionId: 'c', createdAt: AT })])
    expect(list()[1].parentDetached).toEqual(parent)
    expect(list()[2]).toBe(untouched)
    expect(children('p')[0].parentDetached).toEqual(parent)
    expect(qc.getQueryData<Record<string, unknown>[]>([...queryKeys.pins, 'sessions'])![1].parentDetached).toEqual(parent)
    expect(qc.getQueryData<{ detachments: unknown[] }>(queryKeys.sessionDetach('p'))!.detachments).toHaveLength(1)
    expect(qc.getQueryData<{ parentDetached: unknown }>(queryKeys.sessionDetach('c'))!.parentDetached).toEqual(parent)

    patchDetachment(qc, { parentId: 'p', childId: 'c', at: null })
    expect(list()[0].detachments).toEqual([])
    expect(list()[1].parentDetached).toBeNull()
    expect(children('p')[0].parentDetached).toBeNull()
  })

  it("leaves the parent's own detachment when it is a session further up that re-attaches", () => {
    patchDetachment(qc, { parentId: 'p', childId: 'c', at: AT })
    patchDetachment(qc, { parentId: 'top', childId: 'c', at: null })
    expect(list()[1].parentDetached).toEqual({ parentSessionId: 'p', createdAt: AT })
  })

  it('makes no entry for a chat nothing has read', () => {
    patchDetachment(qc, { parentId: 'never', childId: 'read', at: AT })
    expect(qc.getQueryData(queryKeys.sessionDetach('never'))).toBeUndefined()
  })
})

it('drops a deleted session from the children it was listed among', () => {
  dropFromChildren(qc, ['c'])
  expect(children('p')).toEqual([])
  expect(qc.getQueryData(queryKeys.sessionDetach('p'))).toBeTruthy()
})

it('names the chats on screen that list a session, and only those on screen', () => {
  expect(detachReadsNaming(qc, 'c')).toEqual([])
  const stop = new QueryObserver(qc, { queryKey: [...queryKeys.sessionDetach('p'), 'children'], staleTime: Infinity }).subscribe(() => {})
  expect(detachReadsNaming(qc, 'c')).toEqual(['p'])
  expect(detachReadsNaming(qc, 'p')).toEqual(['p'])
  expect(detachReadsNaming(qc, 'x')).toEqual([])
  stop()
})
