import "@/test/preload-menus"
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { SPLIT_LAYOUT_STORAGE_KEY } from '../layout/split-layout-storage'
import { closedTabs } from '../layout/closed-tabs'
import { resetCommandPressMemory } from '@/lib/commands/dispatcher'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { apiMocks, chatTabsMock, gateway, renderRoute, seededChatTabs, sessionIds } from './multi-pane-page-harness'

/**
 * The desktop app's browser-style tab keys on the chat page, with the shell's bridge present (so the page
 * knows it is the desktop app and which OS), and a Linux or Windows keyboard: Ctrl is the primary modifier.
 */
const strip = () => document.querySelector<HTMLElement>('[data-testid="pane-tab-strip"]')
const tabIds = () => [...(strip()?.querySelectorAll('[role="tab"]') ?? [])].map((tab) => tab.getAttribute('data-pane-tab-id'))
const route = () => document.querySelector('[data-testid="route-location"]')?.textContent

function seed(tabs: string[], activeTab: string) {
  localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, JSON.stringify({
    version: 1, auto: false, focusedGroupId: 'g1', focusHistory: tabs, nextId: 9, root: { type: 'group', id: 'g1', tabs, activeTab }, pinned: [],
  }))
}

function press(key: string, init: KeyboardEventInit = {}, target: Window | Element = window) {
  fireEvent.keyDown(target, { key, ...init })
}

function asDesktopApp(platform: HundredfoldNativeBridge['platform']) {
  window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform } as HundredfoldNativeBridge
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 60))

