import "@/test/preload-menus"
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import { loadSplitLayout, persistSplitLayout } from '../layout/split-layout-storage'
import { createSplitLayout, focusedGroup, groupsOf } from '../layout/split-layout'
import { gateway, renderRoute, sessionIds, testNavigate } from './multi-pane-page-harness'

vi.mock('@/components/chat/doc-view', () => ({ DocView: () => <div data-testid="doc-view-probe" /> }))

const stored = () => loadSplitLayout(localStorage)
const appTabs = () => groupsOf(stored()).flatMap((group) => group.tabs).filter((id) => id.startsWith('apps:'))
const front = () => focusedGroup(stored())!.activeTab
const pathOf = (tabId: string) => (stored().tabState[tabId] as { path?: string } | undefined)?.path
const address = () => screen.getByTestId('route-location').textContent
const go = (to: string) => act(() => { void testNavigate.current!(to) })
const back = () => fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
const strip = (tabId: string) => document.querySelector<HTMLElement>(`[data-pane-tab-id="${tabId}"]`)!

describe('two tabs of one app in the workspace', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a')
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    localStorage.clear()
    gateway.listeners.clear()
    persistSplitLayout(localStorage, createSplitLayout(['a'], 'a'))
    localStorage.removeItem(WORKING_SET_STORAGE_KEY)
  })

  it('keeps both open while each is opened, moved, switched to and closed', async () => {
    renderRoute('/apps/shopping/lists/one')
    await waitFor(() => expect(front()).toBe('apps:shopping'))
    // The workspace settles (its chat list, then the strip) before a tab menu will stay open.
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))

    fireEvent.contextMenu(strip('apps:shopping'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate tab' }))
    await waitFor(() => expect(appTabs()).toHaveLength(2))
    const second = appTabs().find((id) => id !== 'apps:shopping')!
    await waitFor(() => expect(front()).toBe(second))

    // A link to elsewhere in the app moves the tab in front only.
    go('/apps/shopping/lists/two')
    await waitFor(() => expect(pathOf(second)).toBe('/lists/two'))
    expect(pathOf('apps:shopping')).toBe('/lists/one')

    fireEvent.click(strip('apps:shopping'))
    await waitFor(() => expect(address()).toBe('/apps/shopping/lists/one'))
    expect(front()).toBe('apps:shopping')
    expect(pathOf(second)).toBe('/lists/two')

    // Back returns to the tab it left, not the one in front moved to its address.
    back()
    await waitFor(() => expect(front()).toBe(second))
    expect(address()).toBe('/apps/shopping/lists/two')
    expect(pathOf('apps:shopping')).toBe('/lists/one')

    fireEvent.click(document.querySelector(`[data-pane-tab-cell="${second}"] [aria-label^="Close tab"]`)!)
    await waitFor(() => expect(appTabs()).toEqual(['apps:shopping']))
    expect(pathOf('apps:shopping')).toBe('/lists/one')
  })
})
