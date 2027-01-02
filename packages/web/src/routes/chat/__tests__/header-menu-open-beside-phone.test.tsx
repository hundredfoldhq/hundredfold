import "@/test/preload-menus"
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
// The harness first: its mocks (the gateway, the API, the sidebar) must be in place before the page loads.
import { apiMocks, chatTabsMock, gateway, renderRoute, sessionIds } from './multi-pane-page-harness'
import { CALENDAR_TAB_ID, TODOS_TAB_ID, newChatTabId, todoBoardTabId, todoTabId } from '../layout/core-tab-ids'
import { fileTabId } from '../layout/file-tab'
import { viewTabId } from '../layout/view-tab'
import { seedLayout, setViewport } from './todos-tab-page-support'

// What a tab draws is DocView's business; only the header's menu over it matters here.
vi.mock('@/components/chat/doc-view', () => ({ DocView: () => <div data-testid="doc-view-probe" /> }))

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)))

// Each kind of tab that is no chat, with the address that has it in front.
const PAGES = [
  ['a Todo', todoTabId('ABC-1'), '/?session=a'],
  ['the Todos board', TODOS_TAB_ID, '/todos'],
  ['a Todo board', todoBoardTabId('ABC-1'), '/?session=a'],
  ['the calendar', CALENDAR_TAB_ID, '/calendar'],
  ['a file', fileTabId({ path: '/tmp/notes.md', sessionId: 'a' }), '/?session=a'],
  ['a viewed file', viewTabId({ url: '/api/files/f1', name: 'shot.png' }), '/?session=a'],
  ['an app page', 'app:settings', '/settings'],
] as const

async function openOver(tabId: string, path: string) {
  seedLayout([{ tabs: ['a', tabId], activeTab: tabId }])
  renderRoute(path)
  await settle()
}

async function openMoreMenu() {
  fireEvent.pointerDown(screen.getAllByRole('button', { name: 'More options' })[0], { button: 0, ctrlKey: false })
  await screen.findByRole('menu')
  await settle()
}

const openBeside = () => screen.queryByRole('menuitem', { name: 'Open beside' })

function setUp(width: number) {
  sessionIds.splice(0, sessionIds.length, 'a', 'b')
  localStorage.clear()
  gateway.listeners.clear()
  chatTabsMock.tabs = []
  apiMocks.getFeatures.mockImplementation(async () => ({ notesEnabled: true }))
  setViewport(width, 900)
}

// Below the grid's breakpoint one pane draws the tab in front, so a page takes the place "Open beside" would fill.
describe.each([['tablet', 720], ['phone', 390]])('Open beside in the header menu of a %s window', (_name, width) => {
  beforeEach(() => setUp(width))

  it.each(PAGES)('is not offered over %s', async (_kind, tabId, path) => {
    await openOver(tabId, path)
    await waitFor(() => expect(screen.getByTestId('doc-view-probe')).toBeTruthy())
    await openMoreMenu()

    expect(openBeside()).toBeNull()
    expect(screen.getByRole('menuitem', { name: /^Search/ })).toBeTruthy()
  })

  it.each([
    ['a chat', 'a', 'a'],
    ['a new chat', newChatTabId({ serial: 1, employee: null }), 'new'],
  ])('opens the chat picker over %s', async (_kind, tabId, pane) => {
    await openOver(tabId, '/?session=a')
    await waitFor(() => expect(document.querySelector(`[data-chat-pane-session="${pane}"]`)).not.toBeNull())
    await openMoreMenu()

    fireEvent.click(openBeside()!)

    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy())
  })

  it('is not offered once the picker is already in front', async () => {
    await openOver('a', '/?session=a')
    await openMoreMenu()
    fireEvent.click(openBeside()!)
    await settle()

    await openMoreMenu()

    expect(openBeside()).toBeNull()
  })
})

describe('Open beside in the header menu of a wide window', () => {
  beforeEach(() => setUp(1400))

  it.each([['the Todos board', TODOS_TAB_ID, '/todos'], ['a chat', 'a', '/?session=a']])('is offered over %s', async (_kind, tabId, path) => {
    await openOver(tabId, path)
    await openMoreMenu()

    expect(openBeside()).not.toBeNull()
  })
})
