import "@/test/preload-menus"
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { apiMocks, chatTabsMock, gateway, renderDataRoute, seededChatTabs, sessionIds } from './multi-pane-page-harness'
import { chatPanes, railLink, seedLayout, settled, setViewport, storedGroups, todosPanes } from './todos-tab-page-support'

vi.mock('@/routes/todos/board/todos-tab-view', () => ({ default: () => <div data-testid="todos-board-stub" /> }))

// The app's router is a data router, where a navigation is asynchronous and a later one replaces the one
// still pending: the page's history writes are only honest when they hold up here.
const routeLocation = () => screen.getByTestId('route-location').textContent
const stripTab = (id: string) => document.querySelector<HTMLElement>(`[data-mobile-session-tab="${id}"]`)!
const bottomBar = (name: string) => within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('link', { name })

describe('the Todos tab on a data router', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    chatTabsMock.closeAllTabs.mockClear()
  })

  describe('on a phone', () => {
    beforeEach(() => setViewport(390, 844))
    /** The open-chats list as the app has it on a chat's address: that chat, opened. */
    const openChatsOn = (id: string) => { chatTabsMock.tabs = seededChatTabs().filter((tab) => tab.sessionId === id) }

    const boardInFront = () => document.querySelector('[data-phone-tab="todos:"]') !== null

    /** The bottom bar stands over the chat list, not over a chat: its Todos tab is reached from there. */
    async function openTodosFromList() {
      fireEvent.click(screen.getAllByRole('button', { name: 'Back to chats' })[0])
      fireEvent.click(bottomBar('Todos'))
      await waitFor(() => expect(boardInFront()).toBe(true))
      await waitFor(() => expect(routeLocation()).toBe('/todos'))
    }

    it('lands on the chat chosen from the strip, not on the one the route was on', async () => {
      openChatsOn('b')
      seedLayout([{ tabs: ['a', 'b'], activeTab: 'b' }])
      renderDataRoute('/?session=b')
      await waitFor(() => expect(chatPanes()).toContain('b'))
      await openTodosFromList()

      fireEvent.click(stripTab('a'))

      await waitFor(() => expect(routeLocation()).toBe('/?session=a'))
      await waitFor(() => expect(boardInFront()).toBe(false))
      // The route stays there once everything has settled.
      await settled()
      expect(routeLocation()).toBe('/?session=a')
      expect(stripTab('a').getAttribute('aria-selected')).toBe('true')
    })

    it('keeps the board and the chat the layout keeps when a close-all from the board leaves the pinned tabs', async () => {
      openChatsOn('b')
      seedLayout([{ tabs: ['a', 'b', 'todos:'], activeTab: 'b' }], { pinned: ['a', 'todos:'] })
      renderDataRoute('/?session=b')
      await waitFor(() => expect(stripTab('todos:')).toBeTruthy())
      fireEvent.click(stripTab('todos:'))
      await waitFor(() => expect(boardInFront()).toBe(true))
      await waitFor(() => expect(routeLocation()).toBe('/todos'))

      fireEvent.click(within(document.querySelector<HTMLElement>('[data-mobile-session-tabs]')!).getByRole('button', { name: 'Close all tabs' }))

      await waitFor(() => expect(storedGroups().flatMap((group) => group.tabs).sort()).toEqual(['a', 'todos:']))
      await settled()
      expect(boardInFront()).toBe(true)
      expect(routeLocation()).toBe('/todos')
    })

    it('leaves the board by the browser\'s back for the chat it was reached from, and forward brings it back', async () => {
      openChatsOn('a')
      seedLayout([{ tabs: ['a', 'b'] }])
      renderDataRoute('/?session=a')
      await waitFor(() => expect(chatPanes()).toContain('a'))
      await openTodosFromList()

      fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))

      await waitFor(() => expect(routeLocation()).toBe('/?session=a'))
      await waitFor(() => expect(boardInFront()).toBe(false))
      await waitFor(() => expect(chatPanes()).toContain('a'))
      await settled()
      expect(routeLocation()).toBe('/?session=a')

      fireEvent.click(screen.getByRole('button', { name: 'Test browser forward' }))
      await waitFor(() => expect(boardInFront()).toBe(true))
      await settled()
      expect(routeLocation()).toBe('/todos')
    })
  })

  describe('on the desktop', () => {
    beforeEach(() => setViewport(1440, 900))

    // A page is no section (plan D10): the Todos address opens on Chats, and the Chat link changes only the sidebar,
    // so no chat opens and the address stays.
    it('opens on Chats at the Todos address, and the nav\'s Chat link opens no chat and leaves the address and the tabs alone', async () => {
      seedLayout([{ tabs: ['todos:'] }])
      renderDataRoute('/todos')
      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      expect(railLink('Todos').getAttribute('aria-current')).toBeNull()
      expect(railLink('Chat').getAttribute('aria-current')).toBe('page')

      fireEvent.click(railLink('Chat'))

      await settled()
      expect(railLink('Chat').getAttribute('aria-current')).toBe('page')
      expect(chatPanes()).toEqual([])
      expect(routeLocation()).toBe('/todos')
      expect(storedGroups().map((group) => group.tabs)).toEqual([['todos:']])
    })
  })
})
