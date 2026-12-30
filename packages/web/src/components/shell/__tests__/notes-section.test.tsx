import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCallback, useState } from 'react'

// The rail's Notes item is a section whose sidebar is the folders and the note list, in the column the chat list uses.

const features = vi.hoisted(() => ({ notesEnabled: true as boolean }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getFeatures: async () => ({ notesEnabled: features.notesEnabled, calendarEnabled: false }),
      listNotes: async () => ({ notes: [], folders: [] }),
    },
  }
})
vi.mock('@/lib/route-prefetch', () => ({ prefetchRoute: vi.fn() }))

import { NavRibbon } from '@/components/pill-nav'
import { NotesSidebar } from '@/routes/notes/chunks'
import { CHATS_SECTION, NOTES_SECTION, ShellSectionProvider, rememberSidebarSection, sectionForPath } from '@/components/shell/shell-section'
import { SidebarColumn } from '@/routes/chat/sidebar-column'
import { SIDEBAR_WIDTH_STORAGE_KEY } from '@/routes/chat/sidebar-width'
import { toggleWorkspaceSidebar, useWorkspaceSection } from '@/routes/chat/use-workspace-section'
import { createSplitLayout } from '@/routes/chat/layout/split-layout'

const LAYOUT = createSplitLayout(['chat-a'], 'chat-a')
let path = ''

function Where() {
  path = useLocation().pathname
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

function renderWorkspace(address = '/') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[address]}>
        <Workspace />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const nav = () => screen.getByRole('navigation', { name: 'Primary' })
const railItem = () => within(nav()).findByLabelText('Notes')
const sidebar = () => screen.queryByRole('complementary', { name: 'Notes' })
const column = () => document.querySelector<HTMLElement>('[data-chat-list-column]')!

beforeAll(() => NotesSidebar.preload(), 60_000)

beforeEach(() => {
  localStorage.clear()
  features.notesEnabled = true
  path = ''
})

describe('the Notes section', () => {
  it('shows the note list in the sidebar column from the rail, and moves no address', async () => {
    renderWorkspace()
    expect(sidebar()).toBeNull()

    fireEvent.click(await railItem())

    expect(await screen.findByRole('complementary', { name: 'Notes' })).toBeTruthy()
    expect(screen.getByTestId('chat-list').closest('[hidden]')).not.toBeNull()
    expect((await railItem()).getAttribute('aria-current')).toBe('page')
    expect(path).toBe('/')
  })

  it('folds from its rail item and the top toggle, and opens again', async () => {
    renderWorkspace()
    fireEvent.click(await railItem())
    expect(column().dataset.chatListColumn).toBe('open')

    fireEvent.click(await railItem())
    expect(column().dataset.chatListColumn).toBe('closed')

    fireEvent.click(screen.getByRole('button', { name: 'Show notes' }))
    expect(column().dataset.chatListColumn).toBe('open')
  })

  it('keeps the width the chat list is dragged to', async () => {
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, '320')
    renderWorkspace('/notes')

    await screen.findByRole('complementary', { name: 'Notes' })
    expect(column().parentElement!.style.width).toBe('320px')
  })

  it('opens on a Notes address whatever sidebar was last used', () => {
    rememberSidebarSection(CHATS_SECTION)
    expect(sectionForPath('/notes')).toBe(NOTES_SECTION)
    expect(sectionForPath('/notes/f/product/n/product/principles')).toBe(NOTES_SECTION)
    expect(sectionForPath('/org')).toBe(CHATS_SECTION)
  })

  it('reads as Chats on an instance with Notes off, whatever was kept', async () => {
    features.notesEnabled = false
    rememberSidebarSection(NOTES_SECTION)
    renderWorkspace('/org')

    await waitFor(() => expect(screen.getByTestId('chat-list').closest('[hidden]')).toBeNull())
    expect(sidebar()).toBeNull()
    expect(within(nav()).queryByLabelText('Notes')).toBeNull()
  })
})
