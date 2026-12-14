import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom'
import { useCallback, useState } from 'react'

// A page in the rail (Todos, Org, ...) only opens or focuses that page's tab. The sidebar that was showing stays,
// and so does the active rail item, so nothing shifts (plan D10, revised). The harness wires the rail, the sidebar
// column and the section exactly as the workspace page does (routes/chat/page.tsx).

vi.mock('@/hooks/use-sessions', () => ({
  useSessions: () => ({ data: [{ id: 'term-1', title: 'gateway-host', source: 'terminal', engine: 'terminal', sourceRef: 'local' }], isLoading: false }),
  useSessionSearch: () => ({ data: undefined }),
  usePinnedSessions: () => ({ data: [] }),
  useUpdateSession: () => ({ mutateAsync: vi.fn().mockResolvedValue(undefined) }),
}))
vi.mock('@/hooks/use-pins', () => ({ usePins: () => ({ data: new Set<string>() }) }))
vi.mock('@/lib/api-terminals', () => ({
  terminalsApi: {
    listTerminalHosts: () => Promise.resolve({ enabled: true, hosts: [{ id: 'local', label: 'gateway-host', kind: 'local' }], problems: [] }),
    createTerminal: vi.fn(),
  },
}))
vi.mock('@/lib/route-prefetch', () => ({ prefetchRoute: vi.fn() }))

import { NavRibbon } from '@/components/pill-nav'
import { CHATS_SECTION, CONSOLES_SECTION, ShellSectionProvider } from '@/components/shell/shell-section'
import { SidebarColumn } from '@/routes/chat/sidebar-column'
import { toggleWorkspaceSidebar, useWorkspaceSection } from '@/routes/chat/use-workspace-section'
import { createSplitLayout } from '@/routes/chat/layout/split-layout'

const LAYOUT = createSplitLayout(['chat-a'], 'chat-a')
let navigate: NavigateFunction = () => {}
let path = ''

function Workspace({ initialListOpen = true }: { initialListOpen?: boolean }) {
  const location = useLocation()
  navigate = useNavigate()
  path = `${location.pathname}${location.search}`
  const [layout] = useState(LAYOUT)
  const [listOpen, setListOpen] = useState(initialListOpen)
  const showChats = useCallback(() => setListOpen(true), [])
  const shell = useWorkspaceSection(location, layout, showChats)
  const chatsSection = shell.section === CHATS_SECTION
  const toggleSidebar = () => toggleWorkspaceSidebar(shell, () => setListOpen((open) => !open))
  return (
    <ShellSectionProvider value={shell}>
      <NavRibbon listOpen={listOpen && chatsSection} onToggleList={toggleSidebar} />
      <SidebarColumn open={listOpen && chatsSection} viewport={{ width: 1440, height: 900 }} onOpenChange={setListOpen}>
        <div data-testid="chat-list">chats</div>
      </SidebarColumn>
    </ShellSectionProvider>
  )
}

function renderWorkspace(initial = '/?session=chat-a', options: { state?: unknown; listOpen?: boolean } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const [pathname, query] = initial.split('?')
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[{ pathname, search: query ? `?${query}` : '', state: options.state }]}>
        <Workspace initialListOpen={options.listOpen} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const nav = () => screen.getByRole('navigation', { name: 'Primary' })
const rail = (name: string) => within(nav()).getByLabelText(name)
const chatList = () => screen.getByTestId('chat-list')
const consolesList = () => screen.queryByRole('complementary', { name: 'Consoles' })
const columnOpen = () => document.querySelector('[data-chat-list-column]')?.getAttribute('data-chat-list-column')
/** Whether the chat list is the visible sidebar: open column, list not hidden behind the consoles. */
const chatsShown = () => columnOpen() === 'open' && chatList().closest('[hidden]') === null
const current = (name: string) => rail(name).getAttribute('aria-current')

beforeEach(() => {
  localStorage.clear()
  path = ''
})

