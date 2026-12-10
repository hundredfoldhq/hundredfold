import '@/test/preload-menus'
import '@/test/preload-dialogs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useChildSessionsMenu } from '../child-sessions-menu'
import { queryKeys } from '@/lib/query-keys'
import { ParentDetachedNotice, TodoDetachedNotice, useSessionChildren } from '../session-detach-panel'

const fetchMock = vi.fn()
vi.mock('@/lib/auth', async (orig) => ({ ...(await orig<typeof import('@/lib/auth')>()), authFetch: (...a: unknown[]) => fetchMock(...a) }))

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body })
let read: Record<string, unknown>
let children: Record<string, unknown>[]

/** A "..." menu carrying the child-sessions entry, as the pane and header menus do. */
function Menu({ id = 'P' }: { id?: string }) {
  const childSessions = useChildSessionsMenu(id)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><button type="button" aria-label="Actions">...</button></DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Rename</DropdownMenuItem>
          {childSessions.item}
        </DropdownMenuContent>
      </DropdownMenu>
      {childSessions.dialog}
    </>
  )
}

function wrap(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
}

/** Mounts the menu and opens the child list from its entry. */
async function mount() {
  const result = wrap(<Menu />)
  await userEvent.click(await screen.findByRole('button', { name: 'Actions' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: /Child sessions/ }))
  await screen.findByTestId('session-detach-panel')
  return result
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
    await mount()
    const row = await screen.findByTestId('detached-child')
    expect(row.textContent).toContain('Builder')
    expect(row.textContent).toContain('3 suppressed wakes')
    await userEvent.click(screen.getByRole('button', { name: 'Re-attach' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/sessions/P/reattach', expect.objectContaining({ method: 'POST', body: JSON.stringify({ childSessionId: 'C1' }) })))
    expect(screen.getByTestId('attached-child').textContent).toContain('Reviewer')
  })

  it('detaches an attached child as the operator', async () => {
    await mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[0].querySelector('button')!)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/sessions/P/detach', expect.objectContaining({ method: 'POST', body: JSON.stringify({ childSessionId: 'C1' }) })))
  })

  it('shows a 409 refusal with its blocking Todos', async () => {
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json(409, { error: 'Cannot detach: waiting on child Todos.', blockingTodos: ['TODO-1', 'TODO-2'] })
      return path.endsWith('/children') ? json(200, children) : json(200, read)
    })
    await mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[0].querySelector('button')!)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Cannot detach')
    expect(alert.textContent).toContain('TODO-1, TODO-2')
  })

  it('still lists a blocking Todo the message names only as part of a longer id', async () => {
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json(409, { error: 'Not detached: waits on TODO-10.', blockingTodos: ['TODO-1', 'TODO-10'] })
      return path.endsWith('/children') ? json(200, children) : json(200, read)
    })
    await mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[0].querySelector('button')!)
    expect((await screen.findByRole('alert')).textContent).toContain('Not detached: waits on TODO-10. Blocking Todos: TODO-1')
  })

  it('clears a refusal on the next action', async () => {
    let refuse = true
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return refuse ? json(409, { error: 'Not detached.', blockingTodos: ['TODO-1'] }) : json(200, {})
      return path.endsWith('/children') ? json(200, children) : json(200, read)
    })
    await mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[0].querySelector('button')!)
    await screen.findByRole('alert')
    refuse = false
    await userEvent.click(rows[1].querySelector('button')!)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('scrolls only the child rows so many children never push a refusal out of view', async () => {
    children = Array.from({ length: 13 }, (_, i) => ({ id: `K${i}`, title: `Child ${i}` }))
    await mount()
    const list = screen.getByTestId('detach-child-list')
    expect(list.style.overflowY).toBe('auto')
    expect(list.style.minHeight).toBe('0px')
    expect(screen.getAllByTestId('attached-child').every((row) => list.contains(row))).toBe(true)
  })

  it('keeps a refusal from a row deep in a long list outside the scrolling rows, above them', async () => {
    children = Array.from({ length: 13 }, (_, i) => ({ id: `K${i}`, title: `Child ${i}` }))
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json(409, { error: 'Cannot detach: waiting on child Todos.', blockingTodos: ['TODO-1'] })
      return path.endsWith('/children') ? json(200, children) : json(200, read)
    })
    await mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[7].querySelector('button')!)
    const alert = await screen.findByRole('alert')
    const list = screen.getByTestId('detach-child-list')
    expect(list.contains(alert)).toBe(false)
    expect(alert.parentElement).toBe(screen.getByTestId('session-detach-panel'))
    expect(alert.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(alert.style.flexShrink).toBe('0')
    const message = screen.getByTestId('detach-refusal-message')
    expect(message.style.maxHeight).toBe('4.5em')
    expect(message.style.overflowY).toBe('auto')
  })

  it('names each blocking Todo once when the server message already lists them', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `TODO-${10 + i}`)
    // The gateway's 409 shape: the error text names the blocking Todos and blockingTodos repeats them.
    const error = `Not detached: this session's own Todo waits on ${ids.join(', ')}, which wake it only when they settle, so it would stall. `
      + 'Wait for them to settle, or move your Todo out of executing and blocked first.'
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json(409, { error, blockingTodos: ids })
      return path.endsWith('/children') ? json(200, children) : json(200, read)
    })
    await mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[0].querySelector('button')!)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).not.toContain('Blocking Todos:')
    for (const id of ids) expect(alert.textContent!.split(id).length - 1).toBe(1)
  })

  it('dismisses a refusal', async () => {
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json(409, { error: 'Not detached.', blockingTodos: [] })
      return path.endsWith('/children') ? json(200, children) : json(200, read)
    })
    await mount()
    const rows = await screen.findAllByTestId('attached-child')
    await userEvent.click(rows[0].querySelector('button')!)
    await screen.findByRole('alert')
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss message' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('reports a detached parent from the detach view, and renders it in flow rather than floating over the transcript', async () => {
    children = []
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
    children = []
    function Probe() { return <span data-testid="p">{String(useSessionChildren('P').parentDetached)}</span> }
    wrap(<Probe />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId('p').textContent).toBe('null')
  })

  it('offers no menu entry for a session with no children and no detachment', async () => {
    children = []
    wrap(<Menu />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }))
    await screen.findByRole('menuitem', { name: 'Rename' })
    expect(screen.queryByRole('menuitem', { name: /Child sessions/ })).toBeNull()
  })

  it('offers the entry for a session whose only children are detached', async () => {
    children = []
    read = { detachments: [{ childSessionId: 'C1', createdAt: '2026-01-02T03:04:05Z', createdBy: 'operator', suppressed: 0 }], parentDetached: null }
    await mount()
    expect(screen.getByTestId('detached-child')).toBeTruthy()
  })

  it('shows nothing over the transcript until the entry is chosen', async () => {
    wrap(<Menu />)
    await screen.findByRole('button', { name: 'Actions' })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(screen.queryByTestId('session-detach-panel')).toBeNull()
  })

  it('does not reopen a closed-by-loss dialog when the children come back or the chat is revisited', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ui = (id: string) => <QueryClientProvider client={qc}><Menu id={id} /></QueryClientProvider>
    const { rerender } = render(ui('P'))
    await userEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /Child sessions/ }))
    await screen.findByTestId('session-detach-panel')
    // The chat loses its children: the dialog goes.
    children = []
    await qc.invalidateQueries({ queryKey: queryKeys.sessionDetach('P') })
    await waitFor(() => expect(screen.queryByTestId('session-detach-panel')).toBeNull())
    // They come back (or Back/Forward returns to this chat): nothing opens by itself.
    children = [{ id: 'C1', title: 'Builder' }]
    await qc.invalidateQueries({ queryKey: queryKeys.sessionDetach('P') })
    await screen.findByRole('button', { name: 'Actions' })
    await waitFor(() => expect(fetchMock.mock.calls.filter(([p]) => String(p).endsWith('/children')).length).toBeGreaterThan(2))
    expect(screen.queryByTestId('session-detach-panel')).toBeNull()
    // Another chat and back: still closed.
    rerender(ui('Q'))
    rerender(ui('P'))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(6))
    expect(screen.queryByTestId('session-detach-panel')).toBeNull()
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
