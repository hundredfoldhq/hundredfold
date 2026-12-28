import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useCallback, useState } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appRow, FakeImage } from './fixtures'
import type { AppRow } from '../types'

// An app with a panel is a rail section, as Calendar is: pressing it opens the panel in the sidebar and pressing it
// again folds it. An app without one is a page: pressing it goes to its tab. The harness wires the rail, the sidebar
// column and the section as the workspace page does.

const state = vi.hoisted(() => ({ rows: [] as unknown[], navigation: undefined as unknown, fetched: [] as string[], loads: [] as string[], svg: '' }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getFeatures: async () => ({ notesEnabled: false, calendarEnabled: false }),
      getConfig: async () => ({ config: { navigation: state.navigation }, revision: '1' }),
    },
  }
})
vi.mock('../api', () => ({ appsApi: { list: async () => state.rows }, AppsApiError: class extends Error {} }))
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>()
  return {
    ...actual,
    authFetch: async (url: string) => {
      state.fetched.push(url)
      return { ok: url.endsWith('/icon.svg') && state.svg !== '', status: 200, text: async () => state.svg }
    },
  }
})
vi.mock('../loader', () => ({
  loadAppModule: async (id: string, build: string | undefined) => {
    state.loads.push(`${id}@${build}`)
    return { Panel: () => <p>{id} panel</p>, default: () => <p>{id} page</p> }
  },
}))
vi.mock('@/lib/route-prefetch', () => ({ prefetchRoute: vi.fn() }))
vi.mock('../shared-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared-store')>()
  return { ...actual, sharedStoreFor: () => ({ acquire: () => () => undefined }) }
})

import { NavRibbon } from '@/components/pill-nav'
import { CHATS_SECTION, ShellSectionProvider } from '@/components/shell/shell-section'
import { SidebarColumn } from '@/routes/chat/sidebar-column'
import { toggleWorkspaceSidebar, useWorkspaceSection } from '@/routes/chat/use-workspace-section'
import { createSplitLayout, openStandaloneTab } from '@/routes/chat/layout/split-layout'
import { clearAppDirectory } from '../directory'
import { clearAppIcons } from '../app-icon'

const LAYOUT = createSplitLayout(['chat-a'], 'chat-a')
let seeded = LAYOUT
let path = ''

function Where() {
  const location = useLocation()
  path = `${location.pathname}${location.search}`
  return null
}

