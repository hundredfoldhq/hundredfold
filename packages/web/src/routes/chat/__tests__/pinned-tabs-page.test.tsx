import "@/test/preload-menus"
import { tabButton } from '../layout/__tests__/pane-tab-cell'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { runCommand } from '@/lib/commands'
import { SPLIT_LAYOUT_STORAGE_KEY } from '../layout/split-layout-storage'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { apiMocks, chatTabsMock, gateway, openChatBeside, renderRoute, seededChatTabs, sessionIds } from './multi-pane-page-harness'
import { tabPath } from '@/components/shell/tabs/registry'
import { newChatTabId } from '../layout/tab-kind'

vi.mock('@/routes/todos/task-page/task-page', () => ({ TaskView: ({ todoId }: { todoId: string }) => <div data-testid="todo-view">{todoId}</div> }))

// Cmd+W is the desktop app's key (a browser keeps it), so the press is made as the app: the shell's bridge is there for it only.
function cmdW() {
  window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'macos' } as HundredfoldNativeBridge
  fireEvent.keyDown(window, { key: 'w', metaKey: true })
  delete window.__HUNDREDFOLD_NATIVE__
}

interface SeedGroup { tabs: string[]; activeTab?: string }

/** The pane tree a reload restores: one group per entry, the first focused, with `pinned` pinned. */
function seedLayout(groups: SeedGroup[], pinned: string[]) {
  const children = groups.map(({ tabs, activeTab }, index) => ({ type: 'group', id: `g${index + 1}`, tabs, activeTab: activeTab ?? tabs[0] }))
  const root = children.length === 1
    ? children[0]
    : { type: 'split', id: 's1', direction: 'row', children, sizes: children.map(() => 1 / children.length) }
  localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, JSON.stringify({
    version: 1, auto: false, focusedGroupId: 'g1', focusHistory: groups.flatMap((g) => g.tabs), nextId: 9, root, pinned,
  }))
}

function storedLayout(): { root: unknown; pinned: string[] } {
  return JSON.parse(localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY) ?? '{}')
}

const panes = () => [...document.querySelectorAll('[data-chat-pane-session]:not([data-chat-pane-session="new"])')].map((node) => node.getAttribute('data-chat-pane-session'))

async function pressCloseAll() {
  await new Promise((resolve) => setTimeout(resolve, 60))
  // The palette's command, as the palette runs it.
  act(() => { expect(runCommand('close-all-tabs')).toBe(true) })
}

const strip = () => document.querySelector<HTMLElement>('[data-testid="pane-tab-strip"]')!
const tabIds = () => [...strip().querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute('data-pane-tab-id'))

