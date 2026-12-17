import "@/test/preload-menus"
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { SPLIT_LAYOUT_STORAGE_KEY } from '../layout/split-layout-storage'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import { fileTabId } from '../layout/file-tab'
import { closedTabs } from '../layout/closed-tabs'
import { resetCommandPressMemory } from '@/lib/commands/dispatcher'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { apiMocks, chatTabsMock, emit, gateway, renderRoute, sessionIds } from './multi-pane-page-harness'

/**
 * MAR-734: in a split layout (several tabs on the left, two on the right) closing one right-hand tab, with
 * Ctrl/Cmd+W or its X, closes that tab and nothing else.
 */
interface SeedGroup { tabs: string[]; active?: string }

function seedLayout(groups: SeedGroup[], focused: number) {
  const children = groups.map(({ tabs, active }, index) => ({ type: 'group', id: `g${index + 1}`, tabs, activeTab: active ?? tabs[0] }))
  const root = { type: 'split', id: 's1', direction: 'row', children, sizes: children.map(() => 1 / children.length) }
  const front = groups[focused].active ?? groups[focused].tabs[0]
  const focusHistory = [...groups.flatMap((group) => group.tabs.filter((id) => id !== front)), front]
  localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, JSON.stringify({
    version: 1, auto: false, focusedGroupId: `g${focused + 1}`, focusHistory, nextId: 9, root, pinned: [],
  }))
  const shown = groups.map(({ tabs, active }) => active ?? tabs[0])
  localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: shown, focusedId: shown[focused], focusHistory: shown }))
}

interface StoredGroup { id: string; tabs: string[] }
const stored = (): StoredGroup[] => {
  const { root } = JSON.parse(localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY) ?? 'null') as { root: { type: string; children?: StoredGroup[] } & StoredGroup }
  return root.type === 'group' ? [root] : root.children ?? []
}
const tabsStored = () => stored().map((group) => group.tabs)
const settle = () => new Promise((resolve) => setTimeout(resolve, 120))
const panesShown = (count: number) => waitFor(() => expect(document.querySelectorAll('[data-chat-pane-session]')).toHaveLength(count))
const tabEl = (id: string) => document.querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)!

