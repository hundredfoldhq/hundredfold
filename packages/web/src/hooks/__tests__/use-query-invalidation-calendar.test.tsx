import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'

let listener: ((event: string, payload: unknown) => void) | undefined

vi.mock('@/hooks/use-gateway', () => ({
  useGateway: () => ({
    subscribe: (next: (event: string, payload: unknown) => void) => {
      const typedNext = next as unknown as GatewayEventListener
      listener = (event, payload) => typedNext({ event, payload } as GatewayEvent)
      return () => { listener = undefined }
    },
  }),
}))

const KEYS = [['@operator'], ['user:ada'], [null]].map(([owner]) => ['work-items', 'calendar', owner, 'from', 'to'])

const TODO_KEYS = [['work-item', 'TSK-1', 'schedule', 3], ['work-item', 'TSK-1'], ['work-item', 'TSK-2', 'comments']]

function setup() {
  const client = new QueryClient()
  for (const key of [...KEYS, ...TODO_KEYS]) client.setQueryData(key, {})
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  renderHook(() => useQueryInvalidation(), { wrapper })
  const invalidated = () => KEYS.map((key) => client.getQueryState(key)?.isInvalidated)
  invalidated.todos = () => TODO_KEYS.map((key) => client.getQueryState(key)?.isInvalidated)
  return invalidated
}

describe('a calendar frame', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('reads that owner\'s calendar again, and the reads that named no owner, and nobody else\'s', async () => {
    const invalidated = setup()
    act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'block' }))
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(invalidated()).toEqual([true, false, true])
  })

  it('reads again what an open Todo says of when it is planned, whoever\'s calendar it was, and no other read of the Todo', async () => {
    const invalidated = setup()
    act(() => listener?.('company:changed', { entity: 'calendar', owner: 'user:ada', kind: 'block' }))
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(invalidated.todos()).toEqual([true, false, false])
  })
})
