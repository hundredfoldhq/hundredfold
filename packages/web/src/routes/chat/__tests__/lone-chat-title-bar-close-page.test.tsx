import "@/test/preload-menus"
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import { SPLIT_LAYOUT_STORAGE_KEY } from '../layout/split-layout-storage'
import { fakeWindow, installBridge, removeBridge } from '@/components/shell/window-chrome/__tests__/bridge'
import { apiMocks, chatTabsMock, gateway, renderRoute, seededChatTabs, sessionIds } from './multi-pane-page-harness'

const sessionPanes = () => document.querySelectorAll('[data-chat-pane-session]:not([data-chat-pane-session="new"])')

/** Where the desktop shell draws no OS title bar, a lone chat sits under the page's own bar, and that bar's X has to close it. */
describe('closing a lone chat from its own title bar in the desktop shell', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = seededChatTabs()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    installBridge('linux', fakeWindow().controls)
  })
  afterEach(() => removeBridge())

  it('closes the only tab and lands on the bare route with a composer', async () => {
    localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: ['a'], focusedId: 'a', focusHistory: ['a'] }))
    renderRoute()
    await waitFor(() => expect(sessionPanes()).toHaveLength(1))

    const bar = await screen.findByTestId('chat-pane-title-bar')
    fireEvent.click(within(bar).getByRole('button', { name: /^Close (?!all tabs)/ }))

    await waitFor(() => expect(sessionPanes()).toHaveLength(0))
    expect(screen.getByTestId('route-location').textContent).toBe('/')
    expect(document.querySelector('[data-chat-pane-session="new"]')).not.toBeNull()
    const layout = JSON.parse(localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY) ?? '{}') as { root?: unknown }
    expect(layout.root ?? null).toBeNull()
  })
})
