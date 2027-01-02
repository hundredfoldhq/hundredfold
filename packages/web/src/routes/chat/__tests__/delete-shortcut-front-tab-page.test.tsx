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

describe('the delete shortcut', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b')
    localStorage.clear()
    gateway.listeners.clear()
    resetCommandPressMemory()
    chatTabsMock.tabs = []
    apiMocks.deleteSession.mockClear()
    stubBrowserDialogs()
    renderAskHost()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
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

  // A wide window draws the focused document in a pane of its own, with the chat still on screen beside it.
  it('still asks for the chat shown beside a focused document', async () => {
    persistSplitLayout(localStorage, {
      ...createSplitLayout([], null),
      root: {
        type: 'split', id: 's1', direction: 'row', sizes: [0.5, 0.5],
        children: [{ type: 'group', id: 'g1', tabs: ['a'], activeTab: 'a' }, { type: 'group', id: 'g2', tabs: ['app:settings'], activeTab: 'app:settings' }],
      },
      focusedGroupId: 'g2', focusHistory: ['a', 'app:settings'], nextId: 9,
    })
    // The page's own address keeps its pane focused; the chat's address would move the focus to the chat.
    renderRoute('/settings')
    await settle()
    expect(loadSplitLayout(localStorage).focusedGroupId).toBe('g2')

    expect(await press('Backspace')).toBe(false)
    await answerAsk('Delete')

    await waitFor(() => expect(apiMocks.deleteSession).toHaveBeenCalledWith('a'))
  })

  it('still asks for, and deletes, the chat in front', async () => {
    await openPage(['a'], 'a', '/?session=a')

    expect(await press('Backspace')).toBe(false)
    await answerAsk('Delete')

    await waitFor(() => expect(apiMocks.deleteSession).toHaveBeenCalledWith('a'))
  })
})
