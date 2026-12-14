import "@/test/preload-menus"
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

// A pinned console the sessions page has not loaded comes from the pinned sessions alone. Renaming it from its row
// shows at once there too, through the real session hooks and query cache.

const server = vi.hoisted(() => ({
  // The write never answers, so what the row shows is the rename's own patch, not a refetch.
  updateSession: vi.fn(() => new Promise<never>(() => {})),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/api')>()
  const at = new Date().toISOString()
  return {
    ...real,
    api: {
      ...real.api,
      getSessions: async () => ({ sessions: [{ id: 'chat-1', title: 'A chat', source: 'web', lastActivity: at }], counts: {}, perGroup: 50 }),
      getPinnedSessions: async () => [{ id: 'term-far', title: 'nightly export', source: 'terminal', engine: 'terminal', sourceRef: 'local', lastActivity: at }],
      searchSessions: async () => ({ sessions: [] }),
      updateSession: server.updateSession,
    },
  }
})
vi.mock('@/hooks/use-pins', () => ({ usePins: () => ({ data: new Set(['term-far']) }) }))
vi.mock('@/lib/api-terminals', () => ({
  terminalsApi: {
    listTerminalHosts: () => Promise.resolve({ enabled: true, hosts: [{ id: 'local', label: 'gateway-host', kind: 'local', detail: 'This gateway' }], problems: [] }),
    createTerminal: vi.fn(),
  },
}))

import { SessionOpenContext } from '@/components/chat/file-open-context'
import { ConsolesSidebar } from '../consoles-sidebar'

describe('renaming a pinned console that is on no loaded page', () => {
  it('shows the new title on its row at once', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <SessionOpenContext.Provider value={vi.fn()}>
            <ConsolesSidebar />
          </SessionOpenContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByRole('region', { name: 'Pinned' })
    const row = () => document.querySelector<HTMLElement>('[data-console-row="term-far"]')!
    await waitFor(() => expect(row().textContent).toContain('nightly export'))

    fireEvent.contextMenu(row(), { clientX: 10, clientY: 10 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    const input = await screen.findByLabelText('Rename console')
    fireEvent.change(input, { target: { value: 'weekly export' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(server.updateSession).toHaveBeenCalledWith('term-far', { title: 'weekly export' }))
    await waitFor(() => expect(row().textContent).toContain('weekly export'))
  })
})
