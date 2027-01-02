import "@/test/preload-menus"
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { resetCommandPressMemory } from '@/lib/commands/dispatcher'
import { readViewMode, writeViewMode } from '@/lib/view-mode'
import { loadSplitLayout, persistSplitLayout } from '../layout/split-layout-storage'
import { createSplitLayout, groupsOf } from '../layout/split-layout'
import { isNewChatTabId } from '../layout/tab-kind'
import { apiMocks, chatTabsMock, gateway, renderRoute, sessionIds, testNavigate } from './multi-pane-page-harness'

const copyChat = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/components/chat/doc-view', () => ({ DocView: () => <div data-testid="doc-view-probe" /> }))
// xterm needs a real screen; here the CLI view of a chat only says which chat it is.
vi.mock('@/components/cli-terminal', () => ({ CliTerminal: ({ sessionId }: { sessionId: string }) => <div data-testid="cli-view">{sessionId}</div> }))
vi.mock('../use-copy-feedback', () => ({ useCopyFeedback: () => ({ copyChat, copyToClipboard: vi.fn() }) }))
// The header's Todo chips, reduced to which chat they were asked for.
vi.mock('@/components/chat/inspector/session-todo-links', () => ({
  SessionTodoLinks: ({ sessionId }: { sessionId: string | null }) => <span data-testid="header-todo-links">{sessionId}</span>,
}))

const CHAT_ACTIONS = ['Open in new tab', 'Pin', 'Duplicate...', 'Sessions', 'Archive chat', 'Copy Session ID', 'Copy CLI Resume Command', 'Share debug log', 'Clear debug log', 'Delete Session⌫']

const shown = () => {
  const layout = loadSplitLayout(localStorage)
  return groupsOf(layout).find((group) => group.id === layout.focusedGroupId)?.activeTab
}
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
  await waitFor(() => expect(document.querySelector('[data-chat-pane-session="a"]')).not.toBeNull())
}

async function openNewChat() {
  await press('n')
  await waitFor(() => expect(isNewChatTabId(shown()!)).toBe(true))
  await settle()
}

async function sendFromNewChat() {
  const textarea = document.querySelector<HTMLTextAreaElement>('[data-chat-pane-session="new"] [data-chat-textarea]')!
  fireEvent.change(textarea, { target: { value: 'first message' } })
  fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
  await waitFor(() => expect(apiMocks.createSession).toHaveBeenCalled())
}

function setUp(width: number) {
  sessionIds.splice(0, sessionIds.length, 'a', 'b')
  localStorage.clear()
  gateway.listeners.clear()
  resetCommandPressMemory()
  chatTabsMock.tabs = []
  copyChat.mockClear()
  apiMocks.createSession.mockClear()
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
}

async function openMoreMenu() {
  fireEvent.pointerDown(screen.getAllByRole('button', { name: 'More options' })[0], { button: 0, ctrlKey: false })
  await screen.findByRole('menu')
  await settle()
}

