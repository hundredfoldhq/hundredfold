import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { queryKeys } from '@/lib/query-keys'
import { useArchiveSession, useBulkDeleteSessions, useDeleteSession, useUnarchiveSession } from '../use-sessions'

vi.mock('@/lib/api', () => {
  const ok = () => Promise.resolve({})
  return { api: { deleteSession: ok, bulkDeleteSessions: ok, archiveSession: ok, unarchiveSession: ok } }
})

const childrenKey = [...queryKeys.sessionDetach('parent'), 'children']
let client: QueryClient
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
const listed = () => client.getQueryData<{ id: string }[]>(childrenKey)!.map((row) => row.id)

beforeEach(() => {
  client = new QueryClient()
  client.setQueryData(childrenKey, [{ id: 'child' }, { id: 'sibling' }])
})

describe("the parent's list of children, with no session event to correct it", () => {
  it('loses a deleted session', async () => {
    const { result } = renderHook(() => useDeleteSession(), { wrapper })
    await act(() => result.current.mutateAsync('child'))
    expect(listed()).toEqual(['sibling'])
  })

  it('loses sessions deleted together', async () => {
    const { result } = renderHook(() => useBulkDeleteSessions(), { wrapper })
    await act(() => result.current.mutateAsync(['child', 'sibling']))
    expect(listed()).toEqual([])
  })

  it.each([['archived', useArchiveSession], ['unarchived', useUnarchiveSession]])('is read again once one is %s', async (_word, useHook) => {
    const { result } = renderHook(() => useHook(), { wrapper })
    expect(client.getQueryState(childrenKey)!.isInvalidated).toBe(false)
    await act(() => result.current.mutateAsync('child'))
    expect(client.getQueryState(childrenKey)!.isInvalidated).toBe(true)
  })
})
