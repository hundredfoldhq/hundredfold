import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useSessionLifecycleActions } from '../use-session-lifecycle-actions'

const mutation = vi.hoisted(() => ({ mutateAsync: vi.fn() }))
const removeFromSessionsCache = vi.hoisted(() => vi.fn())

vi.mock('@/hooks/use-sessions', () => ({
  removeFromSessionsCache,
  useDeleteSession: () => mutation,
  useArchiveSession: () => mutation,
  useUnarchiveSession: () => mutation,
}))

describe('useSessionLifecycleActions', () => {
  it('keeps action identities stable when its options literal is rebuilt', () => {
    const client = new QueryClient()
    const values = {
      selectedIdRef: { current: 'a' },
      pendingNavRef: { current: undefined },
      sidebarOrderRef: { current: { sessionIds: ['a'], employeeNames: [], employeeSessionMap: {} } },
      sessionRows: [{ id: 'a' }],
      tabs: { closeTabBySessionId: vi.fn() },
      navigate: vi.fn(),
      selectSession: vi.fn(),
      removePane: vi.fn(),
      setMenuOpen: vi.fn(),
    }
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result, rerender } = renderHook(
      () => useSessionLifecycleActions({ ...values, tabs: { ...values.tabs } }),
      { wrapper },
    )
    const first = result.current

    rerender()

    expect(result.current.deleteSession).toBe(first.deleteSession)
    expect(result.current.archiveSession).toBe(first.archiveSession)
    expect(result.current.closeArchivedSession).toBe(first.closeArchivedSession)
    expect(result.current.unarchiveSession).toBe(first.unarchiveSession)
  })
})

describe('closeArchivedSession: a session the gateway archived (its Todo finished)', () => {
  function setup(selected: string | null, order: string[] = ['a', 'b', 'c']) {
    const values = {
      selectedIdRef: { current: selected },
      pendingNavRef: { current: undefined as string | null | undefined },
      sidebarOrderRef: { current: { sessionIds: order, employeeNames: [], employeeSessionMap: {} } },
      sessionRows: order.map((id) => ({ id })),
      tabs: { closeTabBySessionId: vi.fn() },
      navigate: vi.fn(),
      selectSession: vi.fn(),
      removePane: vi.fn(),
      setMenuOpen: vi.fn(),
    }
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useSessionLifecycleActions(values), { wrapper })
    return { values, result, client }
  }

  it('closes the pane and tab and leaves the cache and an unrelated selection alone', () => {
    removeFromSessionsCache.mockClear()
    const { values, result, client } = setup('a')
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    result.current.closeArchivedSession('c')
    expect(removeFromSessionsCache).toHaveBeenCalledWith(client, ['c'])
    expect(values.removePane).toHaveBeenCalledWith('c', null)
    expect(values.tabs.closeTabBySessionId).toHaveBeenCalledWith('c')
    expect(values.selectSession).not.toHaveBeenCalled()
    expect(values.navigate).not.toHaveBeenCalled()
    expect(invalidate).toHaveBeenCalled()
    // A menu the person has open is theirs: only their own archive click closes it.
    expect(values.setMenuOpen).not.toHaveBeenCalled()
  })

  it('moves the open chat to the fallback, replacing its history entry, as a manual archive does', () => {
    const { values, result } = setup('b')
    result.current.closeArchivedSession('b')
    expect(values.pendingNavRef.current).toBe('c')
    expect(values.removePane).toHaveBeenCalledWith('b', 'c')
    expect(values.tabs.closeTabBySessionId).toHaveBeenCalledWith('b')
    expect(values.selectSession).toHaveBeenCalledWith('c', { replace: true, navigateMobile: false })
  })

  it('goes home when the open chat was the only one', () => {
    const { values, result } = setup('a', ['a'])
    result.current.closeArchivedSession('a')
    expect(values.pendingNavRef.current).toBeNull()
    expect(values.navigate).toHaveBeenCalledWith('/', { replace: true })
    expect(values.selectSession).not.toHaveBeenCalled()
  })

  it('exits exactly as the person archiving it does', async () => {
    mutation.mutateAsync.mockResolvedValue({})
    const manual = setup('b')
    await manual.result.current.archiveSession('b')
    const gateway = setup('b')
    gateway.result.current.closeArchivedSession('b')
    for (const key of ['removePane', 'selectSession', 'navigate'] as const) {
      expect(gateway.values[key].mock.calls).toEqual(manual.values[key].mock.calls)
    }
    expect(gateway.values.tabs.closeTabBySessionId.mock.calls).toEqual(manual.values.tabs.closeTabBySessionId.mock.calls)
    expect(gateway.values.pendingNavRef.current).toBe(manual.values.pendingNavRef.current)
  })
})