// Below the grid's breakpoint the header is the only chrome, and a new chat's tab stands in front of the last chat.
describe.each([['tablet', 720], ['phone', 390]])('the header over a new chat in a %s window', (_name, width) => {
  beforeEach(() => setUp(width))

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
    expect(headerChats()).toContain('a')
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

  // The picker is a blank composer drawn over the chat, though no tab of the layout.
  it('treats the Open beside picker over the chat as a new chat', async () => {
    writeViewMode('a', 'cli')
    await openOnChat()
    await openMoreMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open beside' }))
    await settle()
    expect(document.querySelector('[data-chat-pane-session="a"]')).toBeNull()

    await press('c')
    await openMoreMenu()
    const items = menuItems()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Chat' }))
    await settle()

    expect(copyChat).not.toHaveBeenCalled()
    expect(headerChats().filter(Boolean)).toEqual([])
    for (const action of CHAT_ACTIONS) expect(items).not.toContain(action)
    expect(readViewMode('a')).toBe('cli')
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

describe.each([['wide', 1400], ['tablet', 720], ['phone', 390]])('the view mode of a new chat in a %s window', (_name, width) => {
  beforeEach(() => setUp(width))

  it('starts in the mode of the chat it opened over', async () => {
    writeViewMode('a', 'cli')
    await openOnChat()
    await openNewChat()

    await sendFromNewChat()

    expect(apiMocks.createSession).toHaveBeenCalledWith(expect.objectContaining({ mode: 'interactive' }))
    // And opens in it, once it is a chat of its own.
    await waitFor(() => expect(screen.queryAllByTestId('cli-view').map((view) => view.textContent)).toContain('e'))
    expect(readViewMode('e')).toBe('cli')
  })
})

describe('the view mode picked on a new chat', () => {
  beforeEach(() => setUp(390))

  it('is the new chat\'s own, and the chat behind it keeps its own', async () => {
    writeViewMode('a', 'cli')
    await openOnChat()
    await openNewChat()
    await openMoreMenu()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Chat' }))
    await settle()

    await sendFromNewChat()

    expect(apiMocks.createSession).toHaveBeenCalledWith(expect.not.objectContaining({ mode: 'interactive' }))
    expect(readViewMode('a')).toBe('cli')
    expect(readViewMode('e')).toBe('chat')
  })
})

describe.each([['tablet', 720], ['phone', 390]])('the header over a page in front of a chat in a %s window', (_name, width) => {
  beforeEach(() => setUp(width))

  it('offers no Chat/CLI choice, so the hidden chat keeps its own', async () => {
    persistSplitLayout(localStorage, { ...createSplitLayout([], null), root: { type: 'group', id: 'g1', tabs: ['app:settings', 'a'], activeTab: 'a' }, focusedGroupId: 'g1', nextId: 9 })
    renderRoute('/?session=a')
    await settle()
    await act(() => { void testNavigate.current!('/settings') })
    await settle()
    expect(shown()).toBe('app:settings')

    await openMoreMenu()

    expect(menuItems()).toContain('Open beside')
    expect(screen.queryByRole('menuitemradio', { name: 'CLI' })).toBeNull()
    expect(screen.queryByRole('menuitemradio', { name: 'Chat' })).toBeNull()
    expect(readViewMode('a')).toBe('chat')
  })
})

// The picker is drawn in the grid, which a note covers below its breakpoint.
describe.each([['tablet', 720], ['phone', 390]])('the header over a note in a %s window', (_name, width) => {
  beforeEach(() => setUp(width))

  it('offers no Open beside, which would show nothing', async () => {
    const tab = 'note:people/n_1'
    persistSplitLayout(localStorage, { ...createSplitLayout([], null), root: { type: 'group', id: 'g1', tabs: [tab, 'a'], activeTab: 'a' }, focusedGroupId: 'g1', nextId: 9 })
    renderRoute('/?session=a')
    await settle()
    await act(() => { void testNavigate.current!('/notes/people/n_1') })
    await settle()
    expect(shown()).toBe(tab)

    await openMoreMenu()

    expect(menuItems().join()).toContain('Search…')
    expect(menuItems()).not.toContain('Open beside')
  })
})

describe('the copy-chat key with another tab focused in a wide window', () => {
  beforeEach(() => setUp(1400))

  async function openSplit(second: string[], focusedGroup: 'g1' | 'g2') {
    const group = (id: string, tabIds: string[]) => ({ type: 'group' as const, id, tabs: tabIds, activeTab: tabIds[tabIds.length - 1] })
    persistSplitLayout(localStorage, {
      ...createSplitLayout([], null),
      root: { type: 'split', id: 's1', direction: 'row', children: [group('g1', ['a']), group('g2', second)], sizes: [0.5, 0.5] },
      focusedGroupId: focusedGroup,
      nextId: 9,
    })
    renderRoute('/?session=a')
    await settle()
  }
  const focusedTabName = () => {
    const layout = loadSplitLayout(localStorage)
    return groupsOf(layout).find((group) => group.id === layout.focusedGroupId)?.activeTab
  }

  it('still copies the chat beside a document pane, which hides nothing', async () => {
    await openSplit(['todo:ABC-1'], 'g1')
    fireEvent.click(screen.getByRole('tab', { name: /ABC-1/ }))
    await settle()
    expect(focusedTabName()).toBe('todo:ABC-1')

    await press('c')

    expect(copyChat).toHaveBeenCalledWith('a')
  })

  it('copies nothing with a new chat focused beside the chat', async () => {
    await openSplit(['b'], 'g1')
    await openNewChat()

    await press('c')

    expect(copyChat).not.toHaveBeenCalled()
  })

  it('copies nothing with a document over the only chat of its pane', async () => {
    persistSplitLayout(localStorage, { ...createSplitLayout([], null), root: { type: 'group', id: 'g1', tabs: ['a', 'todo:ABC-1'], activeTab: 'a' }, focusedGroupId: 'g1', nextId: 9 })
    renderRoute('/?session=a')
    await settle()
    fireEvent.click(screen.getByRole('tab', { name: /ABC-1/ }))
    await settle()

    await press('c')

    expect(copyChat).not.toHaveBeenCalled()
  })
})

// Wide enough for panes: each has its own title bar, whose menu acts on that pane's chat.
describe.each([
  ['Settings', 'app:settings', '/settings'],
  ['Todos', 'todos:', '/todos'],
  ['Calendar', 'calendar:', '/calendar'],
])('the pane menu of a chat under the %s page in a wide window', (_name, tabId, path) => {
  beforeEach(() => setUp(1400))

  async function openPaneMenu() {
    fireEvent.pointerDown(screen.getByRole('button', { name: /^Actions for / }), { button: 0, ctrlKey: false })
    await screen.findByRole('menu')
    await settle()
  }

  it('offers no Chat/CLI choice until the chat is in front again', async () => {
    persistSplitLayout(localStorage, { ...createSplitLayout([], null), root: { type: 'group', id: 'g1', tabs: [tabId, 'a'], activeTab: 'a' }, focusedGroupId: 'g1', nextId: 9 })
    renderRoute('/?session=a')
    await settle()
    await act(() => { void testNavigate.current!(path) })
    await settle()
    expect(shown()).toBe(tabId)

    await openPaneMenu()
    expect(menuItems()).toContain('Open beside')
    expect(screen.queryByRole('menuitemradio', { name: 'CLI' })).toBeNull()
    expect(screen.queryByRole('menuitemradio', { name: 'Chat' })).toBeNull()

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await act(() => { void testNavigate.current!('/?session=a') })
    await settle()
    expect(shown()).toBe('a')
    await openPaneMenu()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'CLI' }))
    await settle()
    expect(readViewMode('a')).toBe('cli')
  })
})
