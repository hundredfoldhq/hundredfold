import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCallback, useState } from 'react'

// The rail's Calendar item is a section with a sidebar of its own, as Consoles is. The harness wires the rail, the
// sidebar column and the section as the workspace page does (routes/chat/page.tsx).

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
        return { notesEnabled: false, calendarEnabled: features.calendarEnabled }
      },
    },
  }
})
vi.mock('@/lib/route-prefetch', () => ({ prefetchRoute: vi.fn() }))

import { NavRibbon } from '@/components/pill-nav'
import { MobileTabBar } from '@/components/chat/mobile-tab-bar'
import { CalendarSidebar } from '@/routes/calendar/calendar-sidebar'
import { SidebarDay } from '@/routes/calendar/chunks'
import { CALENDAR_SECTION, CHATS_SECTION, ShellSectionProvider, rememberSidebarSection } from '@/components/shell/shell-section'
import { SidebarColumn } from '@/routes/chat/sidebar-column'
import { toggleWorkspaceSidebar, useWorkspaceSection } from '@/routes/chat/use-workspace-section'
import { createSplitLayout } from '@/routes/chat/layout/split-layout'

const LAYOUT = createSplitLayout(['chat-a'], 'chat-a')
let path = ''
let historyState: unknown

function Where() {
  const location = useLocation()
  path = `${location.pathname}${location.search}`
  historyState = location.state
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
const railItem = () => within(nav()).findByLabelText('Calendar')
const rail = (name: string) => within(nav()).getByLabelText(name)
const sidebar = () => screen.queryByRole('complementary', { name: 'Calendar' })
const columnOpen = () => document.querySelector('[data-chat-list-column]')?.getAttribute('data-chat-list-column')
const chatsShown = () => columnOpen() === 'open' && screen.getByTestId('chat-list').closest('[hidden]') === null
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

// The sidebar's day is a chunk of its own. Fetched by the first test that opens it, its transform on a loaded host can outlast that test's wait.
beforeAll(() => SidebarDay.preload(), 60_000)

beforeEach(() => {
  localStorage.clear()
  features.calendarEnabled = true
  features.fails = false
  features.reads = 0
  path = ''
})

describe('the rail\'s Calendar item', () => {
  it('is a button after Consoles, not a link to /calendar, and switches the sidebar alone', async () => {
    renderWorkspace()
    const item = await railItem()
    expect(item.tagName).toBe('BUTTON')
    expect(document.querySelector('nav[aria-label="Primary"] a[href="/calendar"]')).toBeNull()
    const labels = [...nav().querySelectorAll('[data-rail-row]')].map((row) => row.getAttribute('aria-label'))
    expect(labels.slice(0, 5)).toEqual(['Search or run a command', 'Chat', 'Consoles', 'Calendar', 'Todos'])

    fireEvent.click(item)

    expect(sidebar()).toBeTruthy()
    expect(chatsShown()).toBe(false)
    expect(item.getAttribute('aria-current')).toBe('page')
    expect(rail('Chat').getAttribute('aria-current')).toBeNull()
    expect(path).toBe('/?session=chat-a')
    expect(await screen.findByTestId('time-grid')).toBeTruthy()

    fireEvent.click(rail('Chat'))
    expect(sidebar()).toBeNull()
    expect(chatsShown()).toBe(true)
  })

  it('keeps the Calendar sidebar while a rail page is opened', async () => {
    renderWorkspace()
    fireEvent.click(await railItem())
    fireEvent.click(rail('Organization'))
    expect(path).toBe('/org')
    expect(sidebar()).toBeTruthy()
    expect(rail('Calendar').getAttribute('aria-current')).toBe('page')
  })

  it('has the rail\'s top toggle fold the Calendar sidebar, apart from the chat list', async () => {
    renderWorkspace()
    fireEvent.click(await railItem())
    fireEvent.click(screen.getByLabelText('Hide calendar'))
    expect(columnOpen()).toBe('closed')
    expect(screen.getByLabelText('Show calendar').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(rail('Chat'))
    expect(chatsShown()).toBe(true)
    // Picking it again opens it.
    fireEvent.click(rail('Calendar'))
    expect(columnOpen()).toBe('open')
  })

  it('has View all pinned in the sidebar, a link to the calendar tab that goes straight to its address', async () => {
    renderWorkspace()
    fireEvent.click(await railItem())
    const viewAll = screen.getByRole('link', { name: 'View all: open the Calendar tab' })
    expect(viewAll.getAttribute('href')).toBe('/?open=calendar')
    fireEvent.click(viewAll)
    expect(path).toBe('/calendar')
  })

  it('outside the workspace is a link to the chat route that asks for the section', async () => {
    renderAt('/limits', <NavRibbon />)
    const item = await railItem()
    expect(item.getAttribute('href')).toBe('/')
    fireEvent.click(item)
    expect(path).toBe('/')
    expect(historyState).toEqual({ section: CALENDAR_SECTION })
  })

  it('opens the workspace on the section a link asked for, and keeps it', async () => {
    renderWorkspace('/', { section: CALENDAR_SECTION })
    await railItem()
    expect(sidebar()).toBeTruthy()
    expect(localStorage.getItem('hundredfold-shell-sidebar')).toBe(CALENDAR_SECTION)
  })
})

describe('a remembered Calendar section', () => {
  it('is where a page address opens while the calendar is on', async () => {
    rememberSidebarSection(CALENDAR_SECTION)
    renderWorkspace('/todos')
    await railItem()
    expect(sidebar()).toBeTruthy()
  })

  it('opens on Chats once the calendar is off, with no Calendar item', async () => {
    rememberSidebarSection(CALENDAR_SECTION)
    features.calendarEnabled = false
    renderWorkspace('/todos')
    await waitFor(() => expect(sidebar()).toBeNull())
    expect(chatsShown()).toBe(true)
    expect(rail('Chat').getAttribute('aria-current')).toBe('page')
    expect(within(nav()).queryByLabelText('Calendar')).toBeNull()
    // The top toggle is the chat list's again.
    fireEvent.click(screen.getByLabelText('Hide chats'))
    expect(columnOpen()).toBe('closed')
  })

  it('opens on Chats when a link asks for it and the calendar is off', async () => {
    features.calendarEnabled = false
    renderWorkspace('/', { section: CALENDAR_SECTION })
    await waitFor(() => expect(chatsShown()).toBe(true))
    expect(sidebar()).toBeNull()
  })
})

describe('a failed feature read', () => {
  it('leaves the rail as it is with the calendar off', async () => {
    features.fails = true
    renderWorkspace()
    await waitFor(() => expect(features.reads).toBeGreaterThan(0))
    await settled()
    const labels = [...nav().querySelectorAll('[data-rail-row]')].map((row) => row.getAttribute('aria-label'))
    expect(labels.slice(0, 4)).toEqual(['Search or run a command', 'Chat', 'Consoles', 'Todos'])
  })

  it('leaves the phone bar as it is', async () => {
    features.fails = true
    renderAt('/', <MobileTabBar />)
    await waitFor(() => expect(features.reads).toBeGreaterThan(0))
    await settled()
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Chat', 'Todos', 'More'])
  })

  it('does not have the calendar claim it is switched off', async () => {
    features.fails = true
    renderAt('/', <CalendarSidebar />)
    await waitFor(() => expect(features.reads).toBeGreaterThan(0))
    await settled()
    expect(document.querySelector('[data-calendar-placeholder]')).toBeNull()
  })
})

describe('the phone bar with the calendar on', () => {
  it('holds Chat, Todos, Calendar and More, Calendar a link to its address', async () => {
    renderAt('/calendar', <MobileTabBar />)
    const calendar = await screen.findByRole('link', { name: 'Calendar' })
    expect(calendar.getAttribute('href')).toBe('/calendar')
    expect(calendar.getAttribute('aria-current')).toBe('page')
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Chat', 'Todos', 'Calendar', 'More'])
  })
})
