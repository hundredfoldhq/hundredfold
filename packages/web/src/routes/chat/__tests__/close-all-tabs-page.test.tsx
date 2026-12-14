import "@/test/preload-menus"
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import { SPLIT_LAYOUT_STORAGE_KEY } from '../layout/split-layout-storage'
import { apiMocks, chatTabsMock, gateway, openChatBeside, renderRoute, seededChatTabs, sessionIds } from './multi-pane-page-harness'

/** The tabs the layout owns, which the phone's strip reads too; a close-all has to leave the layout and its
 *  working set empty, because that is what a reload reads them back from. */
function seedWorkingSet(ids = sessionIds) {
  localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: ids, focusedId: ids[0], focusHistory: ids }))
}

function stored(key: string): Record<string, unknown> {
  const raw = localStorage.getItem(key)
  if (!raw) throw new Error(`nothing stored under ${key}`)
  return JSON.parse(raw) as Record<string, unknown>
}

/** The panes still carrying a chat, the composer pane, and the empty workspace a wide window shows once nothing is open. */
const sessionPanes = () => document.querySelectorAll('[data-chat-pane-session]:not([data-chat-pane-session="new"])')
const composerPane = () => document.querySelector('[data-chat-pane-session="new"]')
const emptyScreen = () => document.querySelector('[data-empty-workspace]')

/** The pane tree a reload restores: one group per entry, the `focused` one in front. */
function seedLayout(groups: string[][], focused = 0) {
  const children = groups.map((tabs, index) => ({ type: 'group', id: `g${index + 1}`, tabs, activeTab: tabs[0] }))
  const root = children.length === 1
    ? children[0]
    : { type: 'split', id: 's1', direction: 'row', children, sizes: children.map(() => 1 / children.length) }
  localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, JSON.stringify({
    version: 1, auto: false, focusedGroupId: `g${focused + 1}`, focusHistory: groups.flat(), nextId: 9, root,
  }))
}

/**
 * Presses the close-all the tab bars carry. Exactly one is on screen at a time: the focused pane's
 * strip when it shows tabs, that pane's title bar when it shows one, and the phone's strip.
 */
async function pressCloseAll() {
  // The composer takes focus a frame after a chat opens, which can move the button between bars.
  await new Promise((resolve) => setTimeout(resolve, 60))
  const buttons = await screen.findAllByRole('button', { name: 'Close all tabs' })
  expect(buttons).toHaveLength(1)
  fireEvent.click(buttons[0])
}

