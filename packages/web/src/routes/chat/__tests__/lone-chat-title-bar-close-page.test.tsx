import "@/test/preload-menus"
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import { SPLIT_LAYOUT_STORAGE_KEY } from '../layout/split-layout-storage'
import { fakeWindow, installBridge, removeBridge } from '@/components/shell/window-chrome/__tests__/bridge'
import { apiMocks, chatTabsMock, gateway, renderRoute, seededChatTabs, sessionIds } from './multi-pane-page-harness'

const sessionPanes = () => document.querySelectorAll('[data-chat-pane-session]:not([data-chat-pane-session="new"])')

/** Where the desktop shell draws no OS title bar, a lone chat sits under the page's own bar, and that bar's X has to close it. */
describe('closing a lone chat from its own title bar in the desktop shell', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    installBridge('linux', fakeWindow().controls)
  })
  afterEach(() => removeBridge())

  it('closes the only tab and lands on the empty workspace on the bare route', async () => {
    localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: ['a'], focusedId: 'a', focusHistory: ['a'] }))
    renderRoute()
    await waitFor(() => expect(sessionPanes()).toHaveLength(1))

    const bar = await screen.findByTestId('chat-pane-title-bar')
    fireEvent.click(within(bar).getByRole('button', { name: /^Close (?!all tabs)/ }))

    await waitFor(() => expect(sessionPanes()).toHaveLength(0))
    expect(screen.getByTestId('route-location').textContent).toBe('/')
    await waitFor(() => expect(document.querySelector('[data-empty-workspace]')).not.toBeNull())
    expect(document.querySelector('[data-chat-pane-session="new"]')).toBeNull()
    const layout = JSON.parse(localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY) ?? '{}') as { root?: unknown }
    expect(layout.root ?? null).toBeNull()
  })

  it('drops the floating page header for the bar the pane draws', async () => {
    localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: ['a'], focusedId: 'a', focusHistory: ['a'] }))
    renderRoute()
    await screen.findByTestId('chat-pane-title-bar')
    expect(document.querySelector('[data-floating-header]')).toBeNull()
  })

  it('offers no close on a lone new chat, which has nothing to close back to', async () => {
    sessionIds.splice(0, sessionIds.length)
    chatTabsMock.tabs = []
    localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: [], focusedId: null, focusHistory: [] }))
    renderRoute('/')
    fireEvent.click((await screen.findAllByRole('button', { name: 'Start empty chat' }))[0])
    const bar = await screen.findByTestId('chat-pane-title-bar')
    expect(within(bar).queryByRole('button', { name: /^Close (?!all tabs)/ })).toBeNull()
  })

  describe('a new chat tab', () => {
    const seedTabs = (tabs: string[]) => localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, JSON.stringify({
      version: 1, auto: false, focusedGroupId: 'g1', focusHistory: tabs, nextId: 9, root: { type: 'group', id: 'g1', tabs, activeTab: 'new:1' }, pinned: [],
    }))
    const newTabPane = () => document.querySelector('[data-chat-grid-pane="new:1"]')
    const paneClose = () => within(screen.getByTestId('chat-pane-title-bar')).queryByRole('button', { name: 'Close New chat' })

    it('offers a close while a chat sits beside it', async () => {
      seedTabs(['a', 'new:1'])
      renderRoute('/?session=a')
      await waitFor(() => expect(newTabPane()).not.toBeNull())
      expect(paneClose()).not.toBeNull()
    })

    it('still closes once the chat beside it closes and it is all that is left, into the empty workspace', async () => {
      seedTabs(['a', 'new:1'])
      renderRoute('/?session=a')
      await waitFor(() => expect(newTabPane()).not.toBeNull())

      fireEvent.click(screen.getByLabelText('Close tab Title a'))

      await waitFor(() => expect(document.querySelector('[data-pane-tab-id="a"]')).toBeNull())
      expect(newTabPane()).not.toBeNull()
      const close = paneClose()
      expect(close).not.toBeNull()
      fireEvent.click(close!)

      await waitFor(() => expect(document.querySelector('[data-empty-workspace]')).not.toBeNull())
      expect(newTabPane()).toBeNull()
    })
  })
})
