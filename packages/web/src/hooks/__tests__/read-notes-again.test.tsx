import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, QueryObserver, type QueryKey } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'
import { NOTES_QUIET_MS, NOTES_WAIT_MS } from '../read-notes-again'
import { useQueryInvalidation } from '../use-query-invalidation'
import { HUMAN_NOTES_KEY, HUMAN_SEARCH_KEY } from '@/routes/notes/people'
import { GLOBAL_SEARCH_KEY } from '@/components/global-search/use-global-search'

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

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const changed = (id: string, action: string) => act(() => listener?.('human-notes:changed', { id, action }))

/** The app listening, with one answer on screen whose reads are counted and held until the test lets them come back. */
async function shown<T>(queryKey: QueryKey, first: T) {
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  renderHook(() => useQueryInvalidation(), { wrapper })
  const held: Array<(answer: T) => void> = []
  const reading = vi.fn(() => new Promise<T>((resolve) => { held.push(resolve) }))
  const stop = new QueryObserver(client, { queryKey, queryFn: reading }).subscribe(() => {})
  await act(async () => held[0]!(first))
  await pass(0)
  reading.mockClear()
  held.length = 0
  const answer = async (which: number, value: T) => { await act(async () => held[which]!(value)); await pass(0) }
  return { client, reading, held, answer, stop }
}

describe('reading the notes again', () => {
  it('reads at once for one change, and no more', async () => {
    const { reading, answer, stop } = await shown(HUMAN_NOTES_KEY, [{ id: 'h1' }])
    changed('h1', 'updated')
    expect(reading).toHaveBeenCalledTimes(1)
    await answer(0, [{ id: 'h1' }])
    await pass(NOTES_WAIT_MS * 3)
    expect(reading).toHaveBeenCalledTimes(1)
    stop()
  })

  it.each(['updated', 'gone'])('joins changes that come together: %s', async (action) => {
    const { reading, held, answer, stop } = await shown(HUMAN_NOTES_KEY, [{ id: 'kept' }])
    for (let change = 0; change < 300; change++) changed(`h${change}`, action)
    expect(reading).toHaveBeenCalledTimes(1)
    await pass(NOTES_QUIET_MS)
    await answer(0, [{ id: 'kept' }])
    await pass(NOTES_WAIT_MS * 3)
    await answer(held.length - 1, [{ id: 'kept' }])
    expect(reading).toHaveBeenCalledTimes(2)
    stop()
  })

  it('reads now and then through a run that goes on, and once after it', async () => {
    const { reading, held, answer, stop } = await shown(HUMAN_NOTES_KEY, [{ id: 'h1' }])
    const step = NOTES_QUIET_MS / 2
    for (let at = 0; at < NOTES_WAIT_MS * 3; at += step) {
      changed('h1', 'updated')
      await pass(step)
      if (held.length > 0) await answer(held.length - 1, [{ id: 'h1' }])
    }
    const during = reading.mock.calls.length
    expect(during).toBeGreaterThanOrEqual(3)
    expect(during).toBeLessThanOrEqual(4)
    await pass(NOTES_WAIT_MS * 3)
    expect(reading.mock.calls.length - during).toBeLessThanOrEqual(1)
    stop()
  })
})

const NOTES = [{ id: 'h1' }, { id: 'h2' }, { id: 'h3' }]
const results = (...ids: string[]) => ({ results: ids.map((id) => ({ kind: 'note', id })) })

describe('a read that is out when a note goes', () => {
  it.each<[string, QueryKey, (...ids: string[]) => unknown]>([
    ['the list', HUMAN_NOTES_KEY, (...ids) => NOTES.filter((note) => ids.includes(note.id))],
    ['a search of the notes', [...HUMAN_SEARCH_KEY, 'marzipan'], (...ids) => NOTES.filter((note) => ids.includes(note.id))],
    ['the search over everything', [...GLOBAL_SEARCH_KEY, 'marzipan'], results],
  ])('does not put it back: %s', async (_, queryKey, holding) => {
    const { client, held, answer, stop } = await shown<unknown>(queryKey, holding('h1', 'h2', 'h3'))
    changed('h1', 'gone')
    changed('h2', 'gone')
    // Asked before the second note went, and answered after: it still names that note.
    await answer(0, holding('h2', 'h3'))
    expect(client.getQueryData(queryKey)).toEqual(holding('h3'))
    await pass(NOTES_QUIET_MS)
    await answer(held.length - 1, holding('h3'))
    expect(client.getQueryData(queryKey)).toEqual(holding('h3'))
    stop()
  })
})