describe('closing every tab from the tab bar', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    chatTabsMock.closeAllTabs.mockClear()
  })

  it('closes every pane, lands on the bare route, and clears the stored layout and working set', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    seedWorkingSet()
    renderRoute()

    await waitFor(() => expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(4))
    await pressCloseAll()

    await waitFor(() => expect(sessionPanes()).toHaveLength(0))
    expect(emptyScreen()).not.toBeNull()
    expect(composerPane()).toBeNull()
    expect(screen.getByTestId('route-location').textContent).toBe('/')
    // What a reload hydrates from: no panes, nobody to reopen.
    expect(stored(SPLIT_LAYOUT_STORAGE_KEY).root).toBeNull()
    expect(stored(WORKING_SET_STORAGE_KEY).sessionIds).toEqual([])
  })

  it('does not let the sidebar auto-select put a chat back in the emptied layout', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    seedWorkingSet()
    renderRoute()
    await waitFor(() => expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(4))

    await pressCloseAll()
    await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/'))
    // Give a late auto-select every chance to fire before calling the empty state stable.
    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(sessionPanes()).toHaveLength(0)
    expect(emptyScreen()).not.toBeNull()
    expect(composerPane()).toBeNull()
    expect(screen.getByTestId('route-location').textContent).toBe('/')
    expect(stored(SPLIT_LAYOUT_STORAGE_KEY).root).toBeNull()
  })

  it('keeps a pinned chat and shows no empty workspace when other tabs close with it', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    seedWorkingSet(['a', 'b'])
    seedLayout([['a'], ['b']], 1)
    const layout = stored(SPLIT_LAYOUT_STORAGE_KEY)
    localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, JSON.stringify({ ...layout, pinned: ['a'] }))
    renderRoute()
    await waitFor(() => expect(sessionPanes()).toHaveLength(2))

    await pressCloseAll()

    await waitFor(() => expect(sessionPanes()).toHaveLength(1))
    expect(sessionPanes()[0].getAttribute('data-chat-pane-session')).toBe('a')
    // Give a late empty-state or auto-select every chance to show before calling it stable.
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(emptyScreen()).toBeNull()
    expect(sessionPanes()).toHaveLength(1)
    expect(stored(SPLIT_LAYOUT_STORAGE_KEY).root).not.toBeNull()
  })

  it('closes every tab from the phone strip, leaving the chat list and an empty stored layout', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 })
    chatTabsMock.tabs = []
    seedLayout([['a', 'c']])
    renderRoute('/?session=a')
    await waitFor(() => expect(document.querySelector('[data-mobile-session-tabs]')).not.toBeNull())

    await pressCloseAll()

    await waitFor(() => expect(document.querySelector('[data-mobile-session-tabs]')).toBeNull())
    expect(stored(SPLIT_LAYOUT_STORAGE_KEY).root).toBeNull()
    // The phone's empty state is the chat list, not a thread with nothing in it.
    await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/'))
    expect(screen.getByTestId('chat-sidebar')).toBeTruthy()
  })

  it('closes the beside-picker too, leaving the empty workspace and neither a picker nor a composer', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    seedWorkingSet()
    renderRoute()
    await waitFor(() => expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(4))

    await openChatBeside()
    await waitFor(() => expect(document.querySelector('[data-testid="session-picker-search"]')).not.toBeNull())

    await pressCloseAll()
    await waitFor(() => expect(sessionPanes()).toHaveLength(0))
    expect(document.querySelector('[data-testid="session-picker-search"]')).toBeNull()
    expect(emptyScreen()).not.toBeNull()
    expect(document.querySelectorAll('[data-chat-pane-session="new"]')).toHaveLength(0)
  })

  it('offers the close in the phone strip while it holds only pages, and closes them', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 })
    chatTabsMock.tabs = []
    seedLayout([['app:settings', 'todos:']])
    renderRoute('/settings')
    await waitFor(() => expect(document.querySelectorAll('[data-mobile-session-tab]')).toHaveLength(2))

    const closeAll = document.querySelector('[data-close-all-tabs]')
    expect(closeAll).not.toBeNull()
    expect(closeAll!.closest('[data-mobile-session-tabs]')).not.toBeNull()

    fireEvent.click(closeAll!)
    await waitFor(() => expect(document.querySelector('[data-mobile-session-tabs]')).toBeNull())
    expect(stored(SPLIT_LAYOUT_STORAGE_KEY).root).toBeNull()
  })

  it('carries the close once, in the focused pane\'s bar rather than in every pane', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    seedWorkingSet()
    renderRoute()
    await waitFor(() => expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(4))

    // Four panes, each holding one tab, so no strip is drawn: the focused pane's title bar is the
    // tab bar in that state, and it is the only one that carries the action.
    const buttons = document.querySelectorAll('[data-close-all-tabs]')
    expect(buttons).toHaveLength(1)
    expect(buttons[0].closest('[data-chat-pane-titlebar="true"]')).not.toBeNull()
  })

  it('closes every tab from the strip when one pane is holding them all', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    seedLayout([['a', 'b']])
    renderRoute('/?session=a')
    await waitFor(() => expect(document.querySelector('[data-testid="pane-tab-strip"]')).not.toBeNull())

    // The button is a sibling of the tablist, at the end of the bar, not a tab inside it.
    const buttons = document.querySelectorAll('[data-close-all-tabs]')
    expect(buttons).toHaveLength(1)
    expect(buttons[0].closest('[data-testid="pane-tab-strip"]')).toBeNull()
    expect(buttons[0].parentElement!.querySelector('[data-testid="pane-tab-strip"]')).not.toBeNull()

    await pressCloseAll()
    await waitFor(() => expect(sessionPanes()).toHaveLength(0))
    expect(emptyScreen()).not.toBeNull()
    expect(composerPane()).toBeNull()
    expect(stored(SPLIT_LAYOUT_STORAGE_KEY).root).toBeNull()
  })

  it('carries the close in a document pane\'s bar when that pane has focus', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    // A chat beside a file opened into a pane of its own: the chat's bar is not the focused one and
    // draws no strip, and the document's pane draws a title bar instead. Focusing it is the click a
    // person makes on a document's pane.
    seedLayout([['a'], ['file:path=README.md']])
    renderRoute('/?session=a')
    await waitFor(() => expect(document.querySelector('[data-testid="doc-pane-title"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-testid="file-pane"]')!)
    await waitFor(() => expect(document.querySelector('[data-testid="doc-pane-title"]')?.closest('[data-doc-pane-active="true"]')).not.toBeNull())

    const buttons = document.querySelectorAll('[data-close-all-tabs]')
    expect(buttons).toHaveLength(1)
    expect(buttons[0].closest('[data-testid="doc-pane-title"]')).not.toBeNull()

    await pressCloseAll()
    await waitFor(() => expect(sessionPanes()).toHaveLength(0))
    expect(document.querySelector('[data-testid="doc-pane-title"]')).toBeNull()
    expect(screen.getByTestId('route-location').textContent).toBe('/')
    expect(stored(SPLIT_LAYOUT_STORAGE_KEY).root).toBeNull()
  })

  it('asks the open-chats list to clear itself, which is what empties hundredfold-chat-tabs', async () => {
    // The list the page reads is mocked here, so this pins the call; use-chat-tabs.test.ts pins that
    // the call empties the stored key. Removing either half leaves a reload that still has tabs.
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    seedWorkingSet()
    renderRoute()
    await waitFor(() => expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(4))

    await pressCloseAll()
    expect(chatTabsMock.closeAllTabs).toHaveBeenCalledTimes(1)
  })
})
