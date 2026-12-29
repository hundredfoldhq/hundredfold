import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'
import { createPlatform, type OperationResult, type PlatformAdapter, type PlatformIntent } from '@/platform/contracts'
import { clearNoticeSink, registerNoticeSink } from '@/lib/notices'
import { installPlatform } from '@/platform'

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

const performed: PlatformIntent[] = []
const toasts: Array<{ title: string; description?: string }> = []
let outcome: () => Promise<OperationResult>
const adapter: PlatformAdapter = {
  name: 'recorder',
  capability: async () => ({ supported: true, permission: 'granted', configured: true, available: true }),
  perform: (intent) => { performed.push(intent); return outcome() },
  observe: () => null,
}
const runtime = { container: 'browser', os: 'linux', engine: 'blink', secureContext: true, appVersion: 'test', userAgent: 'test' } as const

let sent = 0
/** Each test's own notice: one already shown in this page is not shown again. */
const fresh = () => ({ kind: 'block_start', title: 'Starting at 10:00: Write the report', body: 'until 11:00', key: `n${++sent}`, at: '2027-01-04T10:00:00.000Z' })

describe('a calendar notice', () => {
  let restore: () => void
  beforeEach(() => {
    vi.useFakeTimers()
    performed.length = 0
    toasts.length = 0
    outcome = async () => ({ status: 'performed' })
    registerNoticeSink((toast) => void toasts.push(toast))
    restore = installPlatform(createPlatform({ runtime, adapters: [adapter] }))
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    renderHook(() => useQueryInvalidation(), { wrapper })
  })
  afterEach(() => {
    restore()
    clearNoticeSink()
    vi.useRealTimers()
  })

  it('is presented through the platform, once however many times it arrives, and not a second time in the app', async () => {
    const notice = fresh()
    act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'notice', notice }))
    act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'notice', notice }))
    expect(performed).toEqual([{ kind: 'notifications.present', title: notice.title, body: notice.body }])
    await vi.advanceTimersByTimeAsync(0)
    expect(toasts).toEqual([])
  })

  it.each<[string, () => Promise<OperationResult>]>([
    ['has no permission yet', async () => ({ status: 'permission-required', permission: 'prompt' })],
    ['was refused', async () => ({ status: 'denied', permission: 'denied' })],
    ['cannot present one, as the mobile shell', async () => ({ status: 'unsupported' })],
    ['fails', async () => { throw new Error('no service worker') }],
  ])('is shown in the app, once, where the platform %s', async (_why, answer) => {
    outcome = answer
    const notice = fresh()
    for (let times = 0; times < 2; times += 1) act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'notice', notice }))
    await vi.advanceTimersByTimeAsync(0)
    expect(toasts).toEqual([expect.objectContaining({ title: notice.title, description: notice.body })])
  })

  it('shows nothing for a frame that is not a whole notice', () => {
    act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'notice', notice: { title: 'half' } }))
    act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'block' }))
    expect(performed).toEqual([])
    expect(toasts).toEqual([])
  })
})
