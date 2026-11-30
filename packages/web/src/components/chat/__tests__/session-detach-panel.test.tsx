import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SessionDetachPanel } from '../session-detach-panel'

const fetchMock = vi.fn()
vi.mock('@/lib/auth', async (orig) => ({ ...(await orig<typeof import('@/lib/auth')>()), authFetch: (...a: unknown[]) => fetchMock(...a) }))

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body })
let read: Record<string, unknown>
let children: Record<string, unknown>[]

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><SessionDetachPanel sessionId="P" /></QueryClientProvider>)
}

describe('SessionDetachPanel', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    read = { detachments: [], parentDetached: null }
    children = [{ id: 'C1', title: 'Builder' }, { id: 'C2', title: 'Reviewer' }]
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json(200, {})
      return path.endsWith('/children') ? json(200, children) : json(200, read)
    })
  })

  it('marks a detached child with its time and suppressed count, and offers re-attach', async () => {
    read = { detachments: [{ childSessionId: 'C1', createdAt: '2026-01-02T03:04:05Z', createdBy: 'operator', suppressed: 3 }], parentDetached: null }
    mount()
    const row = await screen.findByTestId('detached-child')
    expect(row.textContent).toContain('Builder')
    expect(row.textContent).toContain('3 suppressed wakes')
    await userEvent.click(screen.getByRole('button', { name: 'Re-attach' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/sessions/P/reattach', expect.objectContaining({ method: 'POST', body: JSON.stringify({ childSessionId: 'C1' }) })))
    expect(screen.getByTestId('attached-child').textContent).toContain('Reviewer')
  })

  it('detaches an attached child as the operator', async () => {
    mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[0].querySelector('button')!)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/sessions/P/detach', expect.objectContaining({ method: 'POST', body: JSON.stringify({ childSessionId: 'C1' }) })))
  })

  it('shows a 409 refusal with its blocking Todos', async () => {
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json(409, { error: 'Cannot detach: waiting on child Todos.', blockingTodos: ['TODO-1', 'TODO-2'] })
      return path.endsWith('/children') ? json(200, children) : json(200, read)
    })
    mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[0].querySelector('button')!)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Cannot detach')
    expect(alert.textContent).toContain('TODO-1, TODO-2')
  })

  it('clears a refusal on the next action', async () => {
    let refuse = true
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return refuse ? json(409, { error: 'Not detached.', blockingTodos: ['TODO-1'] }) : json(200, {})
      return path.endsWith('/children') ? json(200, children) : json(200, read)
    })
    mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[0].querySelector('button')!)
    await screen.findByRole('alert')
    refuse = false
    await userEvent.click(rows[1].querySelector('button')!)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('caps its height and scrolls so many children never bury the transcript', async () => {
    children = Array.from({ length: 13 }, (_, i) => ({ id: `K${i}`, title: `Child ${i}` }))
    mount()
    const panel = await screen.findByTestId('session-detach-panel')
    expect(panel.style.maxHeight).toBe('35%')
    expect(panel.style.overflowY).toBe('auto')
  })

  it('tells a child its parent stopped listening', async () => {
    children = []
    read = { detachments: [], parentDetached: { parentSessionId: 'X', createdAt: '2026-01-02T03:04:05Z' } }
    mount()
    expect((await screen.findByTestId('parent-detached-notice')).textContent).toMatch(/^Parent stopped listening at /)
  })

  it('renders nothing for a session with no children and no detachment', async () => {
    children = []
    const { container } = mount()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(container.textContent).toBe('')
  })
})
