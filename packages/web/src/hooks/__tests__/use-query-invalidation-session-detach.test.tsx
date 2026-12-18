import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import { queryKeys } from '@/lib/query-keys'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'

let listener: ((event: string, payload: unknown) => void) | undefined
const subscribe = (next: GatewayEventListener) => {
  listener = (event, payload) => next({ event, payload } as GatewayEvent)
  return () => { listener = undefined }
}
vi.mock('@/hooks/use-gateway', () => ({ useGateway: () => ({ subscribe }) }))

const childrenKey = [...queryKeys.sessionDetach('parent'), 'children']

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const read = vi.fn().mockResolvedValue([{ id: 'child' }])
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  renderHook(() => {
    useQueryInvalidation()
    useQuery({ queryKey: childrenKey, queryFn: read })
  }, { wrapper })
  await waitFor(() => expect(client.getQueryData(childrenKey)).toBeTruthy())
  return { client, read }
}

describe("an open chat's children follow the session events", () => {
  afterEach(() => { listener = undefined })

  it.each(['session:updated', 'session:archived'])('reads them again on %s for one of them, as when an agent detaches it', async (event) => {
    const { read } = await setup()
    act(() => listener?.(event, { sessionId: 'child' }))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2), { timeout: 4_000 })
  })

  it('does not read them again for a session that is not one of them', async () => {
    const { client, read } = await setup()
    const invalidated = vi.spyOn(client, 'invalidateQueries')
    act(() => listener?.('session:updated', { sessionId: 'stranger' }))
    await waitFor(() => expect(invalidated).toHaveBeenCalledWith({ queryKey: queryKeys.sessions.all }), { timeout: 4_000 })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('drops a deleted one at once', async () => {
    const { client } = await setup()
    act(() => listener?.('session:deleted', { sessionId: 'child' }))
    expect(client.getQueryData(childrenKey)).toEqual([])
  })
})
