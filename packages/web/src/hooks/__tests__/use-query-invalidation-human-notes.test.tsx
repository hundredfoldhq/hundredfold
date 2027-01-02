import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'
import { HUMAN_NOTES_KEY, HUMAN_SEARCH_KEY, useHumanNoteSearch, useHumanNotes } from '@/routes/notes/people'

let listener: ((event: string, payload: unknown) => void) | undefined
const searchHumanNotes = vi.hoisted(() => vi.fn())
const listHumanNotes = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, searchHumanNotes, listHumanNotes } }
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

/** The list on a slow line: each read is held until the test lets it come back. */
function slowList() {
  const reads: Array<(ids: string[]) => void> = []
  listHumanNotes.mockReset().mockImplementation(() => new Promise((resolve) => {
    reads.push((ids) => resolve({ notes: ids.map((id) => ({ id })) }))
  }))
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const hook = renderHook(() => {
    useQueryInvalidation()
    return useHumanNotes()
  }, { wrapper })
  const changed = (action: string) => act(() => listener?.('human-notes:changed', { id: 'h9', action }))
  return { client, reads, hook, changed, wrapper }
}

describe('changes that come faster than the list is answered', () => {
  it('let the read that is out finish, then ask once more, however many there were', async () => {
    const { reads, hook, changed } = slowList()
    for (const round of [1, 2]) {
      await waitFor(() => expect(reads).toHaveLength(round * 2 - 1))
      for (let typed = 0; typed < 5; typed += 1) changed('updated')
      expect(reads).toHaveLength(round * 2 - 1)
      await act(async () => reads.at(-1)!([`h${round}`]))
      await waitFor(() => expect(hook.result.current.data).toEqual([{ id: `h${round}` }]))
      await waitFor(() => expect(reads).toHaveLength(round * 2))
      await act(async () => reads.at(-1)!([`h${round}`, 'more']))
      await waitFor(() => expect(hook.result.current.data).toEqual([{ id: `h${round}` }, { id: 'more' }]))
      if (round === 1) changed('updated')
    }
  })

  it('still ask once more where the screen has gone before the read comes back', async () => {
    const { client, reads, hook, changed, wrapper } = slowList()
    await waitFor(() => expect(reads).toHaveLength(1))
    // The app stays listening when the screen that showed the list has gone.
    hook.unmount()
    renderHook(() => useQueryInvalidation(), { wrapper })
    changed('updated')
    await act(async () => reads[0]!(['h1']))
    await waitFor(() => expect(client.getQueryState(HUMAN_NOTES_KEY)?.isInvalidated).toBe(true))
  })

  it('do not wait for a read from before a note went', async () => {
    const { reads, hook, changed } = slowList()
    await waitFor(() => expect(reads).toHaveLength(1))
    changed('gone')
    await waitFor(() => expect(reads).toHaveLength(2))
    await act(async () => { reads[1]!([]); reads[0]!(['h9']) })
    await waitFor(() => expect(hook.result.current.data).toEqual([]))
  })
})

describe('the list of people’s notes', () => {
  it('is asked again each time a screen comes to show it', async () => {
    listHumanNotes.mockReset().mockResolvedValue({ notes: [{ id: 'h1' }] })
    const client = new QueryClient({ defaultOptions: { queries: { refetchOnMount: false, staleTime: 60_000 } } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const first = renderHook(() => useHumanNotes(), { wrapper })
    await waitFor(() => expect(first.result.current.data).toEqual([{ id: 'h1' }]))
    first.unmount()
    listHumanNotes.mockResolvedValue({ notes: [{ id: 'h1' }, { id: 'shared-meanwhile' }] })
    const back = renderHook(() => useHumanNotes(), { wrapper })
    await waitFor(() => expect(back.result.current.data).toEqual([{ id: 'h1' }, { id: 'shared-meanwhile' }]))
  })
})
