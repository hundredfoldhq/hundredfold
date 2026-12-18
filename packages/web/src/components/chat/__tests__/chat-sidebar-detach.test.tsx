import '@/test/preload-menus'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { ChatSidebar } from '../chat-sidebar'

const AT = '2026-01-02T03:04:05Z'
const data = vi.hoisted(() => ({ sessions: [] as Record<string, unknown>[], principal: { kind: 'operator' } as { kind: string }, post: vi.fn() }))

vi.mock('@/hooks/use-sessions', () => ({
  useSessions: () => ({ data: data.sessions, isLoading: false }),
  usePinnedSessions: () => ({ data: [] }),
  useSessionCounts: () => ({ data: { counts: {}, perGroup: 8 } }),
  useSessionSearch: () => ({ data: undefined }),
  useUpdateSession: () => ({ mutate: vi.fn() }),
  useDeleteSession: () => ({ mutateAsync: vi.fn() }),
  useStopSession: () => ({ mutate: vi.fn() }),
  useArchiveSession: () => ({ mutateAsync: vi.fn() }),
  useUnarchiveSession: () => ({ mutateAsync: vi.fn() }),
  useBulkDeleteSessions: () => ({ mutateAsync: vi.fn() }),
  useDuplicateSession: () => ({ mutate: vi.fn() }),
}))
vi.mock('@/hooks/use-pins', () => ({ usePins: () => ({ data: new Set<string>() }), useTogglePin: () => ({ mutate: vi.fn() }) }))
vi.mock('@/hooks/use-principal', async (orig) => ({ ...(await orig<typeof import('@/hooks/use-principal')>()), usePrincipal: () => data.principal }))
vi.mock('@/lib/api', () => ({ api: { getOrg: () => Promise.resolve({ employees: [] }), getEmployee: () => Promise.resolve({}) } }))
vi.mock('@/routes/settings-provider', () => ({ useSettings: () => ({ settings: { portalName: 'Hundredfold', employeeOverrides: {} } }) }))
vi.mock('@/lib/auth', async (orig) => ({ ...(await orig<typeof import('@/lib/auth')>()), authFetch: (path: string, init?: RequestInit) => data.post(path, init) }))

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body })
const session = (id: string, parentSessionId: string | null, extra: Record<string, unknown> = {}) => ({ id, title: `Title ${id}`, source: 'web', parentSessionId, lastActivity: new Date().toISOString(), ...extra })

function renderTree(variant: 'desktop' | 'mobile', mode: 'tree' | 'all' = 'tree') {
  localStorage.setItem('hundredfold-sidebar-focus-mode', mode)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><ChatSidebar selectedId={null} onSelect={vi.fn()} onNewChat={vi.fn()} variant={variant} /></MemoryRouter>
    </QueryClientProvider>,
  )
}
const rowOf = (id: string) => screen.getAllByText(`Title ${id}`)[0].closest('[data-detach-row]') as HTMLElement
const openMenu = async (scope: HTMLElement) => {
  await userEvent.click(within(scope).getByRole('button', { name: 'Chat actions' }))
  await screen.findByRole('menuitem', { name: 'Rename' })
}

beforeEach(() => {
  localStorage.clear()
  data.principal = { kind: 'operator' }
  data.post.mockReset()
  data.post.mockResolvedValue(answer(200, {}))
  data.sessions = [
    session('top', null, { detachments: [{ childSessionId: 'gone', createdAt: AT, createdBy: 'operator', suppressed: 2 }] }),
    session('mid', 'top'),
    session('leaf', 'mid'),
    session('gone', 'top', { parentDetached: { parentSessionId: 'top', createdAt: AT } }),
  ]
})

describe.each(['desktop', 'mobile'] as const)("the sidebar's Tree view, %s", (variant) => {
  it('marks a detached row with an icon that says so in words, apart from an orphan, and re-attaches it from its menu', async () => {
    renderTree(variant)
    const icon = within(rowOf('gone')).getByRole('img', { name: 'Detached' })
    expect(icon.getAttribute('title')).toContain('2 updates were not sent to its parent.')
    expect(rowOf('gone').querySelector('[data-tree-marker]')).toBeNull()
    expect(within(rowOf('mid')).queryByRole('img', { name: 'Detached' })).toBeNull()
    expect(rowOf('gone').querySelector('[data-session-detached]')).toBeNull()
    await openMenu(rowOf('gone'))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Re-attach to parent' }))
    await waitFor(() => expect(data.post).toHaveBeenCalledWith('/api/sessions/top/reattach', expect.objectContaining({ body: JSON.stringify({ childSessionId: 'gone' }) })))
  })

  it('detaches a nested row from its own parent, and explains a refusal under it', async () => {
    data.post.mockResolvedValue(answer(409, { error: 'no', blockingTodos: ['TSK-4'] }))
    renderTree(variant)
    await openMenu(rowOf('leaf'))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Detach from parent' }))
    const alert = await screen.findByRole('alert')
    expect(data.post).toHaveBeenCalledWith('/api/sessions/mid/detach', expect.objectContaining({ body: JSON.stringify({ childSessionId: 'leaf' }) }))
    expect(rowOf('leaf').contains(alert)).toBe(true)
    expect(alert.textContent).toContain('waiting on TSK-4')
    await userEvent.click(within(alert).getByRole('button', { name: 'Dismiss message' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(rowOf('leaf').contains(document.activeElement)).toBe(true)
  })

  it('offers nothing on a root, nor to a board member', async () => {
    const first = renderTree(variant)
    await openMenu(rowOf('top'))
    expect(screen.queryByRole('menuitem', { name: /etach|attach/ })).toBeNull()
    first.unmount()
    data.principal = { kind: 'member' }
    renderTree(variant)
    await openMenu(rowOf('leaf'))
    expect(screen.queryByRole('menuitem', { name: /etach|attach/ })).toBeNull()
  })
})

it('offers nothing in a list that is not the tree', async () => {
  renderTree('desktop', 'all')
  const row = screen.getAllByText('Title leaf')[0].closest('[data-chat-session-row]')!.parentElement as HTMLElement
  await openMenu(row)
  expect(screen.queryByRole('menuitem', { name: /etach|attach/ })).toBeNull()
})