describe('browser-style tab shortcuts in the desktop app', () => {
  beforeEach(() => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    asDesktopApp('linux')
    resetCommandPressMemory()
    closedTabs.clear()
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
  })
  afterEach(() => {
    delete window.__HUNDREDFOLD_NATIVE__
    vi.restoreAllMocks()
  })

  it('Ctrl+N opens a new chat in a new tab', async () => {
    seed(['a', 'b'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))

    press('n', { ctrlKey: true })

    await waitFor(() => expect(tabIds()).toHaveLength(3))
    expect(tabIds().filter((id) => id?.startsWith('new:'))).toHaveLength(1)
  })

  it('Ctrl+T no longer opens a tab', async () => {
    seed(['a', 'b'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))

    press('t', { ctrlKey: true })
    await settled()

    expect(tabIds()).toEqual(['a', 'b'])
    expect(route()).toBe('/?session=a')
  })

  it('Ctrl+W closes the current tab and keeps the others, and Ctrl+Shift+T brings it back', async () => {
    seed(['a', 'b', 'c'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b', 'c']))

    press('w', { ctrlKey: true })
    await waitFor(() => expect(tabIds()).toEqual(['b', 'c']))

    press('T', { ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(tabIds()).toContain('a'))
    await waitFor(() => expect(route()).toBe('/?session=a'))
    expect(tabIds()).toHaveLength(3)
  })

  it('Ctrl+Shift+T brings tabs back newest first, and does nothing once the history is empty', async () => {
    seed(['a', 'b', 'c'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b', 'c']))

    press('w', { ctrlKey: true })
    await waitFor(() => expect(tabIds()).toHaveLength(2))
    const second = (await waitFor(() => { const at = route()?.replace('/?session=', ''); expect(['b', 'c']).toContain(at); return at })) as string
    press('w', { ctrlKey: true })
    // One tab left: its group draws no strip, so the history is what shows the close.
    await waitFor(() => expect(closedTabs.snapshot()).toEqual(['a', second]))

    press('T', { ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(route()).toBe(`/?session=${second}`))
    press('T', { ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(route()).toBe('/?session=a'))
    expect(closedTabs.snapshot()).toEqual([])
    press('T', { ctrlKey: true, shiftKey: true })
    await settled()
    expect(route()).toBe('/?session=a')
  })

  it('Ctrl+Tab and Ctrl+Shift+Tab walk the tabs and wrap round', async () => {
    seed(['a', 'b', 'c'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b', 'c']))

    press('Tab', { ctrlKey: true })
    await waitFor(() => expect(route()).toBe('/?session=b'))
    press('Tab', { ctrlKey: true })
    await waitFor(() => expect(route()).toBe('/?session=c'))
    press('Tab', { ctrlKey: true })
    await waitFor(() => expect(route()).toBe('/?session=a'))
    press('Tab', { ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(route()).toBe('/?session=c'))
  })

  it('Ctrl+1..8 go to that tab, and Ctrl+9 goes to the last whatever its number', async () => {
    seed(['a', 'b', 'c', 'd'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b', 'c', 'd']))

    press('3', { ctrlKey: true })
    await waitFor(() => expect(route()).toBe('/?session=c'))
    press('2', { ctrlKey: true })
    await waitFor(() => expect(route()).toBe('/?session=b'))
    press('9', { ctrlKey: true })
    await waitFor(() => expect(route()).toBe('/?session=d'))
    press('1', { ctrlKey: true })
    await waitFor(() => expect(route()).toBe('/?session=a'))
    // A number past the last tab does nothing, as in a browser.
    press('8', { ctrlKey: true })
    await settled()
    expect(route()).toBe('/?session=a')
  })

  it.each(['textarea', 'input'] as const)('every one of them works with the focus in a %s', async (tag) => {
    seed(['a', 'b', 'c'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b', 'c']))
    const field = document.body.appendChild(document.createElement(tag))
    field.focus()

    press('Tab', { ctrlKey: true, cancelable: true }, field)
    await waitFor(() => expect(route()).toBe('/?session=b'))
    press('9', { ctrlKey: true }, field)
    await waitFor(() => expect(route()).toBe('/?session=c'))
    press('n', { ctrlKey: true }, field)
    await waitFor(() => expect(tabIds().some((id) => id?.startsWith('new:'))).toBe(true))
    press('w', { ctrlKey: true }, field)
    await waitFor(() => expect(tabIds().some((id) => id?.startsWith('new:'))).toBe(false))
    press('T', { ctrlKey: true, shiftKey: true }, field)
    await settled()
    field.remove()
  })

  it('reads Command as the primary modifier on a Mac and not Control', async () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    asDesktopApp('macos')
    seed(['a', 'b'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))

    press('n', { ctrlKey: true })
    await settled()
    expect(tabIds()).toEqual(['a', 'b'])
    press('n', { metaKey: true })
    await waitFor(() => expect(tabIds()).toHaveLength(3))
    // Ctrl+Tab is Control on a Mac too.
    press('Tab', { ctrlKey: true })
    await waitFor(() => expect(route()).not.toBe('/?session=a'))
  })

  it('is the shell\'s own word that says the platform, not the WebView\'s user agent', async () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('')
    asDesktopApp('windows')
    seed(['a', 'b'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b']))
    press('n', { ctrlKey: true })
    await waitFor(() => expect(tabIds()).toHaveLength(3))
  })
})

describe('an ordinary web browser keeps its own tab keys', () => {
  beforeEach(() => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    delete window.__HUNDREDFOLD_NATIVE__
    resetCommandPressMemory()
    closedTabs.clear()
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    chatTabsMock.tabs = seededChatTabs()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
  })
  afterEach(() => vi.restoreAllMocks())

  it('binds none of the browser-reserved combinations (Ctrl+N, Ctrl+T, Ctrl+Shift+T, Ctrl+Tab, Ctrl+1..9)', async () => {
    seed(['a', 'b', 'c'], 'a')
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'b', 'c']))

    press('n', { ctrlKey: true })
    press('t', { ctrlKey: true })
    press('T', { ctrlKey: true, shiftKey: true })
    press('Tab', { ctrlKey: true })
    press('2', { ctrlKey: true })
    press('9', { ctrlKey: true })
    await settled()

    expect(tabIds()).toEqual(['a', 'b', 'c'])
    expect(route()).toBe('/?session=a')
  })
})
