import "@/test/preload-menus"
import "@/test/preload-dialogs"
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
// The harness first: its mocks (the gateway, the API, the sidebar) must be in place before the page loads.
import { apiMocks, chatTabsMock, gateway, renderRoute, seededChatTabs, sessionIds } from './multi-pane-page-harness'
import { WorkspaceShell } from '@/components/shell/workspace-shell'
import MorePage from '@/routes/more/page'
import ChatPageWrapper from '../page'
import { loadSplitLayout } from '../layout/split-layout-storage'
import { focusedGroup, groupsOf } from '../layout/split-layout'
import { viewTabId } from '../layout/view-tab'
import { LEGACY_MOBILE_TABS_STORAGE_KEY } from '../phone-strip'
import { seedLayout, setViewport } from './todos-tab-page-support'

// What a tab draws is DocView's business; here it says which tab is drawn and the state the workspace hands it.
vi.mock('@/components/chat/doc-view', async () => {
  const { useTabState } = await import('@/components/shell/tabs/tab-state')
  return {
    DocView: function DocViewProbe({ doc }: { doc: { kind: string; tabId?: string } }) {
      const state = useTabState(doc.tabId ?? '')
      return <div data-testid="doc-view-probe" data-doc-tab={doc.tabId ?? doc.kind} data-tab-state={JSON.stringify(state ?? null)} />
    },
  }
})

const VIEW_TAB = viewTabId({ url: '/api/files/f1', name: 'shot.png' })
const stored = () => loadSplitLayout(localStorage)
const storedTabs = () => groupsOf(stored()).map((group) => group.tabs)
const address = () => screen.getByTestId('route-location').textContent
const stripIds = () => [...document.querySelectorAll('[data-mobile-session-tab]')].map((node) => node.getAttribute('data-mobile-session-tab'))
const stripTab = (id: string) => document.querySelector<HTMLElement>(`[data-mobile-session-tab="${id}"]`)!
const activeStripTab = () => document.querySelector('[data-mobile-session-tab][aria-selected="true"]')?.getAttribute('data-mobile-session-tab') ?? null
const bottomBar = () => within(screen.getByRole('navigation', { name: 'Primary' }))
const chatPanes = () => [...document.querySelectorAll<HTMLElement>('[data-chat-pane-session]')].map((node) => node.dataset.chatPaneSession)
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 80)))

