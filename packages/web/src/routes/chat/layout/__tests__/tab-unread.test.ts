import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { GATEWAY_EVENTS, type GatewayEvent } from '@hundredfold/gateway-events'
import { countUnread, loadUnread, markSeen, resetTabUnreadForTests, TAB_UNREAD_STORAGE_KEY, useTabUnreadCount, useTrackTabUnread } from '../tab-unread'

const open = new Set(['a', 'b'])
const shown = new Set(['a'])

describe('countUnread: a reply that finished out of sight is one unread', () => {
  it('counts a finished turn on an open chat that is not in front', () => {
    const once = countUnread({}, GATEWAY_EVENTS.sessionCompleted, 'b', open, shown)
    expect(countUnread(once, GATEWAY_EVENTS.sessionCompleted, 'b', open, shown)).toEqual({ b: 2 })
  })

  it('counts a notification posted into the chat as well', () => {
    expect(countUnread({}, GATEWAY_EVENTS.sessionNotification, 'b', open, shown)).toEqual({ b: 1 })
  })

  it('does not count a chat in front, a chat with no tab, or any other event', () => {
    const counts = { b: 1 }
    expect(countUnread(counts, GATEWAY_EVENTS.sessionCompleted, 'a', open, shown)).toBe(counts)
    expect(countUnread(counts, GATEWAY_EVENTS.sessionCompleted, 'z', open, shown)).toBe(counts)
    expect(countUnread(counts, GATEWAY_EVENTS.sessionDelta, 'b', open, shown)).toBe(counts)
    expect(countUnread(counts, GATEWAY_EVENTS.sessionCompleted, undefined, open, shown)).toBe(counts)
  })

  it('clears the count of every chat brought to the front', () => {
    expect(markSeen({ a: 2, b: 1 }, shown)).toEqual({ b: 1 })
    const nothingShown = { b: 1 }
    expect(markSeen(nothingShown, shown)).toBe(nothingShown)
  })
})

describe('loadUnread: the stored counts survive a reload, and junk does not take the strip down', () => {
  afterEach(() => localStorage.clear())

  it('reads positive whole counts and drops the rest', () => {
    localStorage.setItem(TAB_UNREAD_STORAGE_KEY, JSON.stringify({ a: 2, b: 0, c: -1, d: 'x', e: 1.5 }))
    expect(loadUnread()).toEqual({ a: 2 })
  })

  it('reads a broken value as nothing', () => {
    localStorage.setItem(TAB_UNREAD_STORAGE_KEY, '{not json')
    expect(loadUnread()).toEqual({})
    localStorage.setItem(TAB_UNREAD_STORAGE_KEY, '[1,2]')
    expect(loadUnread()).toEqual({})
  })
})

describe('useTrackTabUnread and useTabUnreadCount', () => {
  type Listener = (frame: GatewayEvent) => void
  let listeners: Listener[]
  const subscribe = (fn: Listener) => { listeners.push(fn); return () => { listeners = listeners.filter((l) => l !== fn) } }
  const emit = (event: string, sessionId: string) => act(() => listeners.forEach((fn) => fn({ event, payload: { sessionId } } as GatewayEvent)))

  beforeEach(() => { listeners = []; resetTabUnreadForTests() })
  afterEach(() => localStorage.clear())

  it('counts replies to a tab behind and clears them when it comes to the front, with no request', () => {
    const tracked = renderHook(({ shownIds }) => useTrackTabUnread(subscribe, ['a', 'b'], shownIds), { initialProps: { shownIds: ['a'] } })
    const count = renderHook(() => useTabUnreadCount('b'))
    emit(GATEWAY_EVENTS.sessionCompleted, 'b')
    emit(GATEWAY_EVENTS.sessionCompleted, 'b')
    expect(count.result.current).toBe(2)
    expect(JSON.parse(localStorage.getItem(TAB_UNREAD_STORAGE_KEY) ?? '{}')).toEqual({ b: 2 })
    tracked.rerender({ shownIds: ['b'] })
    expect(count.result.current).toBe(0)
    tracked.unmount()
    expect(listeners).toHaveLength(0)
  })
})
