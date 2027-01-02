import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from './use-query-invalidation'
import { KEPT_OUT_KEY } from '@/routes/notes/take-on/api'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'

let listener: ((event: string, payload: unknown) => void) | undefined
let connectionSeq = 0

const subscribe = (next: (event: string, payload: unknown) => void) => {
  const typedNext = next as unknown as GatewayEventListener
  listener = (event, payload) => typedNext({ event, payload } as GatewayEvent)
  return () => { listener = undefined }
}

vi.mock('@/hooks/use-gateway', () => ({
  useGateway: () => ({ subscribe, connectionSeq }),
}))

async function mounted() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const read = vi.fn().mockResolvedValue([])
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const view = renderHook(() => {
    useQueryInvalidation()
    useQuery({ queryKey: KEPT_OUT_KEY, queryFn: read })
  }, { wrapper })
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  return { read, view }
}

// Which jobs and hooks are kept from the operator's notes changes with their words and with which account is the
// operator's, and what is on screen about them follows.
describe('jobs and hooks kept from notes live refresh', () => {
  it.each([
    ['cron:reloaded', {}],
    ['config:reloaded', {}],
    ['company:changed', { entity: 'calendar', owner: 'user:a', kind: 'account' }],
  ])('reads them again on %s', async (event, payload) => {
    const { read } = await mounted()
    act(() => listener?.(event, payload))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2), { timeout: 4_000 })
  })

  it('reads a Todo’s line again when the operator’s account changes', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const read = vi.fn().mockResolvedValue({ state: 'clear' })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    renderHook(() => {
      useQueryInvalidation()
      useQuery({ queryKey: ['work-item', 'OPS-1', 'instruction-authors'], queryFn: read })
    }, { wrapper })
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    act(() => listener?.('company:changed', { entity: 'calendar', owner: 'user:a', kind: 'account' }))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2), { timeout: 4_000 })
  })

  it('reads them again once the connection is back', async () => {
    const { read, view } = await mounted()
    connectionSeq += 1
    view.rerender()
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2), { timeout: 4_000 })
  })
})
