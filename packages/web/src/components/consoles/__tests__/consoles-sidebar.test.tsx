import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type React from 'react'

// The Consoles section's sidebar: the terminal sessions, one section per host, each with what its shell is
// doing, a search, and New console (the host menu the chat list's Terminals section had).

const data = vi.hoisted(() => ({
  sessions: [] as Record<string, unknown>[],
  search: undefined as Record<string, unknown>[] | undefined,
  pinnedRows: [] as Record<string, unknown>[],
  pins: new Set<string>(),
  hosts: { enabled: true, hosts: [] as Record<string, unknown>[], problems: [] as string[] } as Record<string, unknown>,
  createTerminal: vi.fn(async (_hostId: string, _parentSessionId?: string) => ({ id: 'term-new' }) as Record<string, unknown>),
}))

vi.mock('@/hooks/use-sessions', () => ({
  useSessions: () => ({ data: data.sessions, isLoading: false }),
  useSessionSearch: () => ({ data: data.search }),
  usePinnedSessions: () => ({ data: data.pinnedRows }),
  // A row renames its console (consoles-sidebar-menu.test.tsx).
  useUpdateSession: () => ({ mutateAsync: vi.fn() }),
}))

vi.mock('@/hooks/use-pins', () => ({
  usePins: () => ({ data: data.pins }),
}))

vi.mock('@/lib/api-terminals', () => ({
  terminalsApi: {
    listTerminalHosts: () => Promise.resolve(data.hosts),
    createTerminal: (hostId: string, parentSessionId?: string) => data.createTerminal(hostId, parentSessionId),
  },
}))

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div data-testid="menu">{children}</div>,
  DropdownMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => <button type="button" onClick={onClick}>{children}</button>,
  DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
}))

import { SessionOpenContext } from '@/components/chat/file-open-context'
import { TabHostContext } from '@/components/shell/tabs/tab-state'
import { ConsolesSidebar } from '../consoles-sidebar'
import { reportConsoleLive, resetConsoleLiveForTests } from '../console-live'
import { readChatSessionDrop } from '@/routes/chat/chat-session-dnd'

const HOSTS = [
  { id: 'local', label: 'gateway-host', kind: 'local', detail: 'This gateway' },
  { id: 'build', label: 'Build host', kind: 'ssh', detail: 'builder@10.0.0.5', destination: 'builder@10.0.0.5' },
]
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const terminal = (id: string, hostId: string, title: string, minutes: number) =>
  ({ id, title, source: 'terminal', engine: 'terminal', sourceRef: hostId, lastActivity: at(minutes), createdAt: at(minutes) })

