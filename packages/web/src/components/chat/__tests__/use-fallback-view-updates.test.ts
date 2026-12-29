import { beforeEach, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { GatewayEventListener } from '@hundredfold/gateway-events'
import { useLiveSession } from '@/hooks/use-live-session'
import { parseFallbackView } from '../fallback-mode-model'
import { useFallbackMode } from '../use-fallback-view'

/* The fallback menu over the live session record: a change is followed at once by the gateway's `session:updated`. */

const apiMocks = vi.hoisted(() => ({ getSession: vi.fn(), updateSession: vi.fn(), getSessionMessages: vi.fn() }))
vi.mock('@/lib/api', async (importActual) => ({ ...(await importActual<typeof import('@/lib/api')>()), api: apiMocks }))

const fallback = (mode: string) => ({ mode, modeSource: 'session', target: null, childSessions: 1 })
const record = (mode: string) => ({ id: 's1', status: 'idle', engine: 'claude', model: 'opus', messages: [], fallback: fallback(mode) })

let emit: GatewayEventListener = () => {}
const subscribe = (listener: GatewayEventListener) => { emit = listener; return () => {} }
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

beforeEach(() => { apiMocks.getSession.mockReset().mockResolvedValue(record('fallback')) })

it('keeps the message that a child could not take a change until the next change', async () => {
  const { result } = renderHook(() => {
    const { session } = useLiveSession('s1', { subscribe })
    return useFallbackMode('s1', parseFallbackView(session?.fallback))
  })
  await settle()

  apiMocks.updateSession.mockResolvedValue({ fallback: fallback('auto-resume'), cascade: { changed: [], failed: [{ sessionId: 'c1', error: 'row is locked' }] } })
  apiMocks.getSession.mockResolvedValue(record('auto-resume'))
  await act(async () => { await result.current.pick('auto-resume', true) })
  await act(async () => { emit({ event: 'session:updated', payload: { sessionId: 's1' } } as Parameters<GatewayEventListener>[0]) })
  await settle()
  expect(result.current.local?.mode).toBe('auto-resume')
  expect(result.current.error).toContain('row is locked')

  apiMocks.updateSession.mockResolvedValue({ fallback: fallback('fallback') })
  await act(async () => { await result.current.pick('fallback') })
  expect(result.current.error).toBeNull()
})
