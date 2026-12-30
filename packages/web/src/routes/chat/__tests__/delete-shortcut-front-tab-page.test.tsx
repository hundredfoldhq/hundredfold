import "@/test/preload-menus"
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { resetCommandPressMemory } from '@/lib/commands/dispatcher'
import { answerAsk, renderAskHost, stubBrowserDialogs } from '@/test/ask'
import { loadSplitLayout, persistSplitLayout } from '../layout/split-layout-storage'
import { createSplitLayout, groupsOf } from '../layout/split-layout'
import { isNewChatTabId } from '../layout/tab-kind'
import { apiMocks, chatTabsMock, gateway, renderRoute, sessionIds } from './multi-pane-page-harness'

vi.mock('@/components/chat/doc-view', () => ({ DocView: () => <div data-testid="doc-view-probe" /> }))

const tabs = () => groupsOf(loadSplitLayout(localStorage)).flatMap((group) => group.tabs)
const shown = () => groupsOf(loadSplitLayout(localStorage))[0]?.activeTab
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)))

async function openPage(tabIds: string[], activeTab: string, route: string) {
  persistSplitLayout(localStorage, { ...createSplitLayout([], null), root: { type: 'group', id: 'g1', tabs: tabIds, activeTab }, focusedGroupId: 'g1', nextId: 9 })
  renderRoute(route)
  await settle()
}

// The app's plain keys are read only while nothing is being typed into, so focus leaves the composer first.
// Answers whether the key was left alone: a shortcut that runs takes the key's default.
async function press(key: string) {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  const leftAlone = fireEvent.keyDown(window, { key })
  await settle()
  return leftAlone
}

// Both widths the delete key is reachable at: the grid's, and the one-pane layout below it.
describe.each([['wide', 1440], ['narrow', 720]])('the delete shortcut in a %s window', (_name, width) => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b')
    localStorage.clear()
    gateway.listeners.clear()
    resetCommandPressMemory()
    chatTabsMock.tabs = []
    apiMocks.deleteSession.mockClear()
    stubBrowserDialogs()
    renderAskHost()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it.each(['Backspace', 'Delete'])('%s on a blank new chat asks nothing and deletes nothing', async (key) => {
    await openPage(['a'], 'a', '/?session=a')
    await press('n')
    await waitFor(() => expect(isNewChatTabId(shown()!)).toBe(true))
    await settle()

    expect(await press(key)).toBe(true)

    expect(screen.queryByTestId('ask-dialog')).toBeNull()
    expect(apiMocks.deleteSession).not.toHaveBeenCalled()
    expect(tabs()).toContain('a')
  })

  it('does nothing while a page tab covers the chat', async () => {
    await openPage(['a', 'app:settings'], 'app:settings', '/settings')

    expect(await press('Backspace')).toBe(true)

    expect(screen.queryByTestId('ask-dialog')).toBeNull()
    expect(apiMocks.deleteSession).not.toHaveBeenCalled()
  })

  it('still asks for, and deletes, the chat in front', async () => {
    await openPage(['a'], 'a', '/?session=a')

    expect(await press('Backspace')).toBe(false)
    await answerAsk('Delete')

    await waitFor(() => expect(apiMocks.deleteSession).toHaveBeenCalledWith('a'))
  })
})
