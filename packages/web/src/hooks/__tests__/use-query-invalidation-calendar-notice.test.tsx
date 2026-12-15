import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useQueryInvalidation } from '../use-query-invalidation'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'
import { createPlatform, type PlatformAdapter, type PlatformIntent } from '@/platform/contracts'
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
const adapter: PlatformAdapter = {
  name: 'recorder',
  capability: async () => ({ supported: true, permission: 'granted', configured: true, available: true }),
  perform: async (intent) => { performed.push(intent); return { status: 'performed' } },
  observe: () => null,
}
const runtime = { container: 'browser', os: 'linux', engine: 'blink', secureContext: true, appVersion: 'test', userAgent: 'test' } as const

const notice = { kind: 'block_start', title: 'Starting at 10:00: Write the report', body: 'until 11:00', key: 'T-1|2027-01-04T10:00:00.000Z', at: '2027-01-04T10:00:00.000Z' }

describe('a calendar notice', () => {
  let restore: () => void
  beforeEach(() => {
    vi.useFakeTimers()
    performed.length = 0
    restore = installPlatform(createPlatform({ runtime, adapters: [adapter] }))
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    renderHook(() => useQueryInvalidation(), { wrapper })
  })
  afterEach(() => {
    restore()
    vi.useRealTimers()
  })

  it('is presented through the platform, once however many times it arrives', () => {
    act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'notice', notice }))
    act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'notice', notice }))
    expect(performed).toEqual([{ kind: 'notifications.present', title: notice.title, body: notice.body }])
  })

  it('shows nothing for a frame that is not a whole notice', () => {
    act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'notice', notice: { title: 'half' } }))
    act(() => listener?.('company:changed', { entity: 'calendar', owner: '@operator', kind: 'block' }))
    expect(performed).toEqual([])
  })
})
