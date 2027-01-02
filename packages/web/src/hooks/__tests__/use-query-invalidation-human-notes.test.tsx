import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'
import { HUMAN_NOTES_KEY, HUMAN_SEARCH_KEY } from '@/routes/notes/people'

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

describe("a person's note that is gone", () => {
  it('leaves the list and every search that is cached, before either is read again', () => {
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    renderHook(() => useQueryInvalidation(), { wrapper })
    client.setQueryData(HUMAN_NOTES_KEY, [{ id: 'h1' }, { id: 'h2' }])
    client.setQueryData([...HUMAN_SEARCH_KEY, 'marzipan'], [{ id: 'h1' }, { id: 'h2' }])

    act(() => listener?.('human-notes:changed', { id: 'h1', action: 'gone' }))

    expect(client.getQueryData(HUMAN_NOTES_KEY)).toEqual([{ id: 'h2' }])
    expect(client.getQueryData([...HUMAN_SEARCH_KEY, 'marzipan'])).toEqual([{ id: 'h2' }])
  })
})
