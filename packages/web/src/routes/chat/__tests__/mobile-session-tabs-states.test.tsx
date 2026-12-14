import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayEventListener } from '@hundredfold/gateway-events'
import { usePhoneStrip } from '../use-mobile-session-tabs'
import { resetTabUnreadForTests } from '../layout/tab-unread'
import { stripLayout } from './phone-strip-support'

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, getSession: () => new Promise(() => {}), getSessionMessages: () => new Promise(() => {}) } }
})

const noop = () => {}
let listeners: GatewayEventListener[] = []
const subscribe = (listener: GatewayEventListener) => {
  listeners.push(listener)
  return () => { listeners = listeners.filter((other) => other !== listener) }
}
const emit = (event: string, sessionId: string) => act(() => { for (const listener of listeners) listener({ event, payload: { sessionId } } as Parameters<GatewayEventListener>[0]) })

const sessions = [
  { id: 'a', title: 'Front', employee: 'builder', status: 'idle' },
  { id: 'b', title: 'Busy', employee: 'builder', status: 'running' },
  { id: 'c', title: 'Broke', employee: 'builder', status: 'error', lastActivity: new Date().toISOString() },
  { id: 'd', title: 'Quiet', employee: 'builder', status: 'idle' },
]

function Strip({ frontId }: { frontId: string }) {
  const strip = usePhoneStrip({
    enabled: true,
    layout: stripLayout(['a', 'b', 'c', 'd'], frontId),
    frontId,
    sessions,
    subscribe,
    onSelect: noop,
    onClose: noop,
    dropChat: noop,
  })
  return <div>{strip}</div>
}

describe('the phone tab strip\'s chat states', () => {
  beforeEach(() => { listeners = []; resetTabUnreadForTests() })

  it('shows a chat running, failed and unread from the session list and the gateway, with no updated dot', () => {
    const { container, rerender } = render(<Strip frontId="a" />)
    const tab = (id: string) => container.querySelector(`[data-mobile-session-tab="${id}"]`)!

    expect(tab('b').querySelector('[data-tab-run-ring]')).not.toBeNull()
    expect(tab('c').querySelector('[data-tab-state="failed"]')).not.toBeNull()
    expect(tab('d').querySelector('[data-tab-state="unread"]')).toBeNull()

    emit('session:completed', 'd')
    emit('session:completed', 'd')
    emit('session:completed', 'a')
    expect(tab('d').querySelector('[data-tab-state="unread"]')!.textContent).toBe('2')
    expect(tab('d').getAttribute('aria-label')).toBe('Quiet, 2 unread')
    // The chat in front is the one being read: nothing lands on it unread.
    expect(tab('a').querySelector('[data-tab-state="unread"]')).toBeNull()
    expect(container.querySelector('[data-mobile-session-tab-moved]')).toBeNull()

    rerender(<Strip frontId="d" />)
    expect(tab('d').querySelector('[data-tab-state="unread"]')).toBeNull()
  })
})