function Workspace() {
  const location = useLocation()
  const [layout] = useState(seeded)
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

function renderWorkspace(rows: AppRow[], address = '/?session=chat-a', historyState?: unknown) {
  state.rows = rows
  const [pathname, query] = address.split('?')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[{ pathname, search: query ? `?${query}` : '', state: historyState }]}>
        <Workspace />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

const nav = () => screen.getByRole('navigation', { name: 'Primary' })
const rail = (name: string) => within(nav()).findByLabelText(name)
const panel = () => screen.queryByTestId('app-panel')
const columnOpen = () => document.querySelector('[data-chat-list-column]')?.getAttribute('data-chat-list-column')

const MEAL = appRow('meal-prep', { name: 'Meal prep', hasPanel: true, hasPage: true })
const JOURNAL = appRow('journal', { name: 'Journal', hasPage: true, hasPanel: false })

beforeEach(() => {
  localStorage.clear()
  seeded = LAYOUT
  state.rows = []
  state.navigation = undefined
  state.fetched = []
  state.loads = []
  state.svg = ''
  path = ''
  clearAppDirectory()
  clearAppIcons()
})

describe('an app with a panel in the rail', () => {
  it('is a button that opens its panel in the sidebar, and folds it when pressed again', async () => {
    renderWorkspace([MEAL, JOURNAL])
    const item = await rail('Meal prep')
    expect(item.tagName).toBe('BUTTON')
    expect(panel()).toBeNull()

    fireEvent.click(item)
    expect((await screen.findByText('meal-prep panel'))).toBeTruthy()
    expect(panel()).toBeTruthy()
    expect(item.getAttribute('aria-current')).toBe('page')
    expect(screen.getByTestId('chat-list').closest('[hidden]')).not.toBeNull()
    expect(path).toBe('/?session=chat-a')
    expect(columnOpen()).toBe('open')

    fireEvent.click(item)
    expect(columnOpen()).toBe('closed')
    fireEvent.click(item)
    expect(columnOpen()).toBe('open')

    fireEvent.click(await rail('Chat'))
    expect(panel()).toBeNull()
    expect(screen.getByTestId('chat-list').closest('[hidden]')).toBeNull()
  })

  it('can be dragged into the tab area as a new tab of the app\'s full view, as an app without a panel can', async () => {
    renderWorkspace([MEAL, JOURNAL])
    for (const [name, appId] of [['Meal prep', 'meal-prep'], ['Journal', 'journal']] as const) {
      const item = await rail(name)
      expect(item.getAttribute('draggable')).toBe('true')
      let carried = ''
      fireEvent.dragStart(item, { dataTransfer: { setData: (_type: string, value: string) => { carried = value }, effectAllowed: '' } })
      expect(JSON.parse(carried)).toEqual({ groupId: '', tabId: `apps:${appId}:new` })
    }
  })

  it('goes to whichever tab of an app is open, at that tab\'s path, though its first is closed', async () => {
    const open = openStandaloneTab(LAYOUT, 'apps:journal:3')
    seeded = { ...open, tabState: { 'apps:journal:3': { path: '/week' } } }
    renderWorkspace([JOURNAL])
    fireEvent.click(await rail('Journal'))
    expect(path).toBe('/apps/journal/week')
  })

  it('opens on the app\'s panel when the rail outside the workspace asked for it', async () => {
    renderWorkspace([MEAL], '/', { section: 'app:meal-prep' })
    expect(await screen.findByText('meal-prep panel')).toBeTruthy()
  })

  it('reads as Chats when the section asked for is an app that is not there, or has no panel', async () => {
    renderWorkspace([MEAL, JOURNAL], '/', { section: 'app:ghost' })
    await rail('Journal')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    expect(panel()).toBeNull()
    expect(screen.getByTestId('chat-list').closest('[hidden]')).toBeNull()
  })
})

describe('an app that goes to error while its panel is open', () => {
  it('keeps its rail item and its panel, which says why', async () => {
    const client = renderWorkspace([MEAL])
    fireEvent.click(await rail('Meal prep'))
    await screen.findByText('meal-prep panel')
    state.rows = [appRow('meal-prep', { status: 'error', error: 'app.tsx:3: unexpected token', hasPage: false, hasPanel: false, build: undefined })]
    await act(async () => { await client.invalidateQueries() })
    expect((await screen.findByTestId('app-error')).textContent).toContain('unexpected token')
    expect(panel()).toBeTruthy()
    expect((await rail('Meal prep')).getAttribute('aria-current')).toBe('page')
  })

  it('names the panel on the rail\'s fold button', async () => {
    renderWorkspace([MEAL])
    fireEvent.click(await rail('Meal prep'))
    const toggle = within(nav()).getByRole('button', { name: 'Hide app panel' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(within(nav()).getByRole('button', { name: 'Show app panel' }).getAttribute('aria-expanded')).toBe('false')
  })
})

describe('an app without a panel in the rail', () => {
  it('is a link to its tab, and pressing it leaves the sidebar where it was', async () => {
    renderWorkspace([MEAL, JOURNAL])
    const item = await rail('Journal')
    expect(item.tagName).toBe('A')
    expect(item.getAttribute('href')).toBe('/apps/journal')
    fireEvent.click(item)
    expect(path).toBe('/apps/journal')
    expect(panel()).toBeNull()
    expect(screen.getByTestId('chat-list').closest('[hidden]')).toBeNull()
  })
})

describe('lazy loading (FR-037)', () => {
  it('asks for no app code while only the rail is drawn', async () => {
    renderWorkspace([MEAL, JOURNAL])
    await rail('Meal prep')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    expect(state.loads).toEqual([])
    expect(state.fetched.filter((url) => url.includes('client.js'))).toEqual([])
  })

  it('asks for the app\'s code once, at the first press, for the build the row names', async () => {
    renderWorkspace([MEAL])
    fireEvent.click(await rail('Meal prep'))
    await screen.findByText('meal-prep panel')
    expect(state.loads).toEqual(['meal-prep@meal-prep-build-1'])
  })
})

describe('the app\'s icon', () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="currentColor"/></svg>'

  it('draws the app\'s icon.svg on the rail in place of a named icon', async () => {
    vi.stubGlobal('Image', FakeImage)
    state.svg = SVG
    renderWorkspace([appRow('meal-prep', { name: 'Meal prep', hasPanel: true, icon: { svg: true } })])
    const item = await rail('Meal prep')
    await waitFor(() => expect(item.querySelector('span[data-app-icon="meal-prep"]')).not.toBeNull())
    expect(state.fetched).toContain('/api/apps/meal-prep/icon.svg')
  })

  it('draws the named icon, or a puzzle piece, when there is no file or it cannot be drawn', async () => {
    vi.stubGlobal('Image', FakeImage)
    state.svg = '<svg><not xml'
    renderWorkspace([appRow('meal-prep', { name: 'Meal prep', hasPanel: true, icon: { svg: true, name: 'clock' } })])
    const item = await rail('Meal prep')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    expect(item.querySelector('[data-app-icon]')).toBeNull()
    expect(item.querySelector('svg')).not.toBeNull()
  })
})
