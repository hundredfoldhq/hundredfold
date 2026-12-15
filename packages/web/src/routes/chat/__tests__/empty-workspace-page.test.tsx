import "@/test/preload-menus"
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { loadSplitLayout, persistSplitLayout } from '../layout/split-layout-storage'
import { EMPTY_WORKSPACE_STORAGE_KEY } from '../layout/empty-workspace'
import { createSplitLayout, groupsOf, type SplitLayout } from '../layout/split-layout'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { apiMocks, chatTabsMock, gateway, renderDataRoute, renderRoute, seededChatTabs, sessionIds, testNavigate } from './multi-pane-page-harness'

vi.mock('@/components/chat/doc-view', () => ({
  DocView: ({ doc }: { doc: { kind: string; tabId?: string } }) => <div data-testid="doc-view-probe" data-doc-tab={doc.tabId ?? doc.kind} />,
}))

const FILE = 'file:path=notes.md'
const stored = () => loadSplitLayout(localStorage)
const tabsOf = (layout: SplitLayout) => groupsOf(layout).map((group) => group.tabs)
const emptyScreen = () => document.querySelector<HTMLElement>('[data-empty-workspace]')
const chatPanes = () => [...document.querySelectorAll<HTMLElement>('[data-chat-pane-session]')].map((node) => node.dataset.chatPaneSession)
const address = () => screen.getByTestId('route-location').textContent
const mark = () => localStorage.getItem(EMPTY_WORKSPACE_STORAGE_KEY)
// Mod+W is the desktop app's key (a browser keeps it), so the press is made as the app: the shell's bridge is there for it only.
const modW = () => {
  window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'macos' } as HundredfoldNativeBridge
  fireEvent.keyDown(window, { key: 'w', metaKey: true })
  delete window.__HUNDREDFOLD_NATIVE__
}
const go = (to: string) => act(() => { void testNavigate.current!(to) })
const settle = () => new Promise((resolve) => setTimeout(resolve, 80))

function seed(layout: SplitLayout): void {
  persistSplitLayout(localStorage, layout)
  localStorage.removeItem(WORKING_SET_STORAGE_KEY)
}

function seedOne(tabId: string): void {
  seed({ ...createSplitLayout([], null), root: { type: 'group', id: 'g1', tabs: [tabId], activeTab: tabId }, focusedGroupId: 'g1', nextId: 9 })
}

function setWidth(width: number, height = 900): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height })
}