describe('opening a page from the rail', () => {
  it('from Chats keeps the chat list and Chats as the active item', () => {
    renderWorkspace()
    fireEvent.click(rail('Todos'))
    expect(path).toBe('/todos')
    expect(chatsShown()).toBe(true)
    expect(consolesList()).toBeNull()
    expect(current('Chat')).toBe('page')
    expect(current('Todos')).toBeNull()
  })

  it('from Consoles keeps the consoles sidebar and Consoles as the active item', async () => {
    renderWorkspace()
    fireEvent.click(rail('Consoles'))
    fireEvent.click(rail('Organization'))
    expect(path).toBe('/org')
    expect(consolesList()).toBeTruthy()
    expect(await screen.findByRole('region', { name: 'gateway-host' })).toBeTruthy()
    expect(columnOpen()).toBe('open')
    expect(current('Consoles')).toBe('page')
    expect(current('Chat')).toBeNull()
    expect(current('Organization')).toBeNull()
  })

  it('does not reopen a chat list the user folded', () => {
    renderWorkspace('/?session=chat-a', { listOpen: false })
    expect(columnOpen()).toBe('closed')
    fireEvent.click(rail('Todos'))
    expect(columnOpen()).toBe('closed')
    expect(current('Chat')).toBe('page')
  })

  it('does not reopen a consoles list the user folded', () => {
    renderWorkspace()
    fireEvent.click(rail('Consoles'))
    fireEvent.click(screen.getByLabelText('Hide consoles'))
    expect(columnOpen()).toBe('closed')
    fireEvent.click(rail('Organization'))
    expect(columnOpen()).toBe('closed')
    expect(current('Consoles')).toBe('page')
  })

  it('still lets Chats and Consoles switch the sidebar from a page', () => {
    renderWorkspace()
    fireEvent.click(rail('Todos'))
    fireEvent.click(rail('Consoles'))
    expect(consolesList()).toBeTruthy()
    expect(current('Consoles')).toBe('page')
    fireEvent.click(rail('Organization'))
    expect(consolesList()).toBeTruthy()
    fireEvent.click(rail('Chat'))
    expect(chatsShown()).toBe(true)
    expect(current('Chat')).toBe('page')
  })

  it('keeps the sidebar across focusing another page, browser back and forward', () => {
    renderWorkspace()
    fireEvent.click(rail('Todos'))
    fireEvent.click(rail('Organization'))
    act(() => { void navigate(-1) })
    expect(path).toBe('/todos')
    expect(chatsShown()).toBe(true)
    act(() => { void navigate(-1) })
    expect(path).toBe('/?session=chat-a')
    expect(chatsShown()).toBe(true)
    act(() => { void navigate(1) })
    act(() => { void navigate(1) })
    expect(path).toBe('/org')
    expect(chatsShown()).toBe(true)
    expect(current('Chat')).toBe('page')
  })

  it('keeps the consoles sidebar across back and forward between pages', () => {
    renderWorkspace()
    fireEvent.click(rail('Consoles'))
    fireEvent.click(rail('Todos'))
    fireEvent.click(rail('Organization'))
    act(() => { void navigate(-1) })
    act(() => { void navigate(1) })
    expect(consolesList()).toBeTruthy()
    expect(current('Consoles')).toBe('page')
  })

  it('the rail toggle folds the sidebar that is showing, from a page too', () => {
    renderWorkspace()
    fireEvent.click(rail('Todos'))
    fireEvent.click(screen.getByLabelText('Hide chats'))
    expect(columnOpen()).toBe('closed')
    expect(path).toBe('/todos')
    expect(current('Chat')).toBe('page')
    fireEvent.click(screen.getByLabelText('Show chats'))
    expect(chatsShown()).toBe(true)
  })
})

describe('landing on a page address', () => {
  it('shows Chats when no sidebar was used before', () => {
    renderWorkspace('/todos')
    expect(chatsShown()).toBe(true)
    expect(current('Chat')).toBe('page')
    expect(current('Todos')).toBeNull()
  })

  it('shows the last used sidebar after a reload', () => {
    const first = renderWorkspace()
    fireEvent.click(rail('Consoles'))
    fireEvent.click(rail('Todos'))
    first.unmount()
    renderWorkspace('/todos')
    expect(consolesList()).toBeTruthy()
    expect(current('Consoles')).toBe('page')
  })

  it('shows Chats after a reload when Chats was the last sidebar used', () => {
    const first = renderWorkspace()
    fireEvent.click(rail('Consoles'))
    fireEvent.click(rail('Chat'))
    fireEvent.click(rail('Todos'))
    first.unmount()
    renderWorkspace('/org')
    expect(chatsShown()).toBe(true)
    expect(consolesList()).toBeNull()
  })

  it('shows Chats at the chat address whatever was used last (Consoles has no address)', () => {
    localStorage.setItem('hundredfold-shell-sidebar', CONSOLES_SECTION)
    renderWorkspace('/?session=chat-a')
    expect(chatsShown()).toBe(true)
    expect(consolesList()).toBeNull()
  })

  it('keeps the last sidebar picked when the chat address opens in between', () => {
    const first = renderWorkspace()
    fireEvent.click(rail('Consoles'))
    first.unmount()
    const chatAddress = renderWorkspace('/?session=chat-a')
    expect(chatsShown()).toBe(true)
    chatAddress.unmount()
    renderWorkspace('/todos')
    expect(consolesList()).toBeTruthy()
    expect(current('Consoles')).toBe('page')
  })

  it('ignores a stored value it does not know', () => {
    localStorage.setItem('hundredfold-shell-sidebar', '/todos')
    renderWorkspace('/todos')
    expect(chatsShown()).toBe(true)
    expect(current('Chat')).toBe('page')
  })
})
