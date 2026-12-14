import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type React from 'react'

// The chat list is chats only: terminal sessions are consoles, listed in the Consoles section's own
// sidebar (components/consoles), so the chat list has no Terminals section and no terminal rows.

const data = vi.hoisted(() => ({
  sessions: [] as Record<string, unknown>[],
  search: undefined as Record<string, unknown>[] | undefined,
  pins: new Set<string>(),
  hosts: { enabled: true, hosts: [] as Record<string, unknown>[], problems: [] as string[] },
  createTerminal: vi.fn(async (_hostId: string) => ({ id: 'term-new' }) as Record<string, unknown>),
}))

vi.mock('@/hooks/use-sessions', () => ({
  useSessions: () => ({ data: data.sessions, isLoading: false }),
  usePinnedSessions: () => ({ data: [] }),
  useSessionCounts: () => ({ data: { counts: {}, perGroup: 8 } }),
  useSessionSearch: () => ({ data: data.search }),
  useUpdateSession: () => ({ mutate: vi.fn() }),
  useDeleteSession: () => ({ mutateAsync: vi.fn() }),
  useStopSession: () => ({ mutate: vi.fn() }),
  useArchiveSession: () => ({ mutateAsync: vi.fn() }),
  useUnarchiveSession: () => ({ mutateAsync: vi.fn() }),
  useBulkDeleteSessions: () => ({ mutateAsync: vi.fn() }),
  useDuplicateSession: () => ({ mutate: vi.fn() }),
}))

vi.mock('@/hooks/use-pins', () => ({
  usePins: () => ({ data: data.pins }),
  useTogglePin: () => ({ mutate: vi.fn() }),
}))

vi.mock('@/lib/api', () => ({
  api: {
    getOrg: () => Promise.resolve({ employees: [] }),
    getEmployee: () => Promise.resolve({}),
  },
}))

vi.mock('@/lib/api-terminals', () => ({
  terminalsApi: {
    listTerminalHosts: () => Promise.resolve(data.hosts),
    createTerminal: (hostId: string) => data.createTerminal(hostId),
  },
}))

vi.mock('@/routes/settings-provider', () => ({
  useSettings: () => ({ settings: { portalName: 'Hundredfold', employeeOverrides: {} } }),
}))

vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ContextMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ContextMenuContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ContextMenuItem: ({ children, ...props }: { children: React.ReactNode; [key: string]: unknown }) => <div {...props}>{children}</div>,
  ContextMenuSeparator: () => <hr />,
}))

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div data-testid="menu">{children}</div>,
  DropdownMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => <button type="button" onClick={onClick}>{children}</button>,
  DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
}))

import { MemoryRouter } from 'react-router-dom'
import { ChatSidebar } from '../chat-sidebar'

const NOW = new Date().toISOString()
const CHAT = { id: 'chat-1', title: 'A real chat', source: 'web', lastActivity: NOW }
const TERMINAL = { id: 'term-1', title: 'gateway-host', source: 'terminal', engine: 'terminal', sourceRef: 'local', lastActivity: NOW }

function renderSidebar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ChatSidebar selectedId={null} onSelect={vi.fn()} onNewChat={vi.fn()} onOpenBeside={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const rowIds = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-chat-session-row]')].map((el) => el.getAttribute('data-chat-session-row'))

beforeEach(() => {
  localStorage.clear()
  data.sessions = []
  data.search = undefined
  data.pins = new Set()
  data.hosts = { enabled: true, hosts: [{ id: 'local', label: 'gateway-host', kind: 'local', detail: 'This gateway' }], problems: [] }
  data.createTerminal.mockClear()
})

describe('the chat sidebar is chats only', () => {
  it('has no Terminals section and no terminal rows, even with hosts to open one on', async () => {
    data.sessions = [CHAT, TERMINAL]
    const { container } = renderSidebar()
    await waitFor(() => expect(rowIds(container)).toContain('chat-1'))
    expect(container.querySelector('[data-sidebar-terminals]')).toBeNull()
    expect(screen.queryByText('Terminals')).toBeNull()
    expect(screen.queryByLabelText('Open a terminal')).toBeNull()
    expect(rowIds(container)).not.toContain('term-1')
    expect(within(screen.getByText('Today').parentElement!).getByText('1')).toBeTruthy()
  })

  it('leaves a pinned terminal out of Pinned', async () => {
    data.sessions = [CHAT, TERMINAL]
    data.pins = new Set(['term-1'])
    const { container } = renderSidebar()
    await waitFor(() => expect(rowIds(container)).toContain('chat-1'))
    expect(rowIds(container)).not.toContain('term-1')
    expect(screen.queryByText('Pinned')).toBeNull()
  })

  it('leaves terminals out of search results', async () => {
    data.sessions = [CHAT, TERMINAL]
    data.search = [{ ...CHAT, title: 'gateway notes' }, TERMINAL]
    const { container } = renderSidebar()
    fireEvent.change(await screen.findByPlaceholderText(/search/i), { target: { value: 'gateway' } })
    await waitFor(() => expect(rowIds(container)).toContain('chat-1'))
    expect(rowIds(container)).not.toContain('term-1')
  })
})
