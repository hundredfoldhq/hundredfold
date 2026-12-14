import { describe, expect, it } from 'vitest'
import { tabAccessibleName, tabStatusOf, type TabStatus } from '../tab-status'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const recent = '2026-12-14T11:00:00Z'
const old = '2026-12-10T11:00:00Z'

describe('tabStatusOf: a chat tab\'s state, from the session record the sidebar reads', () => {
  it('reads a running session as running, and a session still busy in the background too', () => {
    expect(tabStatusOf({ id: 's', status: 'running' }, 0, NOW).activity).toBe('running')
    expect(tabStatusOf({ id: 's', status: 'idle', delegatedActivity: { activeSessions: 1 } as never }, 0, NOW).activity).toBe('running')
  })

  it('reads a recent error as failed, and an error from days ago as nothing', () => {
    expect(tabStatusOf({ id: 's', status: 'error', lastActivity: recent }, 0, NOW).activity).toBe('failed')
    expect(tabStatusOf({ id: 's', status: 'error', lastActivity: old }, 0, NOW).activity).toBeNull()
  })

  it('reads a session parked on a usage limit as waiting, not running or failed', () => {
    expect(tabStatusOf({ id: 's', status: 'waiting' }, 0, NOW).activity).toBe('waiting')
  })

  it('carries the queue depth and the unread count apart from the activity', () => {
    expect(tabStatusOf({ id: 's', status: 'running', queueDepth: 2 }, 3, NOW)).toEqual<TabStatus>({ activity: 'running', queued: 2, unread: 3 })
    expect(tabStatusOf({ id: 's', status: 'idle', queueDepth: 0 }, 0, NOW)).toEqual<TabStatus>({ activity: null, queued: 0, unread: 0 })
  })

  it('reads a session it does not know yet as nothing but its unread count', () => {
    expect(tabStatusOf(undefined, 1, NOW)).toEqual<TabStatus>({ activity: null, queued: 0, unread: 1 })
  })
})

describe('tabAccessibleName: every state is said in words, not colour alone', () => {
  const idle: TabStatus = { activity: null, queued: 0, unread: 0 }

  it('names a quiet tab by its title alone', () => {
    expect(tabAccessibleName('Nightly export', idle)).toBe('Nightly export')
  })

  it('says running, failed, queued and unread, each differently', () => {
    const names = [
      tabAccessibleName('A', { ...idle, activity: 'running' }),
      tabAccessibleName('A', { ...idle, activity: 'failed' }),
      tabAccessibleName('A', { ...idle, queued: 2 }),
      tabAccessibleName('A', { ...idle, unread: 3 }),
    ]
    expect(names).toEqual(['A, running', 'A, failed', 'A, 2 queued', 'A, 3 unread'])
    expect(new Set(names).size).toBe(4)
  })

  it('says waiting for a session parked on a limit', () => {
    expect(tabAccessibleName('A', { ...idle, activity: 'waiting' })).toBe('A, waiting')
  })

  it('says a running tab with messages queued behind it as both, then unread', () => {
    expect(tabAccessibleName('A', { activity: 'running', queued: 1, unread: 1 })).toBe('A, running, 1 queued, 1 unread')
  })

  it('adds pinned, preview and the Todo group the tab is in', () => {
    expect(tabAccessibleName('A', idle, { pinned: true })).toBe('A, pinned')
    expect(tabAccessibleName('A', idle, { preview: true })).toBe('A, preview')
    expect(tabAccessibleName('A', { ...idle, activity: 'failed' }, { group: 'PLT-214' })).toBe('A, failed, in PLT-214')
  })
})
