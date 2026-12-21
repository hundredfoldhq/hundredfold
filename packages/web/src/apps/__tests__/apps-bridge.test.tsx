import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayEvent } from '@hundredfold/gateway-events'
import { clearHostBridge, registerHostNotificationSink } from '../sdk/host-bridge'

const gateway = vi.hoisted(() => ({ connected: true, listeners: new Set<(frame: unknown) => void>() }))
vi.mock('@/hooks/use-gateway', () => ({
  useGateway: () => ({ connected: gateway.connected, subscribe: (fn: (frame: unknown) => void) => { gateway.listeners.add(fn); return () => gateway.listeners.delete(fn) } }),
}))
const refreshed = vi.hoisted(() => [] as string[])
vi.mock('../app-icon', () => ({ refreshAppIcon: (id: string) => refreshed.push(id), refreshAllAppIcons: () => refreshed.push('*') }))

import { AppsBridge, deliverAppNotice } from '../apps-bridge'
import { APPS_KEY } from '../use-apps'

const emit = (event: string, payload: unknown) => gateway.listeners.forEach((fn) => fn({ event, payload } as unknown as GatewayEvent))

function mount() {
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue()
  render(<QueryClientProvider client={client}><AppsBridge /></QueryClientProvider>)
  return invalidate
}

beforeEach(() => {
  gateway.connected = true
  gateway.listeners.clear()
  refreshed.length = 0
  clearHostBridge()
})

describe('AppsBridge', () => {
  it('reads the apps again when the gateway says one changed, then the icon of the one it names', async () => {
    const invalidate = mount()
    await vi.waitFor(() => expect(refreshed).toEqual(['*']))
    refreshed.length = 0
    invalidate.mockClear()
    emit('apps:changed', { id: 'meal-prep' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: APPS_KEY })
    // Not before the list is read: the app may have just been turned off.
    expect(refreshed).toEqual([])
    await vi.waitFor(() => expect(refreshed).toEqual(['meal-prep']))
    // A change that names no app may be any app's icon.
    emit('apps:changed', {})
    expect(invalidate).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(refreshed).toEqual(['meal-prep', '*']))
  })

  it('reads them and their icons again on connect, for what changed while the socket was down', async () => {
    const invalidate = mount()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: APPS_KEY })
    await vi.waitFor(() => expect(refreshed).toEqual(['*']))
  })

  it('does not read them for another event', () => {
    const invalidate = mount()
    invalidate.mockClear()
    emit('plugins:changed', {})
    emit('sessions:changed', {})
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('raises an app\'s notice on the same surface a plugin\'s used', () => {
    const sink = vi.fn()
    registerHostNotificationSink(sink)
    mount()
    emit('app:notice', { appId: 'meal-prep', message: 'Timer finished', level: 'warning' })
    expect(sink).toHaveBeenCalledWith({ title: 'Timer finished', level: 'warning' })
  })

  it('drops a notice with no message', () => {
    const sink = vi.fn()
    registerHostNotificationSink(sink)
    deliverAppNotice({ appId: 'a', message: '', level: 'info' })
    expect(sink).not.toHaveBeenCalled()
  })
})
