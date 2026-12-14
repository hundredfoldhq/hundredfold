import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useIsConsole } from '../use-is-console'

const pinned = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }))

vi.mock('@/hooks/use-sessions', () => ({
  usePinnedSessions: () => ({ data: pinned.rows }),
}))

const CONSOLE = { engine: 'terminal', source: 'terminal' }

function lookup(rows: Record<string, unknown>[] | undefined, paneRecords: Record<string, { engine?: string }> = {}) {
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useIsConsole(rows, paneRecords), { wrapper }).result
}

describe('useIsConsole', () => {
  beforeEach(() => { pinned.rows = [] })

  it('knows a console by its loaded row', async () => {
    const result = lookup([{ id: 't1', ...CONSOLE }, { id: 'a', engine: 'claude' }])
    await waitFor(() => expect(result.current('t1')).toBe(true))
    expect(result.current('a')).toBe(false)
  })

  it('knows a pinned console that no loaded page holds', () => {
    pinned.rows = [{ id: 'far', ...CONSOLE }]
    expect(lookup([{ id: 'a' }]).current('far')).toBe(true)
  })

  it("knows a console that no list holds by the pane's own record of it", () => {
    expect(lookup([{ id: 'a' }], { far: { engine: 'terminal' } }).current('far')).toBe(true)
  })

  it('says no for a session nothing knows of, and for a chat', () => {
    const result = lookup(undefined, { a: { engine: 'claude' } })
    expect(result.current('far')).toBe(false)
    expect(result.current('a')).toBe(false)
  })
})
