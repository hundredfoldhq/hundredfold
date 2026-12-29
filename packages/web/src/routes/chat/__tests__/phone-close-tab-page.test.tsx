import "@/test/preload-menus"
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { loadSplitLayout, persistSplitLayout } from '../layout/split-layout-storage'
import { createSplitLayout, groupsOf } from '../layout/split-layout'
import { newChatTabId } from '../layout/tab-kind'
import { apiMocks, chatTabsMock, gateway, renderRoute, sessionIds } from './multi-pane-page-harness'

vi.mock('@/components/chat/doc-view', () => ({ DocView: () => <div data-testid="doc-view-probe" /> }))

const NEW_CHAT = newChatTabId({ serial: 1, employee: null })
const tabs = () => groupsOf(loadSplitLayout(localStorage)).flatMap((group) => group.tabs)
const address = () => screen.getByTestId('route-location').textContent
// The phone shows its chat list or the pane, the other one hidden.
const paneShown = () => !document.querySelector('[data-chat-grid-drop-surface]')!.className.split(' ').includes('hidden')
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 200)))
// Mod+W is the desktop app's key, so the press is made as the app, in a window narrow enough for the phone's layout.
const modW = () => {
  window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'macos' } as HundredfoldNativeBridge
  fireEvent.keyDown(window, { key: 'w', metaKey: true })
  delete window.__HUNDREDFOLD_NATIVE__
}

function seedOne(tabId: string): void {
  persistSplitLayout(localStorage, { ...createSplitLayout([], null), root: { type: 'group', id: 'g1', tabs: [tabId], activeTab: tabId }, focusedGroupId: 'g1', nextId: 9 })
}

describe('Close Tab on the only tab of a window at the phone\'s width', () => {
  beforeEach(() => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    sessionIds.splice(0, sessionIds.length, 'a', 'b')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = []
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 })
  })

  it('closes a chat, leaves its address and lands on the chat list', async () => {
    seedOne('a')
    renderRoute('/?session=a')
    await settle()
    fireEvent.click(screen.getByTestId('list-row-a'))
    await settle()
    expect(tabs()).toEqual(['a'])
    expect(paneShown()).toBe(true)

    modW()
    await waitFor(() => expect(tabs()).toEqual([]))
    await waitFor(() => expect(address()).toBe('/'))
    await settle()
    expect(tabs()).toEqual([])
    expect(paneShown()).toBe(false)
  })

  it.each([
    ['the Todos tab', 'todos:', '/todos'],
    ['a page', 'app:settings', '/settings'],
    ['a new chat', NEW_CHAT, '/'],
  ])('leaves %s open, its address with it', async (_kind, tabId, route) => {
    seedOne(tabId)
    renderRoute(route)
    await settle()
    expect(tabs()).toEqual([tabId])
    const before = address()

    modW()
    await settle()
    expect(tabs()).toEqual([tabId])
    expect(address()).toBe(before)
    expect(document.querySelector('[data-empty-workspace]')).toBeNull()
  })
})
