import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import { queryKeys } from '@/lib/query-keys'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'

/* The context inspector lists the chat's pending send-later messages, so a change to them must refresh that read. */

let listener: ((event: string, payload: unknown) => void) | undefined
const subscribe = (next: (event: string, payload: unknown) => void) => {
  const typedNext = next as unknown as GatewayEventListener
  listener = (event, payload) => typedNext({ event, payload } as GatewayEvent)
  return () => { listener = undefined }
}
vi.mock('@/hooks/use-gateway', () => ({ useGateway: () => ({ subscribe }) }))

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const mine = vi.fn().mockResolvedValue({ scheduledSends: [] })
  const other = vi.fn().mockResolvedValue({ scheduledSends: [] })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  renderHook(() => {
    useQueryInvalidation()
    useQuery({ queryKey: queryKeys.sessions.inspector('S1'), queryFn: mine, staleTime: 60_000 })
    useQuery({ queryKey: queryKeys.sessions.inspector('S2'), queryFn: other, staleTime: 60_000 })
  }, { wrapper })
  return { mine, other }
}

describe('scheduled-messages:updated', () => {
  it("re-reads that chat's inspector and no other", async () => {
    const { mine, other } = setup()
    await waitFor(() => expect(mine).toHaveBeenCalledTimes(1))
    expect(other).toHaveBeenCalledTimes(1)
    act(() => { listener?.('scheduled-messages:updated', { sessionId: 'S1' }) })
    await waitFor(() => expect(mine).toHaveBeenCalledTimes(2))
    expect(other).toHaveBeenCalledTimes(1)
  })

  it('ignores an event that names no chat, whatever it carries', async () => {
    const { mine, other } = setup()
    await waitFor(() => expect(mine).toHaveBeenCalledTimes(1))
    act(() => {
      listener?.('scheduled-messages:updated', undefined)
      listener?.('scheduled-messages:updated', {})
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mine).toHaveBeenCalledTimes(1)
    expect(other).toHaveBeenCalledTimes(1)
  })
})
