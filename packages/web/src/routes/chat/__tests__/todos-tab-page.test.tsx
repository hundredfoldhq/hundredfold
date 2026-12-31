import "@/test/preload-menus"
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { apiMocks, chatTabsMock, gateway, renderRoute, seededChatTabs, sessionIds } from './multi-pane-page-harness'
import { getTodosTabFocused } from '@/lib/todos-tab-focus'
import { tabButton } from '../layout/__tests__/pane-tab-cell'
import { chatPanes, composerPanes, railLink, seedLayout, settled, setViewport, storedGroups, todosPanes } from './todos-tab-page-support'

// The board has its own suites; here it is a stand-in that says it is on screen.
vi.mock('@/routes/todos/board/todos-tab-view', () => ({ default: () => <div data-testid="todos-board-stub" /> }))

describe('the Todos tab on the chat page', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    chatTabsMock.closeAllTabs.mockClear()
    setViewport(1440, 900)
  })

  describe('opened by a link', () => {
    it('opens as a pane of its own on an empty layout, and the address becomes the board\'s own', async () => {
      renderRoute('/?open=todos&view=x')

      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/todos'))
      expect(await screen.findByTestId('todos-board-stub')).toBeTruthy()
      // No chat opens behind it, and no composer beside it.
      expect(chatPanes()).toEqual([])
      expect(composerPanes()).toHaveLength(0)
      expect(storedGroups().map((group) => group.tabs)).toEqual([['todos:']])
    })

    it('drops the link from the address, opening no tab, when the session list fails to load', async () => {
      apiMocks.getSessions.mockRejectedValueOnce(new Error('sessions unavailable'))
      renderRoute('/?open=todos&view=x')

      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/?view=x'))
      expect(todosPanes()).toHaveLength(0)
    })

    it('waits for the stored layout instead of landing in the one it is about to replace', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }])
      renderRoute('/?open=todos')

      // The tab joined the restored layout, in the focused pane, and the address is the board's.
      await waitFor(() => expect(storedGroups().map((group) => group.tabs)).toEqual([['a', 'todos:'], ['b']]))
      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/todos'))
      expect(chatPanes().sort()).toEqual(['a', 'b'])
      expect(await screen.findByTestId('todos-board-stub')).toBeTruthy()
    })

    it('opens beside the chat of the focused pane, and the address is the board\'s', async () => {
      seedLayout([{ tabs: ['b'] }, { tabs: ['a'] }], { focused: 1 })
      renderRoute('/?session=a&open=todos')

      await waitFor(() => expect(storedGroups().map((group) => group.tabs)).toEqual([['b'], ['a', 'todos:']]))
      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/todos'))
    })

    it('keeps the page on a chat when it opens the tab in a pane of its own beside chats, with no blank composer beside them', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['todos:'] }], { focused: 1 })
      renderRoute('/?open=todos')

      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/todos'))
      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      await settled()
      expect(chatPanes()).toEqual(['a'])
      expect(composerPanes()).toHaveLength(0)
    })

    it('is one tab however often it is opened: the second open shows it where it is', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }])
      renderRoute('/?session=a')
      await waitFor(() => expect(chatPanes().sort()).toEqual(['a', 'b']))

      fireEvent.click(railLink('Todos'))
      await waitFor(() => expect(todosPanes().length + document.querySelectorAll('[data-pane-tab-id="todos:"]').length).toBeGreaterThan(0))
      fireEvent.click(railLink('Todos'))
      await settled()

      expect(storedGroups().flatMap((group) => group.tabs).filter((id) => id === 'todos:')).toHaveLength(1)
      // The nav link went to the board's address, which opens it where it is.
      expect(screen.getByTestId('route-location').textContent).toBe('/todos')
    })
  })

  describe('with only standalone tabs', () => {
    it('shows the Todos pane alone, with no route composer, and shows it again after a reload', async () => {
      seedLayout([{ tabs: ['todos:'] }])
      const first = renderRoute('/')

      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      await settled()
      expect(composerPanes()).toHaveLength(0)
      expect(chatPanes()).toEqual([])
      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/todos'))
      // It is the lone pane: its group's strip names it, as a strip of several tabs would.
      expect(within(document.querySelector<HTMLElement>('[data-testid="pane-tab-strip"]')!).getByText('Todos')).toBeTruthy()
      first.unmount()

      renderRoute('/')
      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      await settled()
      // The newest chat the bare route would open stays closed.
      expect(chatPanes()).toEqual([])
      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/todos'))
    })

    it('shows a pinned document the same way', async () => {
      seedLayout([{ tabs: ['todo:ACM-1'] }], { pinned: ['todo:ACM-1'] })
      renderRoute('/')

      await waitFor(() => expect(document.querySelectorAll('[data-doc-pane-kind="todo"]')).toHaveLength(1))
      await settled()
      expect(composerPanes()).toHaveLength(0)
    })

    it('opens a new chat as a composer beside the Todos pane', async () => {
      seedLayout([{ tabs: ['todos:'] }])
      renderRoute('/')
      await waitFor(() => expect(todosPanes()).toHaveLength(1))

      fireEvent.click(screen.getAllByRole('button', { name: 'Start empty chat' })[0])

      await waitFor(() => expect(document.querySelectorAll('[data-chat-grid-pane^="new:"]')).toHaveLength(1))
      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      expect(storedGroups().map((group) => group.tabs)).toEqual([['todos:'], [expect.stringMatching(/^new:/)]])
    })

    it('opens a chat chosen from the list beside the Todos pane rather than inside it', async () => {
      seedLayout([{ tabs: ['todos:'] }])
      renderRoute('/?session=a')

      await waitFor(() => expect(chatPanes()).toEqual(['a']))
      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      expect(storedGroups().map((group) => group.tabs)).toEqual([['todos:'], ['a']])
    })

    it('stays on screen when the last chat closes beside it', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['todos:'] }])
      renderRoute('/?session=a')
      await waitFor(() => expect(chatPanes()).toEqual(['a']))
      await waitFor(() => expect(todosPanes()).toHaveLength(1))

      await waitFor(() => expect(document.querySelector('[aria-label="Close tab Title a"]')).not.toBeNull())
      fireEvent.click(tabButton('Close tab Title a'))

      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/todos'))
      await waitFor(() => expect(chatPanes()).toEqual([]))
      expect(todosPanes()).toHaveLength(1)
      expect(composerPanes()).toHaveLength(0)
    })
  })

  describe('the nav', () => {
    const current = (name: string) => railLink(name).getAttribute('aria-current')

    // The rail's current item is the sidebar's section (plan D10): a page never takes it, nor does a focus elsewhere.
    it('keeps Chats current when the Todos tab opens, and whatever tab is focused after', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['todos:'] }])
      renderRoute('/?session=a')
      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      await waitFor(() => expect(current('Chat')).toBe('page'))
      expect(current('Todos')).toBeNull()

      fireEvent.click(railLink('Todos'))
      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/todos'))
      expect(current('Chat')).toBe('page')
      expect(current('Todos')).toBeNull()

      fireEvent.click(document.querySelector('[data-chat-pane-session="a"]')!)
      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/?session=a'))
      expect(current('Chat')).toBe('page')
      expect(current('Todos')).toBeNull()
    })

    it('opens on Chats at the Todos address, and picking Chats there moves no tab and not the address', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['todos:'] }])
      renderRoute('/todos')
      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      expect(current('Chat')).toBe('page')
      expect(current('Todos')).toBeNull()

      fireEvent.click(railLink('Chat'))

      await waitFor(() => expect(current('Chat')).toBe('page'))
      expect(current('Todos')).toBeNull()
      expect(screen.getByTestId('route-location').textContent).toBe('/todos')
      expect(storedGroups().map((group) => group.tabs)).toEqual([['a'], ['todos:']])
    })

    it('tells what lives outside the page (the voice assistant\'s snapshot) while the tab is in front, and clears it when the page goes', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['todos:'] }])
      const page = renderRoute('/?session=a')
      await waitFor(() => expect(todosPanes()).toHaveLength(1))
      expect(getTodosTabFocused()).toBe(false)

      fireEvent.click(document.querySelector('[data-doc-pane-kind="todos"]')!)
      await waitFor(() => expect(getTodosTabFocused()).toBe(true))

      page.unmount()
      expect(getTodosTabFocused()).toBe(false)
    })

    it('points the Todos item at the board\'s own address', () => {
      renderRoute('/?session=a')
      expect(railLink('Todos').getAttribute('href')).toBe('/todos')
    })
  })
})