describe('pinned tabs on the chat page', () => {
  beforeEach(() => {
    // Cmd+W below is the Mac's key; the Windows and Linux mapping is in desktop-tab-shortcuts-page.test.tsx.
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    chatTabsMock.closeAllTabs.mockClear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
  })

  it('close all keeps a pinned chat, tells the open-chats list to keep it, and follows the route to it', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }, { tabs: ['c'] }], ['b'])
    renderRoute('/?session=a')
    await waitFor(() => expect(panes()).toEqual(['a', 'b', 'c']))

    await pressCloseAll()

    await waitFor(() => expect(panes()).toEqual(['b']))
    expect(chatTabsMock.closeAllTabs).toHaveBeenCalledWith(['b'])
    expect(screen.getByTestId('route-location').textContent).toBe('/?session=b')
    expect(storedLayout().pinned).toEqual(['b'])
  })

  it('close all leaves the route alone when its chat is the pinned one', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], ['a'])
    renderRoute('/?session=a')
    await waitFor(() => expect(panes()).toEqual(['a', 'b']))

    await pressCloseAll()

    await waitFor(() => expect(panes()).toEqual(['a']))
    expect(screen.getByTestId('route-location').textContent).toBe('/?session=a')
  })

  it('offers no close all when every open tab is pinned', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], ['a', 'b'])
    chatTabsMock.tabs = seededChatTabs().filter((tab) => ['a', 'b'].includes(tab.sessionId))
    renderRoute('/?session=a')
    await waitFor(() => expect(panes()).toEqual(['a', 'b']))
    await new Promise((resolve) => setTimeout(resolve, 60))
    let ran = true
    act(() => { ran = runCommand('close-all-tabs') })
    expect(ran).toBe(false)
  })

  it('draws no header close button on any pane, and closes an unpinned tab from its own X', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], ['a'])
    renderRoute('/?session=a')
    await waitFor(() => expect(panes()).toEqual(['a', 'b']))
    const headerCloseOf = (id: string) => document.querySelector(`[data-chat-pane-session="${id}"] [data-testid="chat-pane-title-actions"] button[aria-label^="Close "]`)
    const paneOf = (id: string) => document.querySelector<HTMLElement>(`[data-chat-pane-session="${id}"]`)!
    expect(headerCloseOf('a')).toBeNull()
    expect(headerCloseOf('b')).toBeNull()
    expect(paneOf('b').querySelector('[aria-label="Close tab Title b"]')).not.toBeNull()
    expect(paneOf('a').querySelector('[data-pane-tab-unpin]')).not.toBeNull()
    expect(paneOf('a').querySelector('[aria-label^="Close tab "]')).toBeNull()
  })

  it('draws no header close button for chat, new chat or document tabs, and each unpinned tab keeps its own', async () => {
    const fresh = newChatTabId({ serial: 1, employee: null })
    const doc = 'todo:ACM-1'
    seedLayout([{ tabs: ['a', fresh, doc], activeTab: 'a' }], [])
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', fresh, doc]))
    const headerClose = () => document.querySelector('[data-testid="chat-pane-title-actions"] button[aria-label^="Close "]')
    expect(headerClose()).toBeNull()

    for (const id of [fresh, doc, 'a']) {
      fireEvent.click(document.querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)!)
      await waitFor(() => expect(document.querySelector(`[data-pane-tab-id="${id}"]`)?.getAttribute('aria-selected')).toBe('true'))
      expect(headerClose()).toBeNull()
    }
    expect(document.querySelectorAll('[data-testid="pane-tab-strip"] [aria-label^="Close tab "]')).toHaveLength(3)
  })

  it('keeps the close control on the tabless Open chat picker pane', async () => {
    seedLayout([{ tabs: ['a'] }], [])
    renderRoute('/?session=a')
    await waitFor(() => expect(panes()).toEqual(['a']))
    await openChatBeside()
    await waitFor(() => expect(document.querySelectorAll('[data-chat-grid-pane]')).toHaveLength(2))
    const picker = document.querySelector<HTMLElement>('[data-testid="session-picker-search"]')!.closest<HTMLElement>('[data-chat-grid-pane]')!

    fireEvent.click(within(picker).getByRole('button', { name: 'Close Open chat' }))

    await waitFor(() => expect(document.querySelectorAll('[data-chat-grid-pane]')).toHaveLength(1))
  })

  it('pins a lone chat from its strip\'s menu, and unpins it again', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], [])
    renderRoute('/?session=a')
    await waitFor(() => expect(panes()).toEqual(['a', 'b']))
    const tab = () => document.querySelector<HTMLElement>('[data-chat-pane-session="b"] [data-pane-tab-id="b"]')!

    fireEvent.contextMenu(tab(), { clientX: 20, clientY: 20 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pin tab' }))
    await waitFor(() => expect(storedLayout().pinned).toEqual(['b']))

    fireEvent.contextMenu(tab(), { clientX: 20, clientY: 20 })
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Rename', 'Unpin tab'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin tab' }))
    await waitFor(() => expect(storedLayout().pinned).toEqual([]))
  })

  it('Cmd+W on a pinned tab selects the next tab, and the next press closes that one', async () => {
    seedLayout([{ tabs: ['a', 'b', 'c'], activeTab: 'a' }], ['a'])
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b', 'c']))
    const selected = (id: string) => strip().querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)!.getAttribute('aria-selected')

    cmdW()
    await waitFor(() => expect(selected('b')).toBe('true'))
    expect(tabIds()).toEqual(['a', 'b', 'c'])
    expect(storedLayout().pinned).toEqual(['a'])

    cmdW()
    await waitFor(() => expect(tabIds()).toEqual(['a', 'c']))
    expect(storedLayout().pinned).toEqual(['a'])
  })

  it('Cmd+W on a pinned tab whose next tab is pinned too selects it, and its own press selects the one after', async () => {
    seedLayout([{ tabs: ['a', 'b', 'c'], activeTab: 'a' }], ['a', 'b'])
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b', 'c']))
    const selected = (id: string) => strip().querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)!.getAttribute('aria-selected')

    cmdW()
    await waitFor(() => expect(selected('b')).toBe('true'))
    cmdW()
    await waitFor(() => expect(selected('c')).toBe('true'))
    expect(tabIds()).toEqual(['a', 'b', 'c'])
  })

  it('Cmd+W on the last tab of a pane, when it is pinned, selects the one before it', async () => {
    seedLayout([{ tabs: ['a', 'b'], activeTab: 'a' }], ['a', 'b'])
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))
    const tab = (id: string) => strip().querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)!
    fireEvent.click(tab('b'))
    await waitFor(() => expect(tab('b').getAttribute('aria-selected')).toBe('true'))

    cmdW()
    await waitFor(() => expect(tab('a').getAttribute('aria-selected')).toBe('true'))
    expect(tabIds()).toEqual(['a', 'b'])
  })

  it('Cmd+W leaves the only tab of a pane alone when it is pinned', async () => {
    seedLayout([{ tabs: ['a'] }], ['a'])
    renderRoute('/?session=a')
    await waitFor(() => expect(document.querySelector('[data-chat-textarea]')).not.toBeNull())

    cmdW()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(document.querySelector('[data-chat-textarea]')).not.toBeNull()
    expect(JSON.stringify(storedLayout().root)).toContain('"tabs":["a"]')
    expect(storedLayout().pinned).toEqual(['a'])
  })

  it('Cmd+W closes an unpinned shown tab at once', async () => {
    seedLayout([{ tabs: ['a', 'b'], activeTab: 'a' }], ['a'])
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))
    const tabB = () => strip().querySelector<HTMLElement>('[data-pane-tab-id="b"]')!
    fireEvent.click(tabB())
    await waitFor(() => expect(tabB().getAttribute('aria-selected')).toBe('true'))

    cmdW()
    await waitFor(() => expect(tabIds()).toEqual(['a']))
  })

  it('Cmd+W closes a lone tab in its own pane beside another, unless it is pinned', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], ['a'])
    renderRoute('/?session=a')
    await waitFor(() => expect(panes()).toEqual(['a', 'b']))

    cmdW()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(panes()).toEqual(['a', 'b'])

    fireEvent.click(document.querySelector('[data-chat-pane-session="b"] [data-pane-tab-id="b"]')!)
    await waitFor(() => expect(document.querySelector('[data-chat-pane-session="b"]')).not.toBeNull())
    cmdW()
    await waitFor(() => expect(panes()).toEqual(['a']))
    expect(storedLayout().pinned).toEqual(['a'])
  })

  describe('a single group\'s pane header', () => {
    /** What the pane's header is made of: its strip and title bar classes, and how many of each there are. */
    const headerOf = () => ({
      strips: document.querySelectorAll('[data-testid="pane-tab-strip"]').length,
      bars: document.querySelectorAll('[data-testid="chat-pane-title-bar"]').length,
      barClass: document.querySelector('[data-testid="chat-pane-title-bar"]')?.className,
      stripClass: document.querySelector('[data-testid="pane-tab-strip"]')?.className,
      floating: document.querySelector('[data-chat-desktop-title], [data-chat-top-scrim]') !== null,
    })

    it('is the same with one tab, two tabs, and back to one', async () => {
      seedLayout([{ tabs: ['a'] }], [])
      const lone = renderRoute('/?session=a')
      await waitFor(() => expect(panes()).toEqual(['a']))
      await waitFor(() => expect(headerOf().strips).toBe(1))
      const one = headerOf()
      expect(one).toMatchObject({ strips: 1, bars: 1, floating: false })
      lone.unmount()

      seedLayout([{ tabs: ['a', 'b'], activeTab: 'a' }], [])
      renderRoute('/?session=a')
      await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))
      expect(headerOf()).toEqual(one)

      fireEvent.click(tabButton('Close tab Title b'))
      await waitFor(() => expect(tabIds()).toEqual(['a']))
      expect(headerOf()).toEqual(one)
    })

    it('closes its lone tab from the strip and leaves the route, as close all does', async () => {
      seedLayout([{ tabs: ['a'] }], [])
      renderRoute('/?session=a')
      await waitFor(() => expect(tabIds()).toEqual(['a']))
      await new Promise((resolve) => setTimeout(resolve, 150))

      fireEvent.click(tabButton('Close tab Title a'))

      await waitFor(() => expect(panes()).toEqual([]))
      expect(screen.getByTestId('route-location').textContent).toBe('/')
      expect(storedLayout().root).toBeNull()
    })

    it('lets Cmd+W close its lone tab while the Open chat picker is beside it', async () => {
      seedLayout([{ tabs: ['a'] }], [])
      renderRoute('/?session=a')
      await waitFor(() => expect(panes()).toEqual(['a']))
      await openChatBeside()
      await waitFor(() => expect(document.querySelectorAll('[data-chat-grid-pane]')).toHaveLength(2))
      expect(headerOf().strips).toBe(1)
      // The picker's search box takes focus; shortcuts are off while typing in it.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()

      cmdW()

      await waitFor(() => expect(panes()).toEqual([]))
      expect(storedLayout().root).toBeNull()
    })
  })

  describe('closing the route\'s last chat beside a standalone tab', () => {
    // The layout then holds the standalone tab alone, which the route (naming a chat) cannot show over:
    // the address becomes the standalone tab's own, and what is left is that tab, not a chat that is gone.
    const settled = () => new Promise((resolve) => setTimeout(resolve, 80))
    const chatPaneOf = (id: string) => document.querySelector(`[data-chat-pane-session="${id}"]`)

    it.each([['the Todos tab', 'todos:'], ['a pinned Todo', 'todo:ACM-1']])('leaves the route when its chat is closed from the strip, beside %s', async (_name, standalone) => {
      seedLayout([{ tabs: [standalone, 'a'], activeTab: 'a' }], [standalone])
      renderRoute('/?session=a')
      await waitFor(() => expect(tabIds()).toEqual([standalone, 'a']))

      fireEvent.click(tabButton('Close tab Title a'))

      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe(tabPath(standalone, undefined)))
      await settled()
      expect(chatPaneOf('a')).toBeNull()
      expect(storedLayout().root).toMatchObject({ tabs: [standalone] })
      expect(storedLayout().pinned).toEqual([standalone])
    })

    it.each([['the Todos tab', 'todos:'], ['a pinned Todo', 'todo:ACM-1']])('leaves the route on Cmd+W, beside %s', async (_name, standalone) => {
      seedLayout([{ tabs: [standalone, 'a'], activeTab: 'a' }], [standalone])
      renderRoute('/?session=a')
      await waitFor(() => expect(tabIds()).toEqual([standalone, 'a']))

      cmdW()

      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe(tabPath(standalone, undefined)))
      await settled()
      expect(chatPaneOf('a')).toBeNull()
      expect(storedLayout().root).toMatchObject({ tabs: [standalone] })
    })

    it('leaves the route when the only chat pane is closed from its tab beside a pane of a pinned tab', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['todo:ACM-1'] }], ['todo:ACM-1'])
      renderRoute('/?session=a')
      await waitFor(() => expect(chatPaneOf('a')).not.toBeNull())
      await waitFor(() => expect(document.querySelector('[aria-label="Close tab Title a"]')).not.toBeNull())

      fireEvent.click(tabButton('Close tab Title a'))

      await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/todos/ACM-1'))
      await settled()
      expect(chatPaneOf('a')).toBeNull()
      expect(storedLayout().root).toMatchObject({ tabs: ['todo:ACM-1'] })
    })
  })
})
