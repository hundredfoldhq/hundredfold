import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import { SessionTagChip } from '@/components/session-tag-chip'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'

/* A `~` chip on a Todo page asks the gateway which session its prefix names. It must not ask again whenever any
 * session anywhere changes, only when the session it names (or one that could share its prefix) does. */

const TAGGED = '1f6a1e8b-0000-4000-8000-000000000001'
const UNRELATED = '9c8d7e6f-0000-4000-8000-000000000003'

let listener: ((event: string, payload: unknown) => void) | undefined
const subscribe = (next: (event: string, payload: unknown) => void) => {
  const typedNext = next as unknown as GatewayEventListener
  listener = (event, payload) => typedNext({ event, payload } as GatewayEvent)
  return () => { listener = undefined }
}
vi.mock('@/hooks/use-gateway', () => ({ useGateway: () => ({ subscribe }) }))

const sessionsByIdPrefix = vi.fn()
const searchSessions = vi.fn()
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      sessionsByIdPrefix: (prefix: string, limit?: number) => sessionsByIdPrefix(prefix, limit),
      searchSessions: (q: string) => searchSessions(q),
      getOrg: () => Promise.resolve({ employees: [] }),
    },
  }
})

function Page() {
  useQueryInvalidation()
  return <SessionTagChip prefix="1f6a1e8b" />
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><Page /></MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Past the invalidation hook's debounced flush (1s quiet, 2s at most). */
const pastTheFlush = () => new Promise((resolve) => setTimeout(resolve, 2_300))

beforeEach(() => {
  vi.clearAllMocks()
  sessionsByIdPrefix.mockResolvedValue([{ id: TAGGED, employee: 'dev-a', status: 'idle', title: 'Fix the build' }])
})
afterEach(() => { listener = undefined })

describe("a ~ chip's lookup", () => {
  it('asks by id prefix, never through the message search', async () => {
    mount()
    expect(await screen.findByTestId('session-tag')).toBeTruthy()
    expect(sessionsByIdPrefix).toHaveBeenCalledWith('1f6a1e8b', undefined)
    expect(searchSessions).not.toHaveBeenCalled()
  })

  it("does not ask again when an unrelated session's events arrive", async () => {
    mount()
    await screen.findByTestId('session-tag')
    act(() => {
      for (const event of ['session:started', 'session:updated', 'session:completed', 'session:stopped', 'session:terminal-wait', 'session:deleted']) {
        listener?.(event, { sessionId: UNRELATED })
      }
      listener?.('session:background', { sessionId: UNRELATED, backgroundActivity: null, status: 'running' })
    })
    await pastTheFlush()
    expect(sessionsByIdPrefix).toHaveBeenCalledTimes(1)
  }, 10_000)

  it('asks again when the session it names changes', async () => {
    mount()
    await screen.findByTestId('session-tag')
    sessionsByIdPrefix.mockResolvedValue([{ id: TAGGED, employee: 'dev-a', status: 'stopped', title: 'Fix the build' }])
    act(() => listener?.('session:updated', { sessionId: TAGGED }))
    await waitFor(() => expect(screen.getByTestId('session-tag-status').textContent).toBe('stopped'))
    expect(sessionsByIdPrefix).toHaveBeenCalledTimes(2)
  })

  it("takes a status from the session's own background event without a request", async () => {
    mount()
    expect((await screen.findByTestId('session-tag-status')).textContent).toBe('idle')
    act(() => listener?.('session:background', { sessionId: TAGGED, backgroundActivity: null, status: 'running' }))
    await waitFor(() => expect(screen.queryByTestId('session-tag-status')).toBeNull())
    expect(screen.getByLabelText('Working')).toBeTruthy()
    await pastTheFlush()
    expect(sessionsByIdPrefix).toHaveBeenCalledTimes(1)
  }, 10_000)
})