function renderSidebar(props: { open?: (id: string) => void; focusedTabId?: string | null; onOpenBeside?: (id: string) => void; chatId?: string | null } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const open = props.open ?? vi.fn()
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <SessionOpenContext.Provider value={open}>
          <TabHostContext.Provider value={{ focusedTabId: props.focusedTabId ?? null, setTabState: vi.fn() }}>
            <ConsolesSidebar onOpenBeside={props.onOpenBeside} chatId={props.chatId} />
          </TabHostContext.Provider>
        </SessionOpenContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const rowIds = (root: HTMLElement) => [...root.querySelectorAll('[data-console-row]')].map((el) => el.getAttribute('data-console-row'))

beforeEach(() => {
  data.sessions = [
    { id: 'chat-1', title: 'A chat', source: 'web', lastActivity: at(1) },
    terminal('term-old', 'local', 'gateway-host', 30),
    terminal('term-new', 'local', 'deploy watch', 2),
    terminal('term-b', 'build', 'Build host', 5),
  ]
  data.search = undefined
  data.pinnedRows = []
  data.pins = new Set()
  data.hosts = { enabled: true, hosts: HOSTS, problems: [] }
  data.createTerminal.mockClear()
  resetConsoleLiveForTests()
})

describe('the Consoles sidebar', () => {
  it('lists the consoles by host, most recent first, and no chats', async () => {
    renderSidebar()
    const local = await screen.findByRole('region', { name: 'gateway-host' })
    const build = screen.getByRole('region', { name: 'Build host' })
    expect(rowIds(local)).toEqual(['term-new', 'term-old'])
    expect(rowIds(build)).toEqual(['term-b'])
    expect(within(local).getByText('2')).toBeTruthy()
    expect(screen.queryByText('A chat')).toBeNull()
    // Each row says how the shell was started.
    expect(within(build).getByText('ssh builder@10.0.0.5')).toBeTruthy()
  })

  it('lists pinned consoles first, in their own section, including one the sessions page has not loaded', async () => {
    data.pins = new Set(['term-old', 'term-far'])
    data.pinnedRows = [terminal('term-far', 'build', 'nightly export', 900)]
    renderSidebar()
    const pinned = await screen.findByRole('region', { name: 'Pinned' })
    expect(rowIds(pinned)).toEqual(['term-old', 'term-far'])
    expect(document.querySelector('[data-console-host]')).toBe(pinned)
    expect(rowIds(await screen.findByRole('region', { name: 'gateway-host' }))).toEqual(['term-new'])
    expect(rowIds(screen.getByRole('region', { name: 'Build host' }))).toEqual(['term-b'])
  })

  it('shows each console\'s state in words, as its terminal reports it', async () => {
    renderSidebar()
    const local = await screen.findByRole('region', { name: 'gateway-host' })
    act(() => {
      reportConsoleLive('term-new', { state: 'running' })
      reportConsoleLive('term-old', { state: 'exited', code: 1 })
    })
    const row = (id: string) => local.querySelector(`[data-console-row="${id}"]`) as HTMLElement
    expect(within(row('term-new')).getByText('Running')).toBeTruthy()
    expect(within(row('term-old')).getByText('Exit 1')).toBeTruthy()
    // Nothing is claimed for a console no view has attached to.
    const b = screen.getByRole('region', { name: 'Build host' }).querySelector('[data-console-row="term-b"]') as HTMLElement
    expect(b.querySelector('[data-console-status]')).toBeNull()
  })

  it('names each state in the row\'s accessible name, exit codes spelled out', async () => {
    renderSidebar()
    const local = await screen.findByRole('region', { name: 'gateway-host' })
    act(() => {
      reportConsoleLive('term-new', { state: 'running' })
      reportConsoleLive('term-old', { state: 'exited', code: 1 })
    })
    expect(within(local).getByRole('button', { name: /Running/ })).toBeTruthy()
    expect(within(local).getByRole('button', { name: /Exited with code 1/ })).toBeTruthy()
  })

  it('searches by title and host', async () => {
    renderSidebar()
    const search = await screen.findByRole('searchbox', { name: 'Search consoles' })
    fireEvent.change(search, { target: { value: 'deploy' } })
    await waitFor(() => expect(rowIds(document.body)).toEqual(['term-new']))
    fireEvent.change(search, { target: { value: 'builder@' } })
    await waitFor(() => expect(rowIds(document.body)).toEqual(['term-b']))
    fireEvent.change(search, { target: { value: 'nothing like it' } })
    await waitFor(() => expect(screen.getByText('No consoles match.')).toBeTruthy())
  })

  it('finds a console the sessions page has not loaded through the session search', async () => {
    data.search = [terminal('term-far', 'build', 'nightly export', 900), { id: 'chat-2', title: 'nightly chat', source: 'web' }]
    renderSidebar()
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search consoles' }), { target: { value: 'nightly' } })
    await waitFor(() => expect(rowIds(document.body)).toEqual(['term-far']))
  })

  it('opens or focuses the console\'s tab, by its bare session id, and marks the focused one', async () => {
    const open = vi.fn()
    renderSidebar({ open, focusedTabId: 'term-b' })
    const row = (await screen.findByRole('region', { name: 'Build host' })).querySelector('[data-console-row="term-b"]') as HTMLElement
    expect(row.getAttribute('aria-current')).toBe('true')
    fireEvent.click(within(screen.getByRole('region', { name: 'gateway-host' })).getByText('deploy watch'))
    expect(open).toHaveBeenCalledWith('term-new')
  })

  it('drags a console into the panes as a session', async () => {
    renderSidebar()
    const row = (await screen.findByRole('region', { name: 'Build host' })).querySelector('[data-console-row="term-b"]') as HTMLElement
    expect(row.getAttribute('draggable')).toBe('true')
    const store = new Map<string, string>()
    const dataTransfer = { setData: (type: string, value: string) => store.set(type, value), effectAllowed: '' }
    fireEvent.dragStart(row, { dataTransfer })
    expect(readChatSessionDrop({ types: [...store.keys()], getData: (type: string) => store.get(type) ?? '' } as unknown as DataTransfer)).toBe('term-b')
  })

  it('New console offers the hosts as before and opens the new console', async () => {
    const open = vi.fn()
    renderSidebar({ open })
    const menu = await screen.findByTestId('menu')
    await waitFor(() => expect(within(menu).getByText('This gateway')).toBeTruthy())
    expect(within(menu).getByText('builder@10.0.0.5')).toBeTruthy()
    fireEvent.click(within(menu).getByText('Build host'))
    await waitFor(() => expect(open).toHaveBeenCalledWith('term-new'))
    expect(data.createTerminal).toHaveBeenCalledWith('build', undefined)
  })

  it('New console records the chat in front as the console\'s parent', async () => {
    const open = vi.fn()
    renderSidebar({ open, chatId: 'chat-1' })
    const menu = await screen.findByTestId('menu')
    await waitFor(() => expect(within(menu).getByText('Build host')).toBeTruthy())
    fireEvent.click(within(menu).getByText('Build host'))
    await waitFor(() => expect(open).toHaveBeenCalledWith('term-new'))
    expect(data.createTerminal).toHaveBeenCalledWith('build', 'chat-1')
  })

  it('New console sends no parent when the session in front is itself a console', async () => {
    const open = vi.fn()
    renderSidebar({ open, chatId: 'term-b' })
    const menu = await screen.findByTestId('menu')
    await waitFor(() => expect(within(menu).getByText('Build host')).toBeTruthy())
    fireEvent.click(within(menu).getByText('Build host'))
    await waitFor(() => expect(open).toHaveBeenCalledWith('term-new'))
    expect(data.createTerminal).toHaveBeenCalledWith('build', undefined)
  })

  it('New console can open beside the current chat when the workspace offers it', async () => {
    const open = vi.fn()
    const onOpenBeside = vi.fn()
    renderSidebar({ open, onOpenBeside })
    const menu = await screen.findByTestId('menu')
    const items = await waitFor(() => within(menu).getAllByText('gateway-host'))
    expect(items).toHaveLength(2)
    fireEvent.click(items[1]!)
    await waitFor(() => expect(onOpenBeside).toHaveBeenCalledWith('term-new'))
    expect(open).not.toHaveBeenCalled()
  })

  it('says why there are none when consoles are off', async () => {
    data.sessions = []
    data.hosts = { enabled: false, hosts: [], problems: [], disabledReason: 'Terminals are off (terminal.enabled: false).' }
    renderSidebar()
    expect(await screen.findByText('Terminals are off (terminal.enabled: false).')).toBeTruthy()
    expect((screen.getByText('New console').closest('button') as HTMLButtonElement).disabled).toBe(true)
  })
})
