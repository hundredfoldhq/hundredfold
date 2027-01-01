import "@/test/preload-menus"
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogFor, runCommand, type CommandId } from '@/lib/commands'
import { listAvailableCommands } from '@/lib/commands/registry'
import { resetCommandPressMemory } from '@/lib/commands/dispatcher'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import { SPLIT_LAYOUT_STORAGE_KEY } from '../layout/split-layout-storage'
import { closedTabs } from '../layout/closed-tabs'
import { apiMocks, chatTabsMock, gateway, renderRoute, sessionIds, sidebarSwitcher } from './multi-pane-page-harness'

/**
 * The tab and pane commands the chat page registers (close all, close others, split right, focus pane left and
 * right, toggle sidebar, switch gateway), run as the palette runs them (`runCommand`) and as their keys do, on the
 * real layouts: two panes, several tabs, pinned tabs, a lone tab, and the empty workspace.
 */

interface SeedGroup { tabs: string[]; active?: string }

/** The pane tree a reload restores: one group per entry (side by side), the `focused` one in front. */
function seedLayout(groups: SeedGroup[], { focused = 0, pinned = [] as string[] } = {}) {
  const children = groups.map(({ tabs, active }, index) => ({ type: 'group', id: `g${index + 1}`, tabs, activeTab: active ?? tabs[0] }))
  const root = children.length === 1
    ? children[0]
    : { type: 'split', id: 's1', direction: 'row', children, sizes: children.map(() => 1 / children.length) }
  const front = groups[focused].active ?? groups[focused].tabs[0]
  const focusHistory = [...groups.flatMap((group) => group.tabs.filter((id) => id !== front)), front]
  localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, JSON.stringify({
    version: 1, auto: false, focusedGroupId: `g${focused + 1}`, focusHistory, nextId: 9, root, pinned,
  }))
  // The working set is the chat each pane is on, which is what the layout restores from.
  const shown = groups.map(({ tabs, active }) => active ?? tabs[0])
  localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: shown, focusedId: shown[focused], focusHistory: shown }))
}

interface StoredGroup { id: string; tabs: string[]; activeTab: string }
interface Stored { root: (StoredGroup & { type: 'group' }) | { type: 'split'; children: StoredGroup[] } | null; focusedGroupId: string | null; pinned: string[] }
const stored = (): Stored => JSON.parse(localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY) ?? 'null') as Stored
const groupsStored = (): StoredGroup[] => {
  const { root } = stored()
  if (!root) return []
  return root.type === 'group' ? [root] : root.children
}
const tabsStored = () => groupsStored().map((group) => group.tabs)
const route = () => screen.getByTestId('route-location').textContent
const emptyScreen = () => document.querySelector('[data-empty-workspace]')
const available = () => listAvailableCommands().map((command) => command.meta.id)
const run = (id: CommandId) => { let ran = false; act(() => { ran = runCommand(id) }); return ran }
/** The panes drawn and the page quiet: the composer takes focus a frame after a chat opens, and a layout hydrates after the first render. */
async function panesShown(count: number) {
  await waitFor(() => expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(count))
  await settle()
}
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 80)))

const composerIn = (key: string) => document.querySelector<HTMLElement>(`[data-chat-grid-pane="${key}"] [data-chat-textarea]`)
const focusedIn = (key: string) => composerIn(key) !== null && document.activeElement === composerIn(key)

/** What a palette does after a command ran: it hands focus back to the composer it took it from, which pulls the layout's focus back to that pane. */
function paletteReturnsFocusTo(composer: HTMLElement, afterMs = 40) {
  setTimeout(() => composer.focus(), afterMs)
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height })
}

function asDesktopApp() {
  window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'linux' } as HundredfoldNativeBridge
}

