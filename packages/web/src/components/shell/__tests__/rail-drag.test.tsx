import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { useCallback, useState } from 'react'

// Every rail item that is a destination is dragged into the tab area to open it as a tab (components/pill-nav.tsx): the
// payload is a tab drag from no strip, the same the calendar's View all writes. A click is as it was.

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getFeatures: async () => ({ notesEnabled: true, calendarEnabled: true, staleChat: { enabled: false, tokenThreshold: 300000, staleAfterMinutes: 60 } }),
    },
  }
})
vi.mock('@/lib/route-prefetch', () => ({ prefetchRoute: vi.fn() }))

import { NavRibbon } from '@/components/pill-nav'
import { CHATS_SECTION, CALENDAR_SECTION, CONSOLES_SECTION, ShellSectionProvider } from '@/components/shell/shell-section'
import { useWorkspaceSection } from '@/routes/chat/use-workspace-section'
import { createSplitLayout } from '@/routes/chat/layout/split-layout'
import { CALENDAR_TAB_ID, NEW_CHAT_DRAG_TAB_ID, TODOS_TAB_ID } from '@/routes/chat/layout/core-tab-ids'
import { PANE_TAB_DND_MIME, clearPaneTabDrag, readPaneTabDrop } from '@/routes/chat/layout/pane-tab-dnd'

const LAYOUT = createSplitLayout(['chat-a'], 'chat-a')
let path = ''

function Where() {
  path = useLocation().pathname
  return null
}

function Workspace() {
  const location = useLocation()
  const [layout] = useState(LAYOUT)
  const showChats = useCallback(() => undefined, [])
  const shell = useWorkspaceSection(location, layout, showChats)
  return (
    <ShellSectionProvider value={shell}>
      <NavRibbon listOpen onToggleList={() => undefined} />
      <output data-testid="section">{shell.section}</output>
    </ShellSectionProvider>
  )
}

function renderAt(address: string, children: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[address]}>
        {children}
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const nav = () => screen.getByRole('navigation', { name: 'Primary' })
const rows = () => [...nav().querySelectorAll<HTMLElement>('[data-rail-row]')]
const rail = (name: string) => within(nav()).getByLabelText(name)

function fakeDataTransfer() {
  const store: Record<string, string> = {}
  return {
    get types() { return Object.keys(store) },
    setData: (type: string, value: string) => { store[type] = value },
    getData: (type: string) => store[type] ?? '',
    effectAllowed: 'uninitialized',
  }
}

/** The tab that dragging `row` opens, or null for a row that cannot be dragged. */
function draggedTab(row: HTMLElement): string | null {
  if (row.getAttribute('draggable') !== 'true') return null
  const dataTransfer = fakeDataTransfer()
  fireEvent.dragStart(row, { dataTransfer })
  const payload = readPaneTabDrop(dataTransfer as unknown as DataTransfer)
  fireEvent.dragEnd(row, { dataTransfer })
  expect(dataTransfer.types).toEqual([PANE_TAB_DND_MIME])
  expect(payload?.groupId).toBe('')
  return payload?.tabId ?? null
}

beforeEach(() => {
  localStorage.clear()
  clearPaneTabDrag()
  path = ''
})

describe('the rail in the workspace', () => {
  it('drags every destination into the tab area as the tab it opens', async () => {
    renderAt('/?session=chat-a', <Workspace />)
    await screen.findByLabelText('Calendar')
    const opens = Object.fromEntries(rows().map((row) => [row.getAttribute('aria-label'), draggedTab(row)]))
    expect(opens).toEqual({
      'Search or run a command': null,
      Chat: NEW_CHAT_DRAG_TAB_ID,
      Consoles: null,
      Calendar: CALENDAR_TAB_ID,
      Todos: TODOS_TAB_ID,
      Notes: 'app:notes',
      Organization: 'app:org',
      Cron: 'app:cron',
      Engines: 'app:limits',
      Statistics: 'app:statistics',
      'Auto-Dispatch': 'app:auto-dispatch',
      Hooks: 'app:hooks',
      Activity: 'app:logs',
      Skills: 'app:skills',
      Settings: 'app:settings',
    })
  })

  it('leaves a click as it was: Calendar and Chats pick their sections, a page opens its address', async () => {
    renderAt('/?session=chat-a', <Workspace />)
    await screen.findByLabelText('Calendar')
    fireEvent.click(rail('Calendar'))
    expect(screen.getByTestId('section').textContent).toBe(CALENDAR_SECTION)
    fireEvent.click(rail('Consoles'))
    expect(screen.getByTestId('section').textContent).toBe(CONSOLES_SECTION)
    fireEvent.click(rail('Chat'))
    expect(screen.getByTestId('section').textContent).toBe(CHATS_SECTION)
    expect(path).toBe('/')
    fireEvent.click(rail('Engines'))
    expect(path).toBe('/limits')
  })

  it('does not start a drag from the top toggle', async () => {
    renderAt('/?session=chat-a', <Workspace />)
    await screen.findByLabelText('Calendar')
    expect(screen.getByLabelText('Hide chats').getAttribute('draggable')).toBeNull()
  })
})

describe('the rail outside the workspace', () => {
  it('has no tab area to drop in, so nothing in it is a drag source', async () => {
    renderAt('/more', <NavRibbon />)
    await screen.findByLabelText('Calendar')
    expect(rows().length).toBeGreaterThan(5)
    expect(rows().filter((row) => row.getAttribute('draggable') === 'true')).toEqual([])
  })
})
