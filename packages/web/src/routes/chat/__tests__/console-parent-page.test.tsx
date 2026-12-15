import "@/test/preload-menus"
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import { CONSOLES_SECTION } from '@/components/shell/shell-section'
import { chatTabsMock, gateway, renderRoute, seededChatTabs, sessionIds, testNavigate } from './multi-pane-page-harness'
import { seedLayout, setViewport } from './todos-tab-page-support'

// The consoles list has its own suites (the create request it sends); here it says which chat the page linked it to.
vi.mock('@/components/consoles/consoles-sidebar', () => ({
  ConsolesSidebar: ({ chatId }: { chatId?: string | null }) => <div data-testid="consoles-list" data-chat-id={chatId ?? 'none'} />,
}))
vi.mock('@/routes/todos/board/todos-tab-view', () => ({ default: () => <div data-testid="todos-board-stub" /> }))

const linkedChat = () => screen.getByTestId('consoles-list').getAttribute('data-chat-id')
const storedFrontTab = () => JSON.parse(localStorage.getItem('hundredfold-chat-split-layout') ?? 'null')?.root?.activeTab ?? null
const frontTab = () => document.querySelector('[data-pane-tab-id][aria-selected="true"]')?.getAttribute('data-pane-tab-id') ?? null
const consolesEntry = (search: string, pathname = '/') => ({ pathname, search, state: { section: CONSOLES_SECTION } })

describe('the chat a console opened from the desktop consoles list is linked to', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    chatTabsMock.tabs = seededChatTabs()
    setViewport(1440, 900)
  })

  it('is the chat in the focused pane', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }], { focused: 1 })
    renderRoute(consolesEntry('?session=b'))
    await waitFor(() => expect(linkedChat()).toBe('b'))
  })

  it('is none when a new chat\'s tab is in front, though a chat is open behind it', async () => {
    seedLayout([{ tabs: ['a', 'new:n=1'], activeTab: 'new:n=1' }])
    renderRoute(consolesEntry('?session=a'))
    await screen.findByTestId('consoles-list')
    await waitFor(() => expect(frontTab()).toBe('new:n=1'))
    expect(linkedChat()).toBe('none')
  })

  it('is none when a Todo\'s tab is in front of a chat', async () => {
    seedLayout([{ tabs: ['a', 'todo:ACM-1'], activeTab: 'todo:ACM-1' }])
    renderRoute(consolesEntry('', '/todos/ACM-1'))
    await screen.findByTestId('consoles-list')
    await waitFor(() => expect(frontTab()).toBe('todo:ACM-1'))
    expect(linkedChat()).toBe('none')
  })
})

describe('the chat a console opened from the phone consoles list is linked to', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    chatTabsMock.tabs = seededChatTabs()
    setViewport(390, 844)
  })

  it('is none when the Todos page is in front, though a chat was shown before it', async () => {
    seedLayout([{ tabs: ['a', 'todos:'], activeTab: 'todos:' }])
    renderRoute(consolesEntry('', '/'))
    await screen.findByTestId('consoles-list')
    await waitFor(() => expect(linkedChat()).toBe('none'))
  })

  it('stays none, and the Todos page stays in front, once the list has settled on a chat of its own', async () => {
    seedLayout([{ tabs: ['a', 'todos:'], activeTab: 'todos:' }])
    renderRoute(consolesEntry('', '/'))
    await screen.findByTestId('consoles-list')
    // The list reports the newest chat and the page settles on it: the address names it, the pane behind the list does not move.
    await waitFor(() => expect(screen.getByTestId('route-location').textContent).toBe('/?session=a'))
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(linkedChat()).toBe('none')
    expect(storedFrontTab()).toBe('todos:')
  })
})

describe('More > Consoles on a phone with a page in front', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    chatTabsMock.tabs = seededChatTabs()
    setViewport(390, 844)
  })

  it('shows the consoles list over the Todos page, linked to no chat', async () => {
    seedLayout([{ tabs: ['a', 'todos:'], activeTab: 'todos:' }])
    renderRoute('/todos')
    await waitFor(() => expect(document.querySelector('[data-phone-tab="todos:"]')).not.toBeNull())
    // The More sheet's Consoles row: the workspace's own address, asking for the consoles list.
    act(() => { void testNavigate.current!('/', { state: { section: CONSOLES_SECTION } }) })
    await screen.findByTestId('consoles-list')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.getByTestId('route-location').textContent).toBe('/')
    expect(linkedChat()).toBe('none')
  })
})
