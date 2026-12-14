import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

// A console tab's details: what its shell is doing, where it started, the command that started it, who started it
// and the chat it belongs to, read from the session record and the terminal hosts and nothing else.

const data = vi.hoisted(() => ({
  sessions: [] as Record<string, unknown>[],
  hosts: { enabled: true, hosts: [] as Record<string, unknown>[], problems: [] as string[] },
}))

vi.mock('@/hooks/use-sessions', () => ({
  useSessions: () => ({ data: data.sessions, isLoading: false }),
}))
vi.mock('@/lib/api-terminals', () => ({
  terminalsApi: { listTerminalHosts: () => Promise.resolve(data.hosts), createTerminal: vi.fn() },
}))

import { SessionOpenContext } from '@/components/chat/file-open-context'
import { ConsoleDetails } from '../console-details'
import { reportConsoleLive, resetConsoleLiveForTests } from '../console-live'

const CREATED = '2026-12-14T11:26:00.000Z'

function renderDetails(sessionId: string, open = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <SessionOpenContext.Provider value={open}>
          <ConsoleDetails sessionId={sessionId} />
        </SessionOpenContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return open
}

const details = () => screen.getByRole('group', { name: 'Console details' })
const value = (term: string) => {
  const dt = within(details()).getByText(term, { selector: 'dt' })
  return dt.nextElementSibling as HTMLElement
}

beforeEach(() => {
  resetConsoleLiveForTests()
  data.hosts = {
    enabled: true,
    hosts: [
      { id: 'local', label: 'gateway-host', kind: 'local', detail: 'This gateway' },
      { id: 'build', label: 'Build host', kind: 'ssh', detail: 'builder@10.0.0.5', destination: 'builder@10.0.0.5', cwd: '/srv/app' },
    ],
    problems: [],
  }
  data.sessions = [
    { id: 'chat-9', title: 'Export triage', source: 'web' },
    { id: 'term-b', title: 'Build host', source: 'terminal', engine: 'terminal', sourceRef: 'build', createdAt: CREATED, parentSessionId: 'chat-9' },
    { id: 'term-l', title: 'gateway-host', source: 'terminal', engine: 'terminal', sourceRef: 'local', createdAt: CREATED, parentSessionId: null },
  ]
})

describe('ConsoleDetails', () => {
  it('shows the cwd, the command, who started it and the linked session', async () => {
    const open = renderDetails('term-b')
    expect(await within(details()).findByText('/srv/app')).toBeTruthy()
    expect(value('Working directory').textContent).toContain('/srv/app')
    expect(value('Command').textContent).toBe('ssh builder@10.0.0.5')
    expect(value('Started by').textContent).toMatch(/^You · /)
    expect(value('Host').textContent).toBe('Build host')
    const link = within(value('Linked session')).getByRole('button', { name: 'Export triage' })
    fireEvent.click(link)
    expect(open).toHaveBeenCalledWith('chat-9')
  })

  it('names the operator who opened it when the gateway knows them', async () => {
    data.sessions[1] = { ...data.sessions[1], userId: 'sam@example.test' }
    renderDetails('term-b')
    await within(details()).findByText('/srv/app')
    expect(value('Started by').textContent).toMatch(/^sam@example\.test · /)
  })

  it('a console opened on its own has no linked session, and a login shell starts at home', async () => {
    renderDetails('term-l')
    expect(await within(details()).findByText('Login shell')).toBeTruthy()
    expect(value('Working directory').textContent).toContain('~')
    expect(within(details()).queryByText('Linked session')).toBeNull()
  })

  it('shows the shell\'s state as its terminal reports it', async () => {
    renderDetails('term-l')
    await within(details()).findByText('Login shell')
    expect(details().querySelector('[data-console-status]')).toBeNull()
    act(() => reportConsoleLive('term-l', { state: 'running' }))
    expect(within(details()).getByText('Running')).toBeTruthy()
    act(() => reportConsoleLive('term-l', { state: 'exited', code: 130 }))
    expect(within(details()).getByText('Exit 130')).toBeTruthy()
  })

  it('leaves out what it cannot know when the host is gone', async () => {
    data.sessions[2] = { ...data.sessions[2], sourceRef: 'retired' }
    renderDetails('term-l')
    await within(details()).findByText('Started by')
    expect(within(details()).queryByText('Command')).toBeNull()
    expect(within(details()).queryByText('Working directory')).toBeNull()
    expect(value('Host').textContent).toBe('retired')
  })
})
