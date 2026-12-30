import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import { queryKeys } from '@/lib/query-keys'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'

let listener: ((event: string, payload: unknown) => void) | undefined

const subscribe = (next: (event: string, payload: unknown) => void) => {
  const typedNext = next as unknown as GatewayEventListener
  listener = (event, payload) => typedNext({ event, payload } as GatewayEvent)
  return () => { listener = undefined }
}

vi.mock('@/hooks/use-gateway', () => ({
  useGateway: () => ({ subscribe }),
}))

describe('work grants live refresh', () => {
  it('reads the machines and their history again on work-grants:changed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const overview = vi.fn().mockResolvedValue({})
    const history = vi.fn().mockResolvedValue({})
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    renderHook(() => {
      useQueryInvalidation()
      useQuery({ queryKey: queryKeys.workGrants.overview, queryFn: overview })
      useQuery({ queryKey: queryKeys.workGrants.history('1h'), queryFn: history })
    }, { wrapper })
    await waitFor(() => expect(history).toHaveBeenCalledTimes(1))

    act(() => listener?.('work-grants:changed', { host: 'local' }))

    await waitFor(() => expect(history).toHaveBeenCalledTimes(2))
    expect(overview).toHaveBeenCalledTimes(2)
  })
})