describe('the tab and pane commands of the chat page', () => {
  beforeEach(() => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    // jsdom measures everything at 0x0: the grid is a window's size, and a pane is as big as it was placed.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = Number.parseFloat(this.style.width) || 1200
      const height = Number.parseFloat(this.style.height) || 800
      return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect
    })
    resetCommandPressMemory()
    sidebarSwitcher.on = false
    closedTabs.clear()
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    // The layout is what these tests seed; the open-chats list is the phone's, and a close-all empties it in the app.
    chatTabsMock.tabs = []
    chatTabsMock.closeAllTabs.mockClear()
    setViewport(1600, 1000)
  })
  afterEach(() => {
    delete window.__HUNDREDFOLD_NATIVE__
    vi.restoreAllMocks()
  })

  describe('close-all-tabs', () => {
    it('closes every unpinned tab of every pane, keeps the pinned ones, and the route follows what is left', async () => {
      seedLayout([{ tabs: ['a', 'b'] }, { tabs: ['c', 'd'] }], { focused: 0, pinned: ['c'] })
      renderRoute('/?session=a')
      await panesShown(2)

      expect(run('close-all-tabs')).toBe(true)

      await waitFor(() => expect(tabsStored()).toEqual([['c']]))
      await waitFor(() => expect(route()).toBe('/?session=c'))
      expect(emptyScreen()).toBeNull()
    })

    it('with nothing pinned lands in the empty workspace, as closing the last tab by hand does, and the newest closed tab comes back first', async () => {
      asDesktopApp()
      seedLayout([{ tabs: ['a', 'b'] }, { tabs: ['c'] }], { focused: 0 })
      renderRoute('/?session=a')
      await panesShown(2)

      expect(run('close-all-tabs')).toBe(true)

      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(route()).toBe('/')
      expect(stored().root).toBeNull()
      // The tab that was in front is the most recent closed one.
      expect(closedTabs.snapshot().at(-1)).toBe('a')
      expect(closedTabs.snapshot().slice().sort()).toEqual(['a', 'b', 'c'])

      expect(run('reopen-tab')).toBe(true)
      await waitFor(() => expect(emptyScreen()).toBeNull())
      await waitFor(() => expect(route()).toBe('/?session=a'))
      expect(tabsStored().flat()).toEqual(['a'])
      expect(closedTabs.snapshot().slice().sort()).toEqual(['b', 'c'])

      // And the next reopen brings back the one before it.
      expect(run('reopen-tab')).toBe(true)
      await waitFor(() => expect(tabsStored().flat()).toHaveLength(2))
    })

    it('is Mod+K Mod+W in the desktop app, and is not offered on the empty workspace', async () => {
      asDesktopApp()
      seedLayout([{ tabs: ['a', 'b'] }])
      renderRoute('/?session=a')
      await panesShown(1)
      expect(available()).toContain('close-all-tabs')

      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
      fireEvent.keyDown(window, { key: 'w', ctrlKey: true })

      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(available()).not.toContain('close-all-tabs')
      expect(run('close-all-tabs')).toBe(false)
    })

    it('works on a phone, from the palette, and leaves the chat list', async () => {
      setViewport(390, 844)
      seedLayout([{ tabs: ['a', 'c'] }])
      renderRoute('/')
      await waitFor(() => expect(available()).toContain('close-all-tabs'))

      expect(run('close-all-tabs')).toBe(true)

      await waitFor(() => expect(stored().root).toBeNull())
      expect(emptyScreen()).toBeNull()
    })
  })

  describe('close-other-tabs', () => {
    it('closes every unpinned tab but the one in front, across panes, and keeps pinned tabs wherever they are', async () => {
      seedLayout([{ tabs: ['a', 'b', 'c'], active: 'b' }, { tabs: ['d', 'e'] }], { focused: 0, pinned: ['e'] })
      sessionIds.push('e')
      renderRoute('/?session=b')
      await panesShown(2)

      expect(run('close-other-tabs')).toBe(true)

      await waitFor(() => expect(tabsStored()).toEqual([['b'], ['e']]))
      expect(stored().focusedGroupId).toBe('g1')
      expect(route()).toBe('/?session=b')
      // What closed can be reopened, newest first.
      expect(closedTabs.snapshot().slice().sort()).toEqual(['a', 'c', 'd'])
    })

    it('closes a pane that has no pinned tab, and moves the route to the chat in front when the focused pane had another', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b', 'c'], active: 'c' }], { focused: 1 })
      renderRoute('/?session=c')
      await panesShown(2)

      expect(run('close-other-tabs')).toBe(true)

      await waitFor(() => expect(tabsStored()).toEqual([['c']]))
      expect(route()).toBe('/?session=c')
      expect(emptyScreen()).toBeNull()
    })

    it('is not offered with one tab, or with only pinned tabs besides the one in front', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], { focused: 0, pinned: ['b'] })
      renderRoute('/?session=a')
      await panesShown(2)

      expect(available()).not.toContain('close-other-tabs')
      expect(run('close-other-tabs')).toBe(false)
      expect(tabsStored()).toEqual([['a'], ['b']])
    })
  })

  describe('split-right', () => {
    it('splits a pane with several tabs as the layout menu does: the shown tab goes to a new pane on the right, which takes focus', async () => {
      seedLayout([{ tabs: ['a', 'b'] }])
      renderRoute('/?session=a')
      await panesShown(1)

      expect(run('split-right')).toBe(true)

      await waitFor(() => expect(tabsStored()).toEqual([['b'], ['a']]))
      expect(stored().focusedGroupId).toBe(groupsStored()[1].id)
      await waitFor(() => expect(route()).toBe('/?session=a'))
    })

    it('splits a lone tab with a new chat in the new pane on the right', async () => {
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/?session=a')
      await panesShown(1)

      expect(run('split-right')).toBe(true)

      await waitFor(() => expect(tabsStored()).toHaveLength(2))
      const [left, right] = tabsStored()
      expect(left).toEqual(['a'])
      expect(right).toHaveLength(1)
      expect(right[0]).toMatch(/^new:/)
      expect(stored().focusedGroupId).toBe(groupsStored()[1].id)
      await waitFor(() => expect(document.querySelector('[data-chat-pane-session="new"]')).not.toBeNull())
    })

    it('puts the keyboard in the new pane\'s composer, from the palette as from the key', async () => {
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/?session=a')
      await panesShown(1)
      const old = composerIn('a')!
      act(() => old.focus())

      run('split-right')
      paletteReturnsFocusTo(old)

      await waitFor(() => expect(tabsStored()).toHaveLength(2))
      const created = tabsStored()[1][0]
      await waitFor(() => expect(focusedIn(created)).toBe(true))
      await settle()
      expect(focusedIn(created)).toBe(true)
      expect(stored().focusedGroupId).toBe(groupsStored()[1].id)
    })

    it('is Mod+\\', async () => {
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/?session=a')
      await panesShown(1)

      fireEvent.keyDown(window, { key: '\\', ctrlKey: true })

      await waitFor(() => expect(tabsStored()).toHaveLength(2))
    })

    it('does nothing where the window has no room for another pane', async () => {
      setViewport(700, 700)
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/?session=a')
      await panesShown(1)
      // The grid is as narrow as the window: two panes of the minimum width do not fit across it.
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
        return { x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 600, width: 500, height: 600, toJSON: () => ({}) } as DOMRect
      })

      run('split-right')
      await settle()

      expect(tabsStored()).toEqual([['a']])
    })

    it('is hidden on the empty workspace and on a phone', async () => {
      seedLayout([{ tabs: ['a'] }])
      const view = renderRoute('/?session=a')
      await panesShown(1)
      expect(available()).toContain('split-right')
      run('close-all-tabs')
      await waitFor(() => expect(emptyScreen()).not.toBeNull())
      expect(available()).not.toContain('split-right')
      expect(available()).not.toContain('focus-pane-left')
      view.unmount()

      localStorage.clear()
      setViewport(390, 844)
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }])
      renderRoute('/?session=a')
      await waitFor(() => expect(available()).toContain('close-all-tabs'))
      for (const id of ['split-right', 'focus-pane-left', 'focus-pane-right'] as const) expect(available()).not.toContain(id)
    })
  })

  describe('focus-pane-left and focus-pane-right', () => {
    const focused = () => stored().focusedGroupId

    it('move focus to the neighbouring pane by where the panes are drawn, and do nothing at the edge', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }, { tabs: ['c'] }], { focused: 0 })
      renderRoute('/?session=a')
      await panesShown(3)
      await settle()

      run('focus-pane-left')
      await settle()
      expect(focused()).toBe('g1')

      run('focus-pane-right')
      await waitFor(() => expect(focused()).toBe('g2'))
      await waitFor(() => expect(route()).toBe('/?session=b'))
      run('focus-pane-right')
      await waitFor(() => expect(focused()).toBe('g3'))
      await waitFor(() => expect(route()).toBe('/?session=c'))
      run('focus-pane-right')
      await settle()
      expect(focused()).toBe('g3')
      expect(route()).toBe('/?session=c')

      run('focus-pane-left')
      await waitFor(() => expect(focused()).toBe('g2'))
    })

    it('take the keyboard to the new pane\'s composer too, even when a palette hands focus back to the old one afterwards', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }, { tabs: ['c'] }], { focused: 0 })
      renderRoute('/?session=a')
      await panesShown(3)
      const old = composerIn('a')!
      act(() => old.focus())

      run('focus-pane-right')
      paletteReturnsFocusTo(old)
      await waitFor(() => expect(focusedIn('b')).toBe(true))
      await settle()
      expect(focusedIn('b')).toBe(true)
      expect(focused()).toBe('g2')
      expect(route()).toBe('/?session=b')

      // And a second move from there goes on to the third pane, not back to the first.
      run('focus-pane-right')
      paletteReturnsFocusTo(composerIn('b')!)
      await waitFor(() => expect(focusedIn('c')).toBe(true))
      await settle()
      expect(focused()).toBe('g3')
      expect(route()).toBe('/?session=c')

      run('focus-pane-left')
      await waitFor(() => expect(focusedIn('b')).toBe(true))
    })

    // The palette's hand-back and the command taking the focus again, before the router has moved: one batch, as on a busy page.
    it('keep the address on the new pane when focus is taken back before the address had moved off it', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }, { tabs: ['todos:'] }], { focused: 0 })
      renderRoute('/?session=a')
      await panesShown(2)
      await settle()
      act(() => composerIn('a')!.focus())
      await waitFor(() => expect(route()).toBe('/?session=a'))
      // The command's looks for the composer are run by hand, so that one falls between the hand-back and the router.
      const looks: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((look) => looks.push(look))
      const lookAgain = () => { for (const look of looks.splice(0)) look(performance.now()) }

      run('focus-pane-right')
      await waitFor(() => expect(route()).toBe('/?session=b'))
      act(lookAgain)
      expect(focusedIn('b')).toBe(true)
      act(() => {
        composerIn('a')!.focus()
        lookAgain()
      })
      await settle()
      expect(focused()).toBe('g2')
      expect(route()).toBe('/?session=b')

      // Nothing is left marked as on its way: the address still follows focus to a tab that has one of its own.
      fireEvent.click(document.querySelector('[data-chat-grid-pane="todos:"]')!)
      await waitFor(() => expect(route()).toBe('/todos'))
    })

    it('hold the keyboard for some frames, however long the page took to draw the pane', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], { focused: 0 })
      renderRoute('/?session=a')
      await panesShown(2)
      await settle()
      act(() => composerIn('a')!.focus())
      await waitFor(() => expect(route()).toBe('/?session=a'))
      const looks: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((look) => looks.push(look))
      const lookAgain = () => { for (const look of looks.splice(0)) look(performance.now()) }

      run('focus-pane-right')
      await waitFor(() => expect(route()).toBe('/?session=b'))
      // A busy machine: by the first look, far more time has passed than the command waits.
      const now = performance.now.bind(performance)
      vi.spyOn(performance, 'now').mockImplementation(() => now() + 5_000)
      act(lookAgain)
      expect(focusedIn('b')).toBe(true)
      act(() => composerIn('a')!.focus())
      act(lookAgain)
      await settle()

      expect(focusedIn('b')).toBe(true)
      expect(focused()).toBe('g2')
      expect(route()).toBe('/?session=b')
    })

    it.each([
      ['press', (tab: Element) => fireEvent.pointerDown(tab)],
      ['type', () => fireEvent.keyDown(window, { key: 'Enter' })],
      ['click with no press before it, as a screen reader does', () => {}],
    ])('leave a chat alone that the reader picks next, when they %s', async (_how, input) => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b', 'c'], active: 'b' }], { focused: 0 })
      renderRoute('/?session=a')
      await panesShown(2)
      await settle()
      act(() => composerIn('a')!.focus())
      await waitFor(() => expect(route()).toBe('/?session=a'))
      const looks: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((look) => looks.push(look))
      const lookAgain = () => { for (const look of looks.splice(0)) look(performance.now()) }

      run('focus-pane-right')
      await waitFor(() => expect(route()).toBe('/?session=b'))
      act(lookAgain)
      // The pick, with the keyboard left nowhere (as a button press leaves it in WebKit), and a look before the router moves.
      const tab = document.querySelector('[data-pane-tab-id="c"]')!
      act(() => {
        input(tab)
        fireEvent.click(tab)
        ;(document.activeElement as HTMLElement).blur()
        lookAgain()
      })
      await settle()

      expect(route()).toBe('/?session=c')
    })

    it('are Mod+K Mod+Left and Mod+K Mod+Right', async () => {
      seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], { focused: 0 })
      renderRoute('/?session=a')
      await panesShown(2)
      await settle()

      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
      fireEvent.keyDown(window, { key: 'ArrowRight', ctrlKey: true })
      await waitFor(() => expect(focused()).toBe('g2'))

      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
      fireEvent.keyDown(window, { key: 'ArrowLeft', ctrlKey: true })
      await waitFor(() => expect(focused()).toBe('g1'))
    })

    it('are not offered with a single pane', async () => {
      seedLayout([{ tabs: ['a', 'b'] }])
      renderRoute('/?session=a')
      await waitFor(() => expect(available()).toContain('split-right'))
      expect(available()).not.toContain('focus-pane-left')
      expect(available()).not.toContain('focus-pane-right')
    })
  })

  describe('toggle-sidebar', () => {
    const column = () => document.querySelector('[data-chat-list-column]')?.getAttribute('data-chat-list-column')

    it('folds and shows the chat list from the palette and from Mod+B and Mod+Alt+S, through the one registration', async () => {
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/?session=a')
      await waitFor(() => expect(column()).toBe('open'))

      expect(run('toggle-sidebar')).toBe(true)
      await waitFor(() => expect(column()).toBe('closed'))
      fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
      await waitFor(() => expect(column()).toBe('open'))
      fireEvent.keyDown(window, { key: 's', ctrlKey: true, altKey: true })
      await waitFor(() => expect(column()).toBe('closed'))
    })
  })

  describe('switch-gateway', () => {
    it('does not exist in a browser', async () => {
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/?session=a')
      await waitFor(() => expect(available()).toContain('toggle-sidebar'))
      expect(available()).not.toContain('switch-gateway')
      expect(run('switch-gateway')).toBe(false)
    })

    const column = () => document.querySelector('[data-chat-list-column]')?.getAttribute('data-chat-list-column')

    it('opens the sidebar\'s own switcher menu, focused for the keyboard, which Escape closes', async () => {
      asDesktopApp()
      sidebarSwitcher.on = true
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/?session=a')
      await waitFor(() => expect(available()).toContain('switch-gateway'))
      // The composer takes focus a frame after a chat opens, which would close a menu opened before it.
      await settle()
      expect(screen.queryByRole('menu')).toBeNull()

      run('switch-gateway')

      const menu = await screen.findByRole('menu')
      expect(await screen.findByText('Team gateway')).toBeTruthy()
      await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true))
      fireEvent.keyDown(menu, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    })

    it('shows the folded chat list first, and opens the switcher once it is there', async () => {
      asDesktopApp()
      sidebarSwitcher.on = true
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/?session=a')
      await waitFor(() => expect(available()).toContain('switch-gateway'))
      run('toggle-sidebar')
      await waitFor(() => expect(column()).toBe('closed'))

      // jsdom has no inert column or width easing, so this holds the end state; the timing against a folded list is checked live.
      run('switch-gateway')

      await waitFor(() => expect(column()).toBe('open'))
      expect(await screen.findByRole('menu', {}, { timeout: 2000 })).toBeTruthy()
      expect(screen.getByText('Team gateway')).toBeTruthy()
    })

    it('is not offered on a phone', async () => {
      asDesktopApp()
      setViewport(390, 844)
      seedLayout([{ tabs: ['a'] }])
      renderRoute('/')
      await waitFor(() => expect(available()).toContain('close-all-tabs'))
      expect(available()).not.toContain('switch-gateway')
    })
  })

  describe('registers once, appears everywhere', () => {
    /** The four verbs belong to the palette's own overlay (components/global-search.tsx), which the page harness does not mount. */
    const PALETTE_VERBS: CommandId[] = ['todo-assign', 'todo-move', 'todo-new', 'cron-run']
    /** Registered by the Todos board while it is on screen (routes/todos/archive-done), which this page harness does not mount. */
    const BOARD_COMMANDS: CommandId[] = ['todo-archive-done']
    // Open Memory is registered only where memory is on (components/app-commands.tsx).
    beforeEach(() => { apiMocks.getFeatures.mockResolvedValue({ notesEnabled: false, memoryEnabled: true }) })
    afterEach(() => { apiMocks.getFeatures.mockResolvedValue({ notesEnabled: false }) })

    it.each([['the desktop app', true], ['a browser', false]] as const)('with the chat page mounted in %s, every catalog command on that host has a live handler', async (_host, desktop) => {
      if (desktop) asDesktopApp()
      seedLayout([{ tabs: ['a', 'b'] }, { tabs: ['c'] }], { focused: 0 })
      renderRoute('/?session=a')
      await panesShown(2)
      // Open the shortcut card, so the one command that is only live while it is open is.
      run('keyboard-shortcuts')
      await settle()

      const live = new Set(available())
      const missing = catalogFor(desktop ? 'desktop' : 'web').map((meta) => meta.id).filter((id) => !live.has(id) && !PALETTE_VERBS.includes(id) && !BOARD_COMMANDS.includes(id))
      expect(missing).toEqual([])
    })
  })
})
