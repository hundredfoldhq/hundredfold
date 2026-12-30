import "@/test/preload-menus"
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { resetCommandPressMemory } from '@/lib/commands/dispatcher'
import { readViewMode } from '@/lib/view-mode'
import { loadSplitLayout, persistSplitLayout } from '../layout/split-layout-storage'
import { createSplitLayout, groupsOf } from '../layout/split-layout'
import { isNewChatTabId } from '../layout/tab-kind'
import { chatTabsMock, gateway, renderRoute, sessionIds } from './multi-pane-page-harness'

const copyChat = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../use-copy-feedback', () => ({ useCopyFeedback: () => ({ copyChat, copyToClipboard: vi.fn() }) }))
// The header's Todo chips, reduced to which chat they were asked for.
vi.mock('@/components/chat/inspector/session-todo-links', () => ({
  SessionTodoLinks: ({ sessionId }: { sessionId: string | null }) => <span data-testid="header-todo-links">{sessionId}</span>,
}))

const CHAT_ACTIONS = ['Open in new tab', 'Pin', 'Duplicate...', 'Sessions', 'Archive chat', 'Copy Session ID', 'Copy CLI Resume Command', 'Share debug log', 'Clear debug log', 'Delete Session⌫']

const shown = () => groupsOf(loadSplitLayout(localStorage))[0]?.activeTab
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)))
const headerChats = () => screen.getAllByTestId('header-todo-links').map((chip) => chip.textContent)
const menuItems = () => screen.getAllByRole('menuitem').map((item) => item.textContent)

// The app's plain keys are read only while nothing is being typed into, so focus leaves the composer first.
async function press(key: string) {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  fireEvent.keyDown(window, { key })
  await settle()
}

async function openOnChat() {
  persistSplitLayout(localStorage, { ...createSplitLayout([], null), root: { type: 'group', id: 'g1', tabs: ['a'], activeTab: 'a' }, focusedGroupId: 'g1', nextId: 9 })
  renderRoute('/?session=a')
  await settle()
  await waitFor(() => expect(headerChats()).toContain('a'))
}

async function openNewChat() {
  await press('n')
  await waitFor(() => expect(isNewChatTabId(shown()!)).toBe(true))
  await settle()
}

async function openMoreMenu() {
  fireEvent.pointerDown(screen.getAllByRole('button', { name: 'More options' })[0], { button: 0, ctrlKey: false })
  await screen.findByRole('menu')
  await settle()
}

// Below the grid's breakpoint the header is the only chrome, and a new chat's tab stands in front of the last chat.
describe.each([['tablet', 720], ['phone', 390]])('the header over a new chat in a %s window', (_name, width) => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b')
    localStorage.clear()
    gateway.listeners.clear()
    resetCommandPressMemory()
    chatTabsMock.tabs = []
    copyChat.mockClear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
  })

  it('offers none of the hidden chat\'s actions in More', async () => {
    await openOnChat()
    await openNewChat()
    await openMoreMenu()

    const items = menuItems()
    expect(items).toContain('Open beside')
    for (const action of CHAT_ACTIONS) expect(items).not.toContain(action)
  })

  it('copies nothing with the copy-chat key and links none of its Todos', async () => {
    await openOnChat()
    await openNewChat()

    await press('c')

    expect(copyChat).not.toHaveBeenCalled()
    expect(headerChats().filter(Boolean)).toEqual([])
  })

  it('keeps the Chat/CLI choice to the new chat', async () => {
    await openOnChat()
    await openNewChat()
    await openMoreMenu()

    fireEvent.click(screen.getByRole('menuitemradio', { name: 'CLI' }))
    await settle()

    expect(readViewMode('a')).toBe('chat')
    await openMoreMenu()
    expect(screen.getByRole('menuitemradio', { name: 'CLI' }).getAttribute('aria-checked')).toBe('true')
  })

  it('still acts on the chat in front', async () => {
    await openOnChat()

    await press('c')
    expect(copyChat).toHaveBeenCalledWith('a')

    await openMoreMenu()
    const items = menuItems()
    for (const action of CHAT_ACTIONS) expect(items).toContain(action)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'CLI' }))
    await settle()
    expect(readViewMode('a')).toBe('cli')
  })
})
