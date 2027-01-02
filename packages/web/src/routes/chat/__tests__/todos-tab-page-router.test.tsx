import "@/test/preload-menus"
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { apiMocks, chatTabsMock, gateway, renderDataRoute, seededChatTabs, sessionIds } from './multi-pane-page-harness'
import { chatPanes, railLink, seedLayout, settled, setViewport, storedGroups, todosPanes } from './todos-tab-page-support'

vi.mock('@/routes/todos/board/todos-tab-view', () => ({ default: () => <div data-testid="todos-board-stub" /> }))

// The app's router is a data router, where a navigation is asynchronous and a later one replaces the one
// still pending: the page's history writes are only honest when they hold up here.
const routeLocation = () => screen.getByTestId('route-location').textContent

describe('the Todos tab on a data router', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    chatTabsMock.closeAllTabs.mockClear()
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