describe('closing one tab of a split layout (MAR-734)', () => {
  beforeEach(() => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = Number.parseFloat(this.style.width) || 1200
      const height = Number.parseFloat(this.style.height) || 800
      return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect
    })
    window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'linux' } as HundredfoldNativeBridge
    resetCommandPressMemory()
    closedTabs.clear()
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd', 'e')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = []
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1600 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 1000 })
  })
  afterEach(() => {
    delete window.__HUNDREDFOLD_NATIVE__
    vi.restoreAllMocks()
  })

  const layouts: ReadonlyArray<readonly [string, readonly SeedGroup[]]> = [
    ['two tabs in one right pane', [{ tabs: ['a', 'b', 'c'] }, { tabs: ['d', 'e'] }]],
    ['two single-tab right panes', [{ tabs: ['a', 'b', 'c'] }, { tabs: ['d'] }, { tabs: ['e'] }]],
    ['a chat and a document in the right pane', [{ tabs: ['a', 'b', 'c'] }, { tabs: ['d', 'todo:ACM-1'] }]],
    ['a document and a chat in the right pane', [{ tabs: ['a', 'b', 'c'] }, { tabs: ['todo:ACM-1', 'd'], active: 'd' }]],
    ['a chat and a file in the right pane', [{ tabs: ['a', 'b', 'c'] }, { tabs: ['d', fileTabId({ path: '/tmp/x.md', sessionId: null })] }]],
  ]

  describe.each(layouts)('%s', (_name, groups) => {
    const panes = groups.length
    const all = groups.flatMap((group) => group.tabs)

    it('Ctrl+W on the right-hand tab closes only that tab', async () => {
      seedLayout(groups.map((group) => ({ ...group })), panes - 1)
      renderRoute('/?session=' + (groups[panes - 1].active ?? groups[panes - 1].tabs[0]))
      await panesShown(panes)
      await settle()

      const closing = groups[panes - 1].active ?? groups[panes - 1].tabs[0]
      fireEvent.keyDown(window, { key: 'w', ctrlKey: true })
      await waitFor(() => expect(tabsStored().flat()).not.toContain(closing))
      await settle()
      expect(tabsStored().flat().sort()).toEqual(all.filter((id) => id !== closing).sort())
    })

    it('the X of a right-hand tab closes only that tab', async () => {
      seedLayout(groups.map((group) => ({ ...group })), 0)
      renderRoute('/?session=a')
      await panesShown(panes)
      await settle()

      const closing = groups[panes - 1].active ?? groups[panes - 1].tabs[0]
      fireEvent.click(tabEl(closing).closest('[data-pane-tab-cell]')!.querySelector('[aria-label^="Close tab"]')!)
      await waitFor(() => expect(tabsStored().flat()).not.toContain(closing))
      await settle()
      expect(tabsStored().flat().sort()).toEqual(all.filter((id) => id !== closing).sort())
    })
  })
  it('a chat the gateway archives takes the document beside it, as the next load would: only a user\'s close leaves it', async () => {
    seedLayout([{ tabs: ['a', 'b', 'c'] }, { tabs: ['d', 'todo:ACM-1'] }], 0)
    renderRoute('/?session=a')
    await panesShown(2)
    await settle()

    emit('session:archived', { sessionId: 'd' })
    await waitFor(() => expect(tabsStored().flat()).not.toContain('d'))
    await settle()
    expect(tabsStored()).toEqual([['a', 'b', 'c']])
  })

  it('the pane left alone by a close stays still: the open fade is latched off at mount, not read from the pane count', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['d'] }], 1)
    renderRoute('/?session=d')
    await panesShown(2)
    await settle()
    const survivor = document.querySelector<HTMLElement>('[data-chat-grid-pane="a"]')!
    expect(survivor.hasAttribute('data-pane-still')).toBe(true)

    const chatBefore = document.querySelector('[data-chat-pane-session="a"]')
    // The closed chat is never shown alone, not for one render, while the route catches up with the close.
    const shownAlone: string[] = []
    const watch = new MutationObserver(() => {
      const panes = [...document.querySelectorAll('[data-chat-pane-session]')].map((el) => el.getAttribute('data-chat-pane-session')!)
      if (panes.length === 1) shownAlone.push(panes[0])
    })
    watch.observe(document.body, { childList: true, subtree: true })
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true })
    await waitFor(() => expect(document.querySelector('[data-single-pane="true"]')).not.toBeNull())
    await settle()
    watch.disconnect()
    expect(shownAlone).not.toContain('d')
    expect(document.querySelector('[data-chat-pane-session="a"]')).toBe(chatBefore)
    expect(document.querySelector('[data-chat-grid-pane="a"]')).toBe(survivor)
    expect(survivor.hasAttribute('data-pane-still')).toBe(true)
  })
  const fileDoc = fileTabId({ path: '/tmp/x.md', sessionId: null })
  describe.each([
    ['Ctrl+W', 'a Todo (an address of its own)', 'todo:ACM-1'],
    ['the X', 'a Todo (an address of its own)', 'todo:ACM-1'],
    ['Ctrl+W', 'a file (no address of its own)', fileDoc],
    ['the X', 'a file (no address of its own)', fileDoc],
  ])('closing a pane\'s only chat with %s, beside %s', (how, _kind, doc) => {
    it('keeps the focus on that pane: a second Ctrl+W closes the document, and the other pane is untouched', async () => {
      seedLayout([{ tabs: ['a', 'b', 'c'] }, { tabs: ['d', doc] }], 1)
      renderRoute('/?session=d')
      await panesShown(2)
      await settle()

      if (how === 'Ctrl+W') fireEvent.keyDown(window, { key: 'w', ctrlKey: true })
      else fireEvent.click(tabEl('d').closest('[data-pane-tab-cell]')!.querySelector('[aria-label^="Close tab"]')!)
      await waitFor(() => expect(tabsStored().flat()).not.toContain('d'))
      await settle(); await settle()
      expect(tabsStored()).toEqual([['a', 'b', 'c'], [doc]])
      const stored = JSON.parse(localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY) ?? 'null') as { focusedGroupId: string }
      expect(stored.focusedGroupId).toBe('g2')

      fireEvent.keyDown(window, { key: 'w', ctrlKey: true })
      await waitFor(() => expect(tabsStored().flat()).not.toContain(doc))
      await settle()
      expect(tabsStored()).toEqual([['a', 'b', 'c']])
    })
  })
})
