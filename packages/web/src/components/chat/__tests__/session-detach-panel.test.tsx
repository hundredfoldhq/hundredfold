import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ParentDetachedNotice, TodoDetachedNotice, useSessionChildren } from '../session-detach-panel'

const fetchMock = vi.fn()
vi.mock('@/lib/auth', async (orig) => ({ ...(await orig<typeof import('@/lib/auth')>()), authFetch: (...a: unknown[]) => fetchMock(...a) }))

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body })
let read: Record<string, unknown>

function wrap(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
}

beforeEach(() => {
  fetchMock.mockReset()
  read = { detachments: [], parentDetached: null }
  fetchMock.mockImplementation(async (path: string) => (path.endsWith('/children') ? json(200, []) : json(200, read)))
})

describe('ParentDetachedNotice', () => {
  it('reports a detached parent from the detach view, and renders it in flow rather than floating over the transcript', async () => {
    read = { detachments: [], parentDetached: { parentSessionId: 'X', createdAt: '2026-01-02T03:04:05Z' } }
    function Probe() {
      const { parentDetached } = useSessionChildren('P')
      return parentDetached ? <ParentDetachedNotice at={parentDetached.createdAt} /> : null
    }
    wrap(<Probe />)
    const notice = await screen.findByTestId('parent-detached-notice')
    expect(notice.textContent).toMatch(/^Parent stopped listening at /)
    expect(notice.style.position).toBe('')
    expect(notice.closest('[style*="absolute"]')).toBeNull()
  })

  it('starts the notice below a floating page header when asked to', () => {
    render(<ParentDetachedNotice at="2026-01-02T03:04:05Z" belowFloatingHeader />)
    expect(screen.getByTestId('parent-detached-notice').style.marginTop).toBe('var(--pane-header-band)')
  })

  it('reports no detached parent for a session whose parent still listens', async () => {
    function Probe() { return <span data-testid="p">{String(useSessionChildren('P').parentDetached)}</span> }
    wrap(<Probe />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId('p').textContent).toBe('null')
  })

})

describe('TodoDetachedNotice', () => {
  it('is read off the session payload, and null on a gateway that predates it', async () => {
    function Probe() { return <span data-testid="t">{JSON.stringify(useSessionChildren('P').todoDetachment)}</span> }
    read = { detachments: [], parentDetached: null, todoDetachment: { workItemId: 'TSK-7', createdAt: '2026-07-23T07:00:00.000Z', createdBy: 'operator' } }
    wrap(<Probe />)
    await waitFor(() => expect(screen.getByTestId('t').textContent).toContain('TSK-7'))
  })

  it('names the Todo and when', () => {
    render(<TodoDetachedNotice workItemId="TSK-7" at="2026-07-23T07:00:00.000Z" />)
    expect(screen.getByTestId('todo-detached-notice').textContent).toContain('Detached from TSK-7 at ')
  })
})