/** The app's own shell around the page: the workspace takes every address a tab owns, and `/more` draws its sheet over it. */
function renderShell(initialEntries: string[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={initialEntries} initialIndex={initialEntries.length - 1}>
        <Routes>
          <Route element={<WorkspaceShell workspace={<ChatPageWrapper />} />}>
            <Route path="/more" element={<MorePage />} />
            <Route path="*" element={<div data-testid="outlet-page" />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the phone holds every kind of tab in one strip', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    // The open-chats list the page restores from would pull the route to its first chat: this suite starts with none.
    chatTabsMock.tabs = []
    apiMocks.getFeatures.mockImplementation(async () => ({ notesEnabled: true, staleChat: { enabled: false, tokenThreshold: 300000, staleAfterMinutes: 60 } }))
    setViewport(390, 844)
  })

  it('(a) lists a mixed layout in reading order, with the layout\'s focused tab in front', async () => {
    seedLayout([
      { tabs: ['a', 'todos:'] },
      { tabs: ['app:settings', 'b'], activeTab: 'app:settings' },
      { tabs: [VIEW_TAB] },
    ], { focused: 1 })
    renderRoute('/settings')

    await waitFor(() => expect(stripIds()).toEqual(['a', 'todos:', 'app:settings', 'b', VIEW_TAB]))
    expect(activeStripTab()).toBe('app:settings')
    // The one pane draws the tab in front, and nothing else.
    await waitFor(() => expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('app:settings'))
    expect(chatPanes()).toEqual([])
  })

  it('(a) leads with the pinned tabs, of any kind', async () => {
    seedLayout([{ tabs: ['a', 'b'] }, { tabs: ['todos:'] }], { pinned: ['todos:'] })
    renderRoute('/?session=a')
    await waitFor(() => expect(stripIds()).toEqual(['todos:', 'a', 'b']))
    expect(activeStripTab()).toBe('a')
  })

  it('(b) opens or focuses the tab of each section, and changes nothing else in the stored layout', async () => {
    // A page in front: the bottom bar stands over the bar's own destinations (on a chat the composer owns the bottom).
    seedLayout([{ tabs: ['a'] }, { tabs: ['app:settings', 'b'], activeTab: 'app:settings' }], { focused: 1 })
    renderShell(['/settings'])
    await waitFor(() => expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('app:settings'))
    await settled()
    const before = stored()

    fireEvent.click(bottomBar().getByRole('link', { name: 'Todos' }))
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('todos:'))
    await waitFor(() => expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('todos'))

    fireEvent.click(bottomBar().getByRole('link', { name: 'Notes' }))
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:notes'))

    fireEvent.click(bottomBar().getByRole('link', { name: 'More' }))
    const sheet = await screen.findByRole('dialog', { name: 'More' })
    fireEvent.click(within(sheet).getByRole('link', { name: 'Cron' }))
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:cron'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull())

    // Todos again only focuses it: the tab is already there.
    fireEvent.click(bottomBar().getByRole('link', { name: 'Todos' }))
    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('todos:'))

    const after = stored()
    expect(groupsOf(after)[0]).toEqual(groupsOf(before)[0])
    expect(groupsOf(after).map((group) => group.id)).toEqual(groupsOf(before).map((group) => group.id))
    expect(focusedGroup(after)!.id).toBe(focusedGroup(before)!.id)
    expect([...focusedGroup(after)!.tabs].sort()).toEqual(['app:cron', 'app:notes', 'app:settings', 'b', 'todos:'])
    expect(after.pinned).toEqual(before.pinned)
  })

  it('(b) opens the More sheet over the tab in front, and closing it returns to that tab\'s address', async () => {
    seedLayout([{ tabs: ['app:settings', 'a'], activeTab: 'app:settings' }])
    renderShell(['/settings', '/more'])
    const sheet = await screen.findByRole('dialog', { name: 'More' })
    // The layout is still drawn under it: the sheet is no page of its own. The sheet can open a render before the
    // tab under it is drawn, so the tab is waited for.
    await waitFor(() => expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('app:settings'))
    expect(screen.queryByTestId('outlet-page')).toBeNull()
    expect(within(sheet).getByRole('link', { name: 'Organization' })).toBeTruthy()

    fireEvent.keyDown(sheet, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('app:settings'))
    expect(storedTabs()).toEqual([['app:settings', 'a']])
  })

  it('(c) opens a deep link to a Settings section as the Settings tab in the one pane', async () => {
    seedLayout([{ tabs: ['a'] }])
    renderRoute('/settings/engines')

    await waitFor(() => expect(focusedGroup(stored())!.activeTab).toBe('app:settings'))
    expect(stored().tabState).toEqual({ 'app:settings': { section: 'engines' } })
    await waitFor(() => expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('app:settings'))
    expect(screen.getByTestId('doc-view-probe').dataset.tabState).toBe(JSON.stringify({ section: 'engines' }))
    expect(address()).toBe('/settings/engines')
    expect(chatPanes()).toEqual([])
  })

  it('(d) closing a page tab in front focuses its neighbour and replaces the history entry', async () => {
    seedLayout([{ tabs: ['app:settings', 'a', 'b'], activeTab: 'app:settings' }])
    renderRoute(['/?session=b', '/settings'])
    await waitFor(() => expect(activeStripTab()).toBe('app:settings'))

    fireEvent.click(screen.getByRole('button', { name: 'Close Settings' }))

    await waitFor(() => expect(storedTabs()).toEqual([['a', 'b']]))
    expect(focusedGroup(stored())!.activeTab).toBe('a')
    await waitFor(() => expect(address()).toBe('/?session=a'))
    await waitFor(() => expect(chatPanes()).toEqual(['a']))
    // Replaced: Back goes to the entry before the closed tab's, not to it.
    fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
    await waitFor(() => expect(address()).toBe('/?session=b'))
  })

  it('(d) closing the chat in front focuses its neighbour and replaces the history entry', async () => {
    seedLayout([{ tabs: ['a', 'b', 'todos:'], activeTab: 'b' }])
    renderRoute(['/?session=c', '/?session=b'])
    await waitFor(() => expect(activeStripTab()).toBe('b'))

    fireEvent.click(stripTab('b').parentElement!.querySelector<HTMLElement>('[data-mobile-session-tab-close]')!)

    await waitFor(() => expect(storedTabs()).toEqual([['a', 'todos:']]))
    await waitFor(() => expect(address()).toBe('/?session=a'))
    await waitFor(() => expect(activeStripTab()).toBe('a'))
    fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
    await waitFor(() => expect(address()).toBe('/?session=c'))
  })

  it('(d) closing the chat in front closes it when its neighbour is a tab with its own address', async () => {
    chatTabsMock.tabs = seededChatTabs().filter((tab) => tab.sessionId === 'a' || tab.sessionId === 'b')
    seedLayout([{ tabs: ['a', 'todos:', 'b'], activeTab: 'a' }])
    renderRoute(['/?session=c', '/?session=a'])
    await waitFor(() => expect(activeStripTab()).toBe('a'))

    fireEvent.click(stripTab('a').parentElement!.querySelector<HTMLElement>('[data-mobile-session-tab-close]')!)

    await waitFor(() => expect(address()).toBe('/todos'))
    await settled()
    expect(storedTabs()).toEqual([['todos:', 'b']])
    expect(focusedGroup(stored())!.activeTab).toBe('todos:')
    await waitFor(() => expect(activeStripTab()).toBe('todos:'))
    fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
    await waitFor(() => expect(address()).toBe('/?session=c'))
  })

  it('(d) closing the last chat leaves its page neighbour alone in front, adding no pane', async () => {
    chatTabsMock.tabs = seededChatTabs().filter((tab) => tab.sessionId === 'a')
    seedLayout([{ tabs: ['a', 'app:settings'], activeTab: 'a' }])
    renderRoute(['/?session=c', '/?session=a'])
    await waitFor(() => expect(activeStripTab()).toBe('a'))

    fireEvent.click(stripTab('a').parentElement!.querySelector<HTMLElement>('[data-mobile-session-tab-close]')!)

    await waitFor(() => expect(address()).toBe('/settings'))
    await settled()
    expect(storedTabs()).toEqual([['app:settings']])
    await waitFor(() => expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('app:settings'))
    fireEvent.click(screen.getByRole('button', { name: 'Test browser back' }))
    await waitFor(() => expect(address()).toBe('/?session=c'))
  })

  it('(d) a chat closed beside a page tab opens again from the list', async () => {
    chatTabsMock.tabs = seededChatTabs().filter((tab) => tab.sessionId === 'a')
    seedLayout([{ tabs: ['a', 'app:settings'], activeTab: 'a' }])
    renderRoute(['/?session=c', '/?session=a'])
    await waitFor(() => expect(activeStripTab()).toBe('a'))
    fireEvent.click(stripTab('a').parentElement!.querySelector<HTMLElement>('[data-mobile-session-tab-close]')!)
    await waitFor(() => expect(address()).toBe('/settings'))
    await settled()

    fireEvent.click(screen.getAllByTestId('list-row-a').at(-1)!)

    await waitFor(() => expect(address()).toBe('/?session=a'))
    await waitFor(() => expect(storedTabs().flat()).toContain('a'))
    await waitFor(() => expect(activeStripTab()).toBe('a'))
    await waitFor(() => expect(chatPanes()).toEqual(['a']))
  })

  it('(e) moves the chats the phone kept in its own store into the layout, then forgets the store', async () => {
    seedLayout([{ tabs: ['a', 'b'] }])
    localStorage.setItem(LEGACY_MOBILE_TABS_STORAGE_KEY, JSON.stringify({ version: 1, sessionIds: ['b', 'c', 'd'] }))
    renderRoute('/?session=a')

    await waitFor(() => expect(storedTabs()).toEqual([['a', 'b', 'c', 'd']]))
    expect(focusedGroup(stored())!.activeTab).toBe('a')
    expect(localStorage.getItem(LEGACY_MOBILE_TABS_STORAGE_KEY)).toBeNull()
    await waitFor(() => expect(stripIds()).toEqual(['a', 'b', 'c', 'd']))
  })

  it('(f) keeps a desktop layout\'s panes through a resize to phone width and back', async () => {
    setViewport(1440, 900)
    seedLayout([{ tabs: ['a'] }, { tabs: ['app:settings', 'b'], activeTab: 'b' }, { tabs: ['c'] }], { focused: 1 })
    renderRoute('/?session=b')
    await waitFor(() => expect([...chatPanes()].sort()).toEqual(['a', 'b', 'c']))
    await settled()
    const desktop = storedTabs()

    act(() => { setViewport(390, 844); window.dispatchEvent(new Event('resize')) })
    await waitFor(() => expect(stripIds()).toEqual(['a', 'app:settings', 'b', 'c']))
    fireEvent.click(stripTab('c'))
    await waitFor(() => expect(activeStripTab()).toBe('c'))
    fireEvent.click(stripTab('app:settings'))
    await waitFor(() => expect(screen.getByTestId('doc-view-probe').dataset.docTab).toBe('app:settings'))
    expect(storedTabs()).toEqual(desktop)

    act(() => { setViewport(1440, 900); window.dispatchEvent(new Event('resize')) })
    await waitFor(() => expect([...chatPanes()].sort()).toEqual(['a', 'b', 'c']))
    expect(storedTabs()).toEqual(desktop)
  })

  it('opens New chat as a tab of the layout, in front, its composer the one pane', async () => {
    // The open-chats list as the app has it on a chat's address: that chat, opened.
    chatTabsMock.tabs = seededChatTabs().filter((tab) => tab.sessionId === 'a')
    seedLayout([{ tabs: ['a', 'app:settings'], activeTab: 'a' }])
    renderRoute('/?session=a')
    await waitFor(() => expect(chatPanes()).toEqual(['a']))
    await waitFor(() => expect(stripIds()).toEqual(['app:settings', 'a']))

    fireEvent.click(screen.getAllByRole('button', { name: 'New chat' })[1])

    await waitFor(() => expect(activeStripTab()).toMatch(/^new:/))
    expect(stripIds()).toEqual(['app:settings', 'a', activeStripTab()])
    expect(focusedGroup(stored())!.activeTab).toBe(activeStripTab())
    await waitFor(() => expect(chatPanes()).toEqual(['new']))
    expect(document.querySelector('[data-chat-mobile-header]')!.textContent).toContain('New chat')
  })

  it('names the employee picked in a new chat tab under the header, as the route composer does', async () => {
    apiMocks.getOrg.mockResolvedValue({
      employees: [{ name: 'lead-developer', displayName: 'Lead Developer', department: 'platform', rank: 'senior', engine: 'claude', model: 'opus', persona: 'Builds the platform.' }],
    } as never)
    try {
      chatTabsMock.tabs = seededChatTabs().filter((tab) => tab.sessionId === 'a')
      seedLayout([{ tabs: ['a', 'app:settings'], activeTab: 'a' }])
      renderRoute('/?session=a')
      await waitFor(() => expect(chatPanes()).toEqual(['a']))
      await waitFor(() => expect(stripIds()).toEqual(['app:settings', 'a']))
      fireEvent.click(screen.getAllByRole('button', { name: 'New chat' })[1])
      await waitFor(() => expect(activeStripTab()).toMatch(/^new:/))

      fireEvent.click(await screen.findByRole('option', { name: /Lead Developer/ }))

      await waitFor(() => expect(document.querySelector('[data-chat-mobile-employee]')?.textContent).toBe('Lead Developer'))
    } finally {
      apiMocks.getOrg.mockReset()
      apiMocks.getOrg.mockImplementation(async () => ({ employees: [] }))
    }
  })
})
