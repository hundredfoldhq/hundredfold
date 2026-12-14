import '@/test/preload-dialogs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'

// A console's details live in its context inspector, as a chat's context does: a column (or a narrow pane's overlay)
// beside the terminal, and on a phone a context line that opens them as a sheet.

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
import { ConsoleInspector, PhoneConsoleInspector } from '../console-inspector'
import { reportConsoleLive, resetConsoleLiveForTests } from '../console-live'

function renderWith(node: ReactNode, open = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <SessionOpenContext.Provider value={open}>{node}</SessionOpenContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return open
}

const termValue = (scope: HTMLElement, term: string) => within(scope).getByText(term, { selector: 'dt' }).nextElementSibling as HTMLElement

beforeEach(() => {
  resetConsoleLiveForTests()
  data.hosts = {
    enabled: true,
    hosts: [{ id: 'build', label: 'Build host', kind: 'ssh', detail: 'builder@10.0.0.5', destination: 'builder@10.0.0.5', cwd: '/srv/app' }],
    problems: [],
  }
  data.sessions = [
    { id: 'chat-9', title: 'Export triage', source: 'web' },
    { id: 'term-b', title: 'Build host', source: 'terminal', engine: 'terminal', sourceRef: 'build', createdAt: '2026-12-14T11:26:00.000Z', parentSessionId: 'chat-9' },
  ]
})

describe('the console context inspector', () => {
  it('holds every field the bar did, in a Console section, and its linked session opens that chat', async () => {
    const onClose = vi.fn()
    const open = renderWith(<ConsoleInspector sessionId="term-b" layout="column" onClose={onClose} />)
    const aside = screen.getByRole('complementary', { name: 'Context inspector' })
    expect(aside.getAttribute('data-chat-inspector')).toBe('column')
    const section = within(aside).getByRole('region', { name: 'Console' })
    await within(section).findByText('/srv/app')
    act(() => reportConsoleLive('term-b', { state: 'running' }))
    expect(termValue(section, 'State').textContent).toContain('Running')
    expect(termValue(section, 'Starts in').textContent).toContain('/srv/app')
    expect(termValue(section, 'Command').textContent).toBe('ssh builder@10.0.0.5')
    expect(termValue(section, 'Host').textContent).toBe('Build host')
    expect(termValue(section, 'Started by').textContent).toMatch(/^You · /)
    fireEvent.click(within(termValue(section, 'Linked session')).getByRole('button', { name: 'Export triage' }))
    expect(open).toHaveBeenCalledWith('chat-9')
    fireEvent.click(within(aside).getByRole('button', { name: 'Hide the context inspector' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('on a phone is a context line naming the host and state, that opens the details as a bottom sheet', async () => {
    renderWith(<PhoneConsoleInspector sessionId="term-b" />)
    act(() => reportConsoleLive('term-b', { state: 'exited', code: 130 }))
    const line = await screen.findByRole('button', { name: 'Console: Build host, exit 130. Open the context sheet' })
    expect(line.getAttribute('aria-haspopup')).toBe('dialog')
    expect(line.textContent).toContain('Build host')
    fireEvent.click(line)
    const sheet = await screen.findByRole('dialog', { name: 'Context' })
    expect(sheet.getAttribute('data-placement')).toBe('sheet-bottom')
    const aside = within(sheet).getByRole('complementary', { name: 'Context inspector' })
    expect(aside.getAttribute('data-chat-inspector')).toBe('sheet')
    expect(within(sheet).queryByRole('button', { name: 'Hide the context inspector' })).toBeNull()
    expect(await within(sheet).findByText('/srv/app')).toBeTruthy()
    expect(within(sheet).getByRole('button', { name: 'Export triage' })).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Context' })).toBeNull())
  })
})
