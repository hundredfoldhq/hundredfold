import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'
import { HUMAN_NOTES_KEY, HUMAN_SEARCH_KEY, useHumanNoteSearch } from '@/routes/notes/people'

let listener: ((event: string, payload: unknown) => void) | undefined
const searchHumanNotes = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, searchHumanNotes } }
})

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

  it('leaves the answer a search is still showing while the next is looked for', async () => {
    searchHumanNotes.mockResolvedValueOnce({ notes: [{ id: 'h1' }, { id: 'h2' }] }).mockReturnValue(new Promise(() => {}))
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const hook = renderHook(({ words }: { words: string }) => {
      useQueryInvalidation()
      return useHumanNoteSearch(words)
    }, { initialProps: { words: 'marzipan' }, wrapper })
    await waitFor(() => expect(hook.result.current.data).toEqual([{ id: 'h1' }, { id: 'h2' }]))
    hook.rerender({ words: 'zebra' })
    expect(hook.result.current.data).toEqual([{ id: 'h1' }, { id: 'h2' }])

    act(() => listener?.('human-notes:changed', { id: 'h1', action: 'gone' }))

    expect(hook.result.current.data).toEqual([{ id: 'h2' }])
  })
})
