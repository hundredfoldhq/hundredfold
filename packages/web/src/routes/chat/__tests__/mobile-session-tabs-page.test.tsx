import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { ApiError } from '@/lib/api'
import { LEGACY_MOBILE_TABS_STORAGE_KEY } from '../phone-strip'
import { resetTabUnreadForTests } from '../layout/tab-unread'
import { apiMocks, chatTabsMock, emit, gateway, pane, renderRoute, sessionIds } from './multi-pane-page-harness'
import { seedLayout, storedGroups } from './todos-tab-page-support'

/**
 * The phone's strip is the shared layout's tabs (plan D12): what a desktop would show in its panes, in reading
 * order. Opening a chat from the list is the desktop's ordinary open, so it takes the focused pane's preview tab;
 * a closed tab leaves the layout; chats the gateway reports gone leave it too.
 */
describe('the phone strip on the routed page', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 })
    localStorage.clear()
    resetTabUnreadForTests()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = []
  })

  const tabIds = () => Array.from(document.querySelectorAll('[data-mobile-session-tab]')).map((node) => node.getAttribute('data-mobile-session-tab'))
  const tabTitles = () => Array.from(document.querySelectorAll('[data-mobile-session-tab] [data-pane-tab-title]')).map((node) => node.textContent)
  const stored = (): string[] => storedGroups().flatMap((group) => group.tabs)
  const openFromList = async (id: string) => {
    fireEvent.click(await screen.findByTestId(`list-row-${id}`))
    await waitFor(() => expect(pane(id)).toBeDefined())
  }
  const backToList = () => fireEvent.click(screen.getAllByRole('button', { name: 'Back to chats' })[0])

  it('shows no strip while the layout holds one tab', async () => {
    renderRoute('/')
    await openFromList('a')

    expect(document.querySelector('[data-mobile-session-tabs]')).toBeNull()
    expect(tabIds()).toEqual([])
    await waitFor(() => expect(stored()).toEqual(['a']))
  })

  it('opens a chat from the list where the desktop would: in the focused pane, as its preview tab', async () => {
    seedLayout([{ tabs: ['a', 'b'] }])
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))

    backToList()
    await openFromList('c')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'c', 'b']))
    expect(screen.getByRole('tab', { name: 'Title c' }).getAttribute('aria-selected')).toBe('true')

    // Browsing on replaces the preview, so the strip grows by one tab at most.
    backToList()
    await openFromList('d')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'd', 'b']))

    // Returning to an earlier chat keeps its place instead of re-ranking.
    fireEvent.click(screen.getByRole('tab', { name: 'Title b' }))
    await waitFor(() => expect(pane('b').textContent).toContain('transcript-b'))
    expect(tabIds()).toEqual(['a', 'd', 'b'])
    await waitFor(() => expect(stored()).toEqual(['a', 'd', 'b']))
  })

  it('closes the tab in front, moves to its neighbour, and drops the strip at one tab', async () => {
    seedLayout([{ tabs: ['a', 'b'], activeTab: 'b' }])
    renderRoute('/?session=b')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))

    fireEvent.click(screen.getByRole('button', { name: 'Close Title b' }))

    await waitFor(() => expect(pane('a').textContent).toContain('transcript-a'))
    expect(document.querySelector('[data-mobile-session-tabs]')).toBeNull()
    await waitFor(() => expect(stored()).toEqual(['a']))
  })

  it('restores the layout\'s tabs across a reload', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['c'] }])
    renderRoute('/?session=a')

    await waitFor(() => expect(tabIds()).toEqual(['a', 'c']))
    expect(stored()).toEqual(['a', 'c'])
  })

  // The list is only the newest chats per group, so a chat missing from it may still exist. Its tab must survive,
  // keep its name, and stay in the layout. The old phone store is where such a tab comes from now.
  it('keeps the tab of a chat the session list does not carry, named from a direct lookup', async () => {
    const listSessions = apiMocks.getSessions.getMockImplementation()!
    apiMocks.getSessions.mockImplementation(async () => ({
      sessions: sessionIds.filter((id) => id !== 'c').map((id) => ({ id, title: `Title ${id}`, status: 'idle' })), counts: {}, perGroup: {},
    }))
    try {
      seedLayout([{ tabs: ['a', 'b'], activeTab: 'b' }])
      localStorage.setItem(LEGACY_MOBILE_TABS_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: ['a', 'b', 'c'] }))
      renderRoute('/?session=b')

      await waitFor(() => expect(tabTitles()).toEqual(['Title a', 'Title b', 'Title c']))
      expect(stored()).toEqual(['a', 'b', 'c'])

      fireEvent.click(screen.getByRole('tab', { name: 'Title a' }))
      await waitFor(() => expect(pane('a').textContent).toContain('transcript-a'))
      expect(tabIds()).toEqual(['a', 'b', 'c'])
      expect(stored()).toEqual(['a', 'b', 'c'])
    } finally {
      apiMocks.getSessions.mockImplementation(listSessions)
    }
  })

  it('takes a chat that a direct lookup reports as not found out of the layout, and only that one', async () => {
    const getSession = apiMocks.getSession.getMockImplementation()!
    apiMocks.getSession.mockImplementation(async (id: string, ...rest: unknown[]) => {
      if (id === 'gone') throw new ApiError(404, 'not found')
      return (getSession as (id: string, ...rest: unknown[]) => Promise<unknown>)(id, ...rest) as never
    })
    try {
      sessionIds.splice(0, sessionIds.length, 'a', 'b')
      seedLayout([{ tabs: ['a', 'b'] }])
      localStorage.setItem(LEGACY_MOBILE_TABS_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: ['a', 'gone', 'b'] }))
      renderRoute('/?session=a')

      // It joined the layout from the old store, was looked up, and left it again.
      await waitFor(() => expect(apiMocks.getSession).toHaveBeenCalledWith('gone', expect.anything()))
      await waitFor(() => expect(stored()).toEqual(['a', 'b']))
      await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))
    } finally {
      apiMocks.getSession.mockImplementation(getSession)
    }
  })

  it('takes a chat out of the layout when the gateway reports it deleted', async () => {
    seedLayout([{ tabs: ['a', 'b', 'c'] }])
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b', 'c']))

    emit('session:deleted', { sessionId: 'b' })

    await waitFor(() => expect(tabIds()).toEqual(['a', 'c']))
    expect(stored()).toEqual(['a', 'c'])
  })

  it('mounts only the pane in front while the strip switches the route-backed transcript', async () => {
    seedLayout([{ tabs: sessionIds }])
    renderRoute()
    await waitFor(() => expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(1))
    expect(pane('a').textContent).toContain('transcript-a')
    await waitFor(() => expect(tabIds()).toEqual(sessionIds))

    fireEvent.click(await screen.findByRole('tab', { name: 'Title d' }))
    await waitFor(() => expect(pane('d').textContent).toContain('transcript-d'))
    expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(1)
    expect(document.querySelector('[data-chat-pane-session="a"]')).toBeNull()
    expect(tabIds()).toEqual(sessionIds)
  })

  it('counts a reply on a background chat as unread in place without touching the transcript in front', async () => {
    seedLayout([{ tabs: sessionIds }])
    renderRoute()
    await waitFor(() => expect(tabIds()).toEqual(sessionIds))
    await waitFor(() => expect(pane('a').textContent).toContain('transcript-a'))
    const activeBefore = pane('a').textContent
    const tabsBefore = sessionIds.map((id) => document.querySelector(`[data-mobile-session-tab="${id}"]`))

    emit('session:delta', { sessionId: 'c', type: 'text', content: 'background-mobile' })
    emit('session:completed', { sessionId: 'c' })

    await waitFor(() => expect(document.querySelector('[data-mobile-session-tab="c"] [data-tab-state="unread"]')?.textContent).toBe('1'))
    expect(document.querySelector('[data-mobile-session-tab-moved]')).toBeNull()
    expect(sessionIds.map((id) => document.querySelector(`[data-mobile-session-tab="${id}"]`))).toEqual(tabsBefore)
    expect(pane('a').textContent).toBe(activeBefore)
    expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(1)
  })

  it('labels a chat with its name, without its "#12 - " id prefix', async () => {
    const listSessions = apiMocks.getSessions.getMockImplementation()!
    apiMocks.getSessions.mockImplementation(async () => ({
      sessions: sessionIds.map((id) => ({ id, title: `#${id.charCodeAt(0) - 96} - Name ${id}`, status: 'idle' })), counts: {}, perGroup: {},
    }))
    try {
      seedLayout([{ tabs: sessionIds }])
      renderRoute()
      await waitFor(() => expect(tabTitles()).toEqual(sessionIds.map((id) => `Name ${id}`)))
    } finally {
      apiMocks.getSessions.mockImplementation(listSessions)
    }
  })
})