describe('deleteSession: where the route goes once the open session is deleted', () => {
  // Chats a, b, c in the chat list; consoles t1 (newest of all) and t2, which no chat list holds.
  const rows = [{ id: 't1', engine: 'terminal', source: 'terminal' }, { id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 't2', engine: 'terminal', source: 'terminal' }]
  function setup(selected: string, routeAfterClose: (id: string) => string) {
    const values = {
      selectedIdRef: { current: selected as string | null },
      pendingNavRef: { current: undefined as string | null | undefined },
      sidebarOrderRef: { current: { sessionIds: ['a', 'b', 'c'], employeeNames: [], employeeSessionMap: {} } },
      sessionRows: rows,
      isConsole: (id: string) => rows.some((row) => row.id === id && row.engine === 'terminal'),
      routeAfterClose: vi.fn(routeAfterClose),
      markNoChat: vi.fn(),
      tabs: { closeTabBySessionId: vi.fn() },
      navigate: vi.fn(),
      selectSession: vi.fn(),
      removePane: vi.fn(),
      setMenuOpen: vi.fn(),
    }
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useSessionLifecycleActions(values), { wrapper })
    return { values, result }
  }

  it('hands a console\'s place to the tab that takes over when its tab closes, not to the newest session', async () => {
    mutation.mutateAsync.mockResolvedValue({})
    const { values, result } = setup('t2', () => 'a')
    await result.current.deleteSession('t2')
    expect(values.routeAfterClose).toHaveBeenCalledWith('t2')
    expect(values.removePane).toHaveBeenCalledWith('t2', 'a')
    expect(values.selectSession).toHaveBeenCalledWith('a', { replace: true, navigateMobile: false })
    expect(values.navigate).not.toHaveBeenCalled()
    expect(values.markNoChat).not.toHaveBeenCalled()
  })

  it('goes home when a console\'s tab was the last one, rather than opening another session', async () => {
    mutation.mutateAsync.mockResolvedValue({})
    const { values, result } = setup('t2', () => '')
    await result.current.deleteSession('t2')
    expect(values.removePane).toHaveBeenCalledWith('t2', null)
    expect(values.selectSession).not.toHaveBeenCalled()
    expect(values.navigate).toHaveBeenCalledWith('/', { replace: true })
    // The bare address is left empty on purpose, so no chat is picked to fill it.
    expect(values.markNoChat).toHaveBeenCalled()
  })

  it('trusts the caller\'s word that it is a console when no loaded row names it (pinned or searched, beyond the page)', async () => {
    mutation.mutateAsync.mockResolvedValue({})
    const { values, result } = setup('far', () => '')
    await result.current.deleteSession('far', { console: true })
    expect(values.routeAfterClose).toHaveBeenCalledWith('far')
    expect(values.selectSession).not.toHaveBeenCalled()
    expect(values.navigate).toHaveBeenCalledWith('/', { replace: true })
  })

  it('falls back as for a chat when nothing says a session with no loaded row is a console', async () => {
    mutation.mutateAsync.mockResolvedValue({})
    const { values, result } = setup('far', () => '')
    await result.current.deleteSession('far')
    expect(values.routeAfterClose).not.toHaveBeenCalled()
    expect(values.selectSession).toHaveBeenCalledWith('t1', { replace: true, navigateMobile: false })
  })

  it('keeps a chat\'s fallback its neighbour in the chat list', async () => {
    mutation.mutateAsync.mockResolvedValue({})
    const { values, result } = setup('b', () => 't2')
    await result.current.deleteSession('b')
    expect(values.routeAfterClose).not.toHaveBeenCalled()
    expect(values.selectSession).toHaveBeenCalledWith('c', { replace: true, navigateMobile: false })
  })
})

describe('where a removed chat leaves the reader', () => {
  function archiveFrom(sessionRows: Record<string, unknown>[], order: string[], readerOnlyIds?: string[]) {
    const values = {
      selectedIdRef: { current: 'open' },
      pendingNavRef: { current: undefined as string | null | undefined },
      sidebarOrderRef: { current: { sessionIds: order, employeeNames: [], employeeSessionMap: {}, readerOnlyIds } },
      sessionRows,
      tabs: { closeTabBySessionId: vi.fn() },
      navigate: vi.fn(),
      selectSession: vi.fn(),
      removePane: vi.fn(),
      setMenuOpen: vi.fn(),
    }
    const client = new QueryClient()
    const { result } = renderHook(() => useSessionLifecycleActions(values), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    })
    result.current.closeArchivedSession('open')
    return values
  }

  it('passes over the next row when only the reader may open it', () => {
    const rows = [{ id: 'open', source: 'web' }, { id: 'thread', source: 'slack' }, { id: 'app-run', source: 'app' }, { id: 'chat', source: 'web' }]
    const values = archiveFrom(rows, ['open', 'thread', 'app-run', 'chat'])
    expect(values.selectSession).toHaveBeenCalledWith('chat', { replace: true, navigateMobile: false })
  })

  it('goes to the composer when no other chat may be opened, by order or by recency', () => {
    const values = archiveFrom([{ id: 'open', source: 'web' }, { id: 'thread', source: 'slack' }], ['open', 'thread'])
    expect(values.selectSession).not.toHaveBeenCalled()
    expect(values.navigate).toHaveBeenCalledWith('/', { replace: true })
  })

  it('passes over a listed row the page has no session for, when the list says only the reader opens it', () => {
    const values = archiveFrom([{ id: 'open', source: 'web' }, { id: 'chat', source: 'web' }], ['open', 'old-pinned-thread', 'chat'], ['old-pinned-thread'])
    expect(values.selectSession).toHaveBeenCalledWith('chat', { replace: true, navigateMobile: false })
  })
})
