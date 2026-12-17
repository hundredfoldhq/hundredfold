import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCallback, useState } from 'react'

// A rail item that owns a sidebar (Chats, Consoles, Calendar) toggles it: pressed while its sidebar shows it folds the
// sidebar, pressed while folded it opens it, and pressed from another item it switches and keeps the sidebar open. The
// harness wires the rail, the sidebar column and the section as the workspace page does (routes/chat/page.tsx).

const features = vi.hoisted(() => ({ calendarEnabled: true as boolean, fails: false, reads: 0 }))
vi.mock('@/lib/calendar-api', async (importOriginal) => (await import('@/routes/calendar/__tests__/fixtures')).calendarApiStub(importOriginal))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getFeatures: async () => {
        features.reads += 1
        if (features.fails) throw new Error('features unavailable')
        return { notesEnabled: false, calendarEnabled: features.calendarEnabled, staleChat: { enabled: false, tokenThreshold: 300000, staleAfterMinutes: 60 } }
      },
    },
  }
})
vi.mock('@/lib/route-prefetch', () => ({ prefetchRoute: vi.fn() }))
vi.mock('@/hooks/use-sessions', () => ({
  useSessions: () => ({ data: [], isLoading: false }),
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

import { NavRibbon } from '@/components/pill-nav'
import { CHATS_SECTION, ShellSectionProvider, activateRailSection, sectionSidebarShowing, CONSOLES_SECTION, CALENDAR_SECTION, type ShellSection } from '@/components/shell/shell-section'
import { SidebarColumn } from '@/routes/chat/sidebar-column'
import { toggleWorkspaceSidebar, useWorkspaceSection } from '@/routes/chat/use-workspace-section'
import { createSplitLayout } from '@/routes/chat/layout/split-layout'

const LAYOUT = createSplitLayout(['chat-a'], 'chat-a')
let path = ''

function Where() {
  const location = useLocation()
  path = `${location.pathname}${location.search}`
  return null
}

function Workspace() {
  const location = useLocation()
  const [layout] = useState(LAYOUT)
  const [listOpen, setListOpen] = useState(true)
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

function renderAt(address: string, children: React.ReactNode, state?: unknown) {
  const [pathname, query] = address.split('?')
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[{ pathname, search: query ? `?${query}` : '', state }]}>
        {children}
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const renderWorkspace = (address = '/?session=chat-a', state?: unknown) => renderAt(address, <Workspace />, state)

const nav = () => screen.getByRole('navigation', { name: 'Primary' })
const rail = (name: string) => within(nav()).getByLabelText(name)
const calendar = () => screen.queryByRole('complementary', { name: 'Calendar' })
const consoles = () => screen.queryByRole('complementary', { name: 'Consoles' })
const columnOpen = () => document.querySelector('[data-chat-list-column]')?.getAttribute('data-chat-list-column')
const chatsShown = () => columnOpen() === 'open' && screen.getByTestId('chat-list').closest('[hidden]') === null
const current = (name: string) => rail(name).getAttribute('aria-current')

beforeEach(() => {
  localStorage.clear()
  features.calendarEnabled = true
  features.fails = false
  features.reads = 0
  path = ''
})

// Which sidebar is showing, as the user sees it.
const showing = () => (chatsShown() ? 'chats' : calendar() && columnOpen() === 'open' ? 'calendar' : consoles() && columnOpen() === 'open' ? 'consoles' : 'none')

describe('a rail item that owns a sidebar', () => {
  it('Chats folds the chat list when pressed while it shows, and opens it again', async () => {
    renderWorkspace()
    await screen.findByLabelText('Calendar')
    expect(showing()).toBe('chats')
    fireEvent.click(rail('Chat'))
    expect(columnOpen()).toBe('closed')
    expect(current('Chat')).toBe('page')
    fireEvent.click(rail('Chat'))
    expect(showing()).toBe('chats')
    expect(path).toBe('/?session=chat-a')
  })

  it('Consoles folds its sidebar when pressed while it shows, and opens it again', async () => {
    renderWorkspace()
    fireEvent.click(rail('Consoles'))
    expect(showing()).toBe('consoles')
    fireEvent.click(rail('Consoles'))
    expect(columnOpen()).toBe('closed')
    expect(current('Consoles')).toBe('page')
    fireEvent.click(rail('Consoles'))
    expect(showing()).toBe('consoles')
  })

  it('Calendar folds its sidebar when pressed while it shows, and opens it again', async () => {
    renderWorkspace()
    fireEvent.click(await within(nav()).findByLabelText('Calendar'))
    expect(showing()).toBe('calendar')
    fireEvent.click(rail('Calendar'))
    expect(columnOpen()).toBe('closed')
    expect(current('Calendar')).toBe('page')
    fireEvent.click(rail('Calendar'))
    expect(showing()).toBe('calendar')
  })

  it('switches to another item and keeps the sidebar open, folded or not', async () => {
    renderWorkspace()
    fireEvent.click(await within(nav()).findByLabelText('Calendar'))
    fireEvent.click(rail('Consoles'))
    expect(showing()).toBe('consoles')
    fireEvent.click(rail('Chat'))
    expect(showing()).toBe('chats')
    // Folded, another item opens its own sidebar rather than folding anything.
    fireEvent.click(rail('Chat'))
    expect(columnOpen()).toBe('closed')
    fireEvent.click(rail('Calendar'))
    expect(showing()).toBe('calendar')
  })

  it('is the same fold as the top toggle: either control undoes the other', async () => {
    renderWorkspace()
    fireEvent.click(rail('Consoles'))
    fireEvent.click(rail('Consoles'))
    expect(screen.getByLabelText('Show consoles').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByLabelText('Show consoles'))
    expect(showing()).toBe('consoles')
    fireEvent.click(rail('Consoles'))
    expect(columnOpen()).toBe('closed')
  })

  it('keeps each section\'s fold apart from the chat list\'s', async () => {
    renderWorkspace()
    fireEvent.click(rail('Chat'))
    expect(columnOpen()).toBe('closed')
    fireEvent.click(rail('Consoles'))
    expect(showing()).toBe('consoles')
    fireEvent.click(rail('Consoles'))
    fireEvent.click(rail('Chat'))
    expect(showing()).toBe('chats')
  })

  it('leaves a page item alone: it opens its tab and keeps the sidebar, folded or open', async () => {
    renderWorkspace()
    fireEvent.click(rail('Consoles'))
    fireEvent.click(rail('Organization'))
    expect(path).toBe('/org')
    expect(showing()).toBe('consoles')
    fireEvent.click(rail('Todos'))
    expect(showing()).toBe('consoles')
    expect(current('Consoles')).toBe('page')
  })

  it('does not fold on a modified click, which leaves the item to the browser', async () => {
    renderWorkspace()
    fireEvent.click(rail('Chat'), { metaKey: true })
    expect(showing()).toBe('chats')
  })
})

describe('activateRailSection', () => {
  const shell = (over: Partial<ShellSection>): ShellSection => ({ section: CHATS_SECTION, pick: vi.fn(), addressOf: (href) => href, ...over })

  it('toggles when the item\'s own sidebar shows, picks otherwise', () => {
    const toggle = vi.fn()
    const cases: Array<[Partial<ShellSection>, string, boolean, boolean]> = [
      [{ section: CHATS_SECTION }, CHATS_SECTION, true, true],
      [{ section: CHATS_SECTION }, CHATS_SECTION, false, false],
      [{ section: CONSOLES_SECTION, consolesOpen: true }, CONSOLES_SECTION, false, true],
      [{ section: CONSOLES_SECTION, consolesOpen: false }, CONSOLES_SECTION, true, false],
      [{ section: CONSOLES_SECTION }, CONSOLES_SECTION, false, true],
      [{ section: CALENDAR_SECTION, calendarOpen: true }, CALENDAR_SECTION, false, true],
      [{ section: CALENDAR_SECTION, calendarOpen: false }, CALENDAR_SECTION, false, false],
      [{ section: CHATS_SECTION }, CONSOLES_SECTION, true, false],
      [{ section: CONSOLES_SECTION, consolesOpen: true }, CHATS_SECTION, false, false],
    ]
    for (const [over, target, chatsOpen, toggles] of cases) {
      const s = shell(over)
      toggle.mockClear()
      activateRailSection(s, target, chatsOpen, toggle)
      expect(toggle).toHaveBeenCalledTimes(toggles ? 1 : 0)
      expect(s.pick).toHaveBeenCalledTimes(toggles ? 0 : 1)
      expect(sectionSidebarShowing(s, target, chatsOpen)).toBe(toggles)
    }
  })

  it('picks when there is no toggle to call', () => {
    const s = shell({})
    activateRailSection(s, CHATS_SECTION, true, undefined)
    expect(s.pick).toHaveBeenCalledWith(CHATS_SECTION)
  })
})