describe('the empty workspace in the chat page', () => {
  beforeEach(() => {
    // Command is the primary key, as on the Mac the desktop app first ships on.
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c')
    setWidth(1440)
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    chatTabsMock.closeAllTabs.mockClear()
  })

  describe('closing the last tab', () => {
    it.each([
      ['a chat', 'a', '/?session=a', '/?session=a'],
      ['the Todos tab', 'todos:', '/', '/todos'],
      ['a settings tab', 'app:settings', '/', '/settings'],
      ['a document', FILE, '/', '/'],
    ])('with Mod+W on %s lands on the empty screen, which a reload keeps', async (_kind, tabId, route, shownAt) => {
      seedOne(tabId)
      const first = renderRoute(route)
      // The page is up once the layout has loaded and the address follows the tab in front.
      await waitFor(() => expect(address()).toBe(shownAt))
      await waitFor(() => expect(document.querySelector('[data-chat-pane-session], [data-testid="doc-view-probe"], [data-testid="doc-pane-title"]')).not.toBeNull())
      await settle()

      modW()
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(address()).toBe('/')
      expect(stored().root).toBeNull()
      expect(mark()).toBe('1')
      expect(document.querySelector('[data-chat-pane-session]')).toBeNull()

      // A reload: the layout is empty as on a first visit, which opens the newest chat, and the mark says not to.
      first.unmount()
      renderRoute('/')
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      await settle()
      expect(document.querySelector('[data-chat-pane-session]')).toBeNull()
      expect(stored().root).toBeNull()
      expect(address()).toBe('/')
    })

    it('from the title bar of a document pane', async () => {
      seedOne(FILE)
      renderRoute('/')
      await waitFor(() => expect(document.querySelector('[data-testid="doc-pane-title"]')).not.toBeNull())

      fireEvent.click(within(document.querySelector<HTMLElement>('[data-testid="doc-pane-title"]')!).getByRole('button', { name: 'Close notes.md' }))
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(stored().root).toBeNull()
    })

    it('from the context menu of a document pane', async () => {
      seedOne(FILE)
      renderRoute('/')
      await waitFor(() => expect(document.querySelector('[data-testid="doc-pane-title"]')).not.toBeNull())

      fireEvent.contextMenu(document.querySelector('[data-testid="doc-pane-title"]')!, { clientX: 20, clientY: 20 })
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Close tab' }))
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(stored().root).toBeNull()
    })

    it('from the menu of a lone chat\'s header, which has no title bar to close from', async () => {
      seedOne('a')
      renderRoute('/?session=a')
      await waitFor(() => expect(chatPanes()).toEqual(['a']))
      await settle()
      expect(document.querySelector('[data-testid="chat-pane-title-bar"]')).toBeNull()

      fireEvent.pointerDown(screen.getAllByRole('button', { name: 'More options' })[0], { button: 0, ctrlKey: false })
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Close tab' }))
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(stored().root).toBeNull()
      expect(mark()).toBe('1')
    })

    it('does not show it while another pane is open', async () => {
      seed(createSplitLayout(['a', 'b'], 'b'))
      renderRoute('/?session=b')
      await waitFor(() => expect(chatPanes()).toEqual(['a', 'b']))
      await settle()

      modW()
      await waitFor(() => expect(chatPanes()).toHaveLength(1))
      await settle()
      expect(tabsOf(stored())).toHaveLength(1)
      expect(emptyScreen()).toBeNull()
      expect(mark()).toBeNull()
    })

    it('leaves a phone\'s chat list to be its empty state', async () => {
      setWidth(390, 844)
      localStorage.setItem(EMPTY_WORKSPACE_STORAGE_KEY, '1')
      renderRoute('/')
      await waitFor(() => expect(screen.getByTestId('chat-sidebar')).toBeTruthy())
      await settle()
      expect(emptyScreen()).toBeNull()
    })
  })

  describe('leaving it', () => {
    async function emptied() {
      seedOne('a')
      renderRoute('/?session=a')
      await waitFor(() => expect(chatPanes()).toEqual(['a']))
      await settle()
      modW()
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
    }

    it('opens a new chat as the first tab, which closes from its own pane and lands back on the empty screen', async () => {
      await emptied()

      fireEvent.click(within(emptyScreen()!).getByRole('button', { name: /New chat/ }))
      await waitFor(() => expect(emptyScreen()).toBeNull())
      expect(tabsOf(stored())).toHaveLength(1)
      expect(tabsOf(stored())[0]).toHaveLength(1)
      expect(tabsOf(stored())[0][0]).toMatch(/^new:/)
      expect(mark()).toBeNull()
      expect(chatPanes()).toEqual(['new'])
      expect(address()).toBe('/')

      const close = document.querySelector<HTMLButtonElement>('[data-lone-composer-close]')
      expect(close).not.toBeNull()
      expect(close!.getAttribute('aria-label')).toBe('Close tab')
      fireEvent.click(close!)
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(stored().root).toBeNull()
      expect(mark()).toBe('1')
      expect(document.querySelector('[data-lone-composer-close]')).toBeNull()
    })

    it('closes the route\'s own composer with Mod+W when it is all there is, to the same place', async () => {
      sessionIds.splice(0, sessionIds.length)
      chatTabsMock.tabs = []
      localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: [], focusedId: null, focusHistory: [] }))
      renderRoute('/')
      await waitFor(() => expect(document.querySelector('[data-chat-pane-session="new"]')).not.toBeNull())
      await settle()
      expect(emptyScreen()).toBeNull()

      modW()
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(mark()).toBe('1')
      expect(document.querySelector('[data-chat-pane-session]')).toBeNull()
    })

    it('leaves the route\'s own composer to a phone', async () => {
      setWidth(390, 844)
      sessionIds.splice(0, sessionIds.length)
      chatTabsMock.tabs = []
      localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: [], focusedId: null, focusHistory: [] }))
      renderRoute('/?new=1')
      await waitFor(() => expect(document.querySelector('[data-chat-pane-session="new"]')).not.toBeNull())
      await settle()

      modW()
      await settle()
      expect(emptyScreen()).toBeNull()
      expect(mark()).toBeNull()
    })

    it('closes a lone new chat with Mod+W as well, to the same place', async () => {
      await emptied()
      fireEvent.click(within(emptyScreen()!).getByRole('button', { name: /New chat/ }))
      await waitFor(() => expect(document.querySelector('[data-lone-composer-close]')).not.toBeNull())
      await settle()

      modW()
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(stored().root).toBeNull()
    })

    it('draws no composer close once the composer has company', async () => {
      await emptied()
      fireEvent.click(within(emptyScreen()!).getByRole('button', { name: /New chat/ }))
      await waitFor(() => expect(document.querySelector('[data-lone-composer-close]')).not.toBeNull())

      go('/todos')
      await waitFor(() => expect(tabsOf(stored()).flat()).toContain('todos:'))
      expect(document.querySelector('[data-lone-composer-close]')).toBeNull()
    })

    it('opens the Todos tab from its button', async () => {
      await emptied()

      fireEvent.click(within(emptyScreen()!).getByRole('button', { name: /Open Todos/ }))
      await waitFor(() => expect(emptyScreen()).toBeNull())
      expect(tabsOf(stored())).toEqual([['todos:']])
      expect(mark()).toBeNull()
    })

    it('brings the closed tab back from its reopen button', async () => {
      await emptied()

      fireEvent.click(within(emptyScreen()!).getByRole('button', { name: /Reopen closed tab/ }))
      await waitFor(() => expect(emptyScreen()).toBeNull())
      await waitFor(() => expect(chatPanes()).toEqual(['a']))
      expect(tabsOf(stored()).flat()).toEqual(['a'])
      expect(mark()).toBeNull()
    })

    it('ends when a chat is chosen from the list, on a data router where a later navigation interrupts an earlier', async () => {
      seedOne('a')
      renderDataRoute('/?session=a')
      await waitFor(() => expect(chatPanes()).toEqual(['a']))
      await settle()
      modW()
      await waitFor(() => expect(emptyScreen()).not.toBeNull())

      go('/?session=b')
      await waitFor(() => expect(emptyScreen()).toBeNull())
      await waitFor(() => expect(chatPanes()).toContain('b'))
      expect(address()).toBe('/?session=b')
      expect(mark()).toBeNull()
    })
  })
})
