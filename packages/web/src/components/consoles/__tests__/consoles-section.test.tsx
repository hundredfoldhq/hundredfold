import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { useCallback, useState } from 'react'

// The Consoles rail item picks the Consoles section (plan D10): the workspace's sidebar becomes the consoles list
// and nothing else moves. The harness wires the rail, the sidebar column and the section exactly as the
// workspace page does (routes/chat/page.tsx), around a layout it never hands a setter to.

vi.mock('@/hooks/use-sessions', () => ({
  useSessions: () => ({ data: [{ id: 'term-1', title: 'gateway-host', source: 'terminal', engine: 'terminal', sourceRef: 'local' }], isLoading: false }),
  useSessionSearch: () => ({ data: undefined }),
  usePinnedSessions: () => ({ data: [] }),
  useUpdateSession: () => ({ mutateAsync: vi.fn() }),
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
import { createSplitLayout, showTab } from '@/routes/chat/layout/split-layout'
import { serializeSplitLayout } from '@/routes/chat/layout/split-layout-storage'

const LAYOUT = showTab(createSplitLayout(['chat-a', 'term-1', 'chat-b'], 'chat-a'), 'term-1')
const before = serializeSplitLayout(LAYOUT)
let seen: { address: string; layout: string }[] = []

function Workspace({ initialListOpen = true }: { initialListOpen?: boolean }) {
  const location = useLocation()
  const [layout] = useState(LAYOUT)
  const [listOpen, setListOpen] = useState(initialListOpen)
  const showChats = useCallback(() => setListOpen(true), [])
  const shell = useWorkspaceSection(location, layout, showChats)
  const chatsSection = shell.section === CHATS_SECTION
  const toggleSidebar = () => toggleWorkspaceSidebar(shell, () => setListOpen((open) => !open))
  const openListFromEdge = (next: boolean) => { if (next && !chatsSection) shell.pick(CHATS_SECTION); else setListOpen(next) }
  seen.push({ address: `${location.pathname}${location.search}`, layout: serializeSplitLayout(layout) })
  return (
    <ShellSectionProvider value={shell}>
      <NavRibbon listOpen={listOpen && chatsSection} onToggleList={toggleSidebar} />
      <SidebarColumn open={listOpen && chatsSection} viewport={{ width: 1440, height: 900 }} onOpenChange={openListFromEdge}>
        <div data-testid="chat-list">chats</div>
      </SidebarColumn>
    </ShellSectionProvider>
  )
}

function renderWorkspace(path = '/?session=chat-a', options: { state?: unknown; listOpen?: boolean } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[{ pathname: path.split('?')[0], search: path.includes('?') ? `?${path.split('?')[1]}` : '', state: options.state }]}>
        <Workspace initialListOpen={options.listOpen} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const nav = () => screen.getByRole('navigation', { name: 'Primary' })
const consolesItem = () => within(nav()).getByRole('button', { name: 'Consoles' })
const chatItem = () => within(nav()).getByLabelText('Chat')
const chatList = () => screen.getByTestId('chat-list')
const consolesList = () => screen.queryByRole('complementary', { name: 'Consoles' })
const columnOpen = () => document.querySelector('[data-chat-list-column]')?.getAttribute('data-chat-list-column')

beforeEach(() => {
  localStorage.clear()
  seen = []
})

describe('the Consoles section', () => {
  it('has a rail item, right after Chat, that is not a link', () => {
    renderWorkspace()
    const items = within(nav()).getAllByRole('link').map((el) => el.getAttribute('aria-label'))
    expect(items).not.toContain('Consoles')
    const rows = [...nav().querySelectorAll('[data-rail-row]')].map((el) => el.getAttribute('aria-label'))
    expect(rows.indexOf('Consoles')).toBe(rows.indexOf('Chat') + 1)
  })

  it('shows the consoles sidebar in place of the chat list, and only that', async () => {
    renderWorkspace()
    expect(consolesList()).toBeNull()
    fireEvent.click(consolesItem())
    expect(consolesList()).toBeTruthy()
    expect(await screen.findByRole('region', { name: 'gateway-host' })).toBeTruthy()
    expect(consolesItem().getAttribute('aria-current')).toBe('page')
    expect(chatItem().getAttribute('aria-current')).toBeNull()
    expect(columnOpen()).toBe('open')
    // The chat list stays mounted (it reports the order the workspace's shortcuts walk), hidden.
    expect(chatList().closest('[hidden]')).toBeTruthy()
    expect(new Set(seen.map((entry) => entry.address))).toEqual(new Set(['/?session=chat-a']))
    expect(new Set(seen.map((entry) => entry.layout))).toEqual(new Set([before]))
  })

  it('Chats → Consoles → Chats leaves the address, the tabs, their order and the focus as they were', () => {
    renderWorkspace()
    fireEvent.click(consolesItem())
    fireEvent.click(chatItem())
    expect(consolesList()).toBeNull()
    expect(chatList().closest('[hidden]')).toBeNull()
    expect(chatItem().getAttribute('aria-current')).toBe('page')
    fireEvent.click(consolesItem())
    fireEvent.click(chatItem())
    expect(seen.every((entry) => entry.address === '/?session=chat-a' && entry.layout === before)).toBe(true)
  })

  it('opens the consoles sidebar even when the chat list was folded, and its fold is its own', () => {
    renderWorkspace('/?session=chat-a', { listOpen: false })
    expect(columnOpen()).toBe('closed')
    fireEvent.click(consolesItem())
    expect(columnOpen()).toBe('open')
    expect(screen.getByLabelText('Hide consoles')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Hide consoles'))
    expect(columnOpen()).toBe('closed')
    // Still the Consoles section: its rail item reopens it.
    expect(consolesItem().getAttribute('aria-current')).toBe('page')
    fireEvent.click(consolesItem())
    expect(columnOpen()).toBe('open')
    // Picking Chats shows the chat list, as it does from a page section.
    fireEvent.click(chatItem())
    expect(columnOpen()).toBe('open')
  })

  it('a deep link to a console leaves the section on Chats (data-model)', () => {
    renderWorkspace('/?session=term-1')
    expect(chatItem().getAttribute('aria-current')).toBe('page')
    expect(consolesList()).toBeNull()
  })

  it('starts on Consoles when the rail outside the workspace asked for it', () => {
    renderWorkspace('/', { state: { section: CONSOLES_SECTION } })
    expect(consolesList()).toBeTruthy()
  })
})
