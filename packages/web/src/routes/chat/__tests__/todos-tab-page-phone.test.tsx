import "@/test/preload-menus"
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { SPLIT_LAYOUT_STORAGE_KEY } from '../layout/split-layout-storage'
import { apiMocks, chatTabsMock, gateway, renderRoute, sessionIds } from './multi-pane-page-harness'
import { chatPanes, seedLayout, setViewport, storedGroups } from './todos-tab-page-support'

// What a tab draws is DocView's business: here it says which tab it is drawing.
vi.mock('@/components/chat/doc-view', () => ({
  DocView: ({ doc }: { doc: { kind: string; tabId?: string; todoId?: string } }) => (
    <div data-testid="doc-view-probe" data-doc-tab={doc.tabId ?? (doc.todoId ? `${doc.kind}:${doc.todoId}` : doc.kind)} />
  ),
}))

/** The Todos board is a tab of the shared layout on a phone too (plan D12): in front of the one pane, on the strip. */
describe('the Todos tab on a phone', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    chatTabsMock.tabs = []
    chatTabsMock.closeAllTabs.mockClear()
    setViewport(390, 844)
  })

  const tabIds = () => Array.from(document.querySelectorAll('[data-mobile-session-tab]')).map((node) => node.getAttribute('data-mobile-session-tab'))
  const stripTab = (id: string) => document.querySelector<HTMLElement>(`[data-mobile-session-tab="${id}"]`)!
  const bottomBar = () => within(screen.getByRole('navigation', { name: 'Primary' }))
  const boardInFront = () => document.querySelector('[data-phone-tab="todos:"]') !== null
  const address = () => screen.getByTestId('route-location').textContent

  it('shows the board, under a header titled Todos, when the bottom bar opens it', async () => {
    renderRoute('/')
    fireEvent.click(await bottomBar().findByRole('link', { name: 'Todos' }))

    await waitFor(() => expect(boardInFront()).toBe(true))
    expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('todos')
    expect(document.querySelector('[data-chat-mobile-header]')!.textContent).toContain('Todos')
    expect(address()).toBe('/todos')
    // The nav bar says where the reader is, as on the desktop rail, and stays up over the board.
    expect(bottomBar().getByRole('link', { name: 'Todos' }).getAttribute('aria-current')).toBe('page')
    expect(chatPanes()).toEqual([])
  })

  it('opens from the link too, and its own address takes the link\'s place', async () => {
    renderRoute('/?open=todos')

    await waitFor(() => expect(boardInFront()).toBe(true))
    await waitFor(() => expect(address()).toBe('/todos'))
  })

  it('carries the Todos tab beside the chats, and switches between them', async () => {
    seedLayout([{ tabs: ['a'] }])
    renderRoute('/?session=a')
    await waitFor(() => expect(chatPanes()).toEqual(['a']))
    fireEvent.click(screen.getAllByRole('button', { name: 'Back to chats' })[0])
    fireEvent.click(bottomBar().getByRole('link', { name: 'Todos' }))
    await waitFor(() => expect(boardInFront()).toBe(true))

    await waitFor(() => expect(tabIds()).toEqual(['a', 'todos:']))
    expect(stripTab('todos:').textContent).toContain('Todos')
    expect(stripTab('todos:').getAttribute('aria-selected')).toBe('true')

    fireEvent.click(stripTab('a'))
    await waitFor(() => expect(chatPanes()).toEqual(['a']))
    expect(boardInFront()).toBe(false)
    expect(stripTab('a').getAttribute('aria-selected')).toBe('true')
    expect(address()).toBe('/?session=a')

    fireEvent.click(stripTab('todos:'))
    await waitFor(() => expect(boardInFront()).toBe(true))
    expect(address()).toBe('/todos')
  })

  it('leads with the pinned tabs, and its close-all leaves them', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }, { tabs: ['todos:'] }], { pinned: ['todos:', 'b'] })
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['todos:', 'b', 'a']))
    expect(stripTab('b').querySelector('[data-mobile-session-tab-pinned]')).not.toBeNull()

    fireEvent.click(within(document.querySelector<HTMLElement>('[data-mobile-session-tabs]')!).getByRole('button', { name: 'Close all tabs' }))

    await waitFor(() => expect(storedGroups().flatMap((group) => group.tabs).sort()).toEqual(['b', 'todos:']))
    expect(JSON.parse(localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY)!).pinned).toEqual(['todos:', 'b'])
  })

  it('has no close control on a pinned tab, and one on an unpinned Todos tab in front that closes it', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['todos:'] }])
    renderRoute('/?session=a')
    await waitFor(() => expect(tabIds()).toEqual(['a', 'todos:']))

    // The chat is in front: its tab carries the close control, the Todos tab's does not until it is.
    fireEvent.click(stripTab('todos:'))
    await waitFor(() => expect(boardInFront()).toBe(true))
    fireEvent.click(await screen.findByRole('button', { name: 'Close Todos' }))

    await waitFor(() => expect(storedGroups().flatMap((group) => group.tabs)).not.toContain('todos:'))
    await waitFor(() => expect(boardInFront()).toBe(false))
    await waitFor(() => expect(chatPanes()).toEqual(['a']))
  })

  it('takes the bottom bar\'s Chat tab from the board to the chat list, closing nothing', async () => {
    renderRoute('/todos')
    await waitFor(() => expect(boardInFront()).toBe(true))
    const before = storedGroups()

    fireEvent.click(bottomBar().getByRole('link', { name: 'Chat' }))

    await waitFor(() => expect(boardInFront()).toBe(false))
    expect(screen.getByTestId('chat-sidebar')).toBeTruthy()
    expect(address()).toBe('/')
    expect(bottomBar().getByRole('link', { name: 'Chat' }).getAttribute('aria-current')).toBe('page')
    expect(storedGroups()).toEqual(before)

    // Back is the board again: the list was a step of its own.
    fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
    await waitFor(() => expect(boardInFront()).toBe(true))
  })

  it('comes back on the board after a Todo opened from it is left by the browser\'s back', async () => {
    seedLayout([{ tabs: ['todos:'] }])
    renderRoute(['/todos', '/todos/ACM-1'])
    await waitFor(() => expect(document.querySelector('[data-phone-tab="todo:ACM-1"]')).not.toBeNull())

    fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))

    await waitFor(() => expect(boardInFront()).toBe(true))
    expect(address()).toBe('/todos')
  })
})
