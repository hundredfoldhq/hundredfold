import { act, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayEventListener } from '@hundredfold/gateway-events'
import { usePhoneStrip } from '../use-mobile-session-tabs'
import { resetTabUnreadForTests } from '../layout/tab-unread'
import { stripLayout } from './phone-strip-support'
import { phoneStripIds } from '../phone-strip'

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

  it('keeps the phone\'s own order and draws no Todo group: a Todo\'s tab is no group head there', () => {
    const view = `view:${new URLSearchParams({ url: '/api/files/report.png', name: 'report.png' })}`
    const layout = { ...stripLayout(['a', 'todo:ABC-1', 'b', view], 'a'), tabState: { [view]: { openedFrom: 'ABC-1' } } }
    function Grouped() {
      return <div>{usePhoneStrip({ enabled: true, layout, frontId: 'a', sessions, subscribe, onSelect: noop, onClose: noop, dropChat: noop })}</div>
    }
    const { container } = render(<QueryClientProvider client={new QueryClient()}><Grouped /></QueryClientProvider>)

    const drawn = [...container.querySelectorAll('[data-mobile-session-tab]')].map((tab) => tab.getAttribute('data-mobile-session-tab'))
    expect(drawn).toEqual(phoneStripIds(layout))
    expect(drawn).toEqual(['a', 'todo:ABC-1', 'b', view])
    const todoTitle = container.querySelector('[data-mobile-session-tab="todo:ABC-1"] [data-pane-tab-title]')!
    expect(todoTitle.className).not.toContain('font-semibold')
    expect(container.querySelector('[data-tab-group]')).toBeNull()
  })
})
