import '@/test/preload-menus'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render as renderBare, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { SessionOpenContext } from '@/components/chat/file-open-context'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import type { Session } from '@/components/chat/session-signals'
import { markSessionRead } from '@/components/chat/chat-sidebar-prefs'
import { SESSIONS_SCOPE_KEY, SessionsPanel } from '../sessions-panel'
import { AskHost } from '@/components/ask-host'
import { answerAsk, findAsk, stubBrowserDialogs } from '@/test/ask'

const loaded = vi.hoisted(() => ({ sessions: [] as Session[] }))
vi.mock('@/hooks/use-sessions', () => ({ useSessions: () => ({ data: loaded.sessions }) }))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [{ name: 'dev', displayName: 'Senior Developer' }, { name: 'qa', displayName: 'Senior QA' }] } }) }))
vi.mock('@/routes/settings-provider', () => ({ useSettings: () => ({ settings: { employeeOverrides: {}, employeeEmojis: {} } }) }))

const principal = vi.hoisted(() => ({ value: { kind: 'operator' } as { kind: string } | null }))
vi.mock('@/hooks/use-principal', async (orig) => ({ ...(await orig<typeof import('@/hooks/use-principal')>()), usePrincipal: () => principal.value }))

/** The gateway: what the chat's own reads answer, and how it takes a detach. */
const gateway = vi.hoisted(() => ({
  view: {} as Record<string, unknown>,
  children: [] as Record<string, unknown>[],
  others: {} as Record<string, Record<string, unknown>>,
  post: (_path: string, _body: unknown): { status: number; body: unknown } => ({ status: 200, body: {} }),
  posts: [] as [string, unknown][],
}))
vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  authFetch: async (path: string, init?: RequestInit) => {
    const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body })
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as unknown
      gateway.posts.push([path, body])
      const { status, body: sent } = gateway.post(path, body)
      return answer(status, sent)
    }
    if (path.endsWith('/children')) return answer(200, gateway.children)
    const other = gateway.others[path.split('/').pop()!.split('?')[0]]
    return answer(200, other ?? gateway.view)
  },
}))

function render(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderBare(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

const s = (id: string, parentSessionId: string | null, extra: Partial<Session> = {}): Session => ({ id, parentSessionId, title: `Title ${id}`, status: 'idle', ...extra })
const open = vi.fn()
const actions: PaneSessionActions = {
  pinnedIds: new Set(['qa1']),
  rename: vi.fn(async () => {}),
  togglePin: vi.fn(),
  duplicate: vi.fn(),
  archive: vi.fn(),
  stop: vi.fn(),
  copyId: vi.fn(),
  delete: vi.fn(),
}

function renderPanel(current = 'dev1') {
  return render(
    <MemoryRouter>
      <SessionOpenContext.Provider value={open}>
        <SessionsPanel sessionId={current} actions={actions} />
      </SessionOpenContext.Provider>
    </MemoryRouter>,
  )
}
const rowIds = () => [...document.querySelectorAll('[data-session-row]')].map((row) => row.getAttribute('data-session-row'))
const row = (id: string) => document.querySelector(`[data-session-row="${id}"]`) as HTMLElement

beforeEach(() => {
  localStorage.clear()
  open.mockClear()
  principal.value = { kind: 'operator' }
  Object.assign(gateway, { view: {}, children: [], others: {}, posts: [], post: () => ({ status: 200, body: {} }) })
  loaded.sessions = [
    s('root', null, { employee: 'coo' }),
    s('dev1', 'root', { employee: 'dev' }),
    s('qa1', 'dev1', { employee: 'qa' }),
    s('dev2', 'root', { employee: 'dev' }),
  ]
})

describe('the Sessions tab', () => {
  it('deletes a session from its row only once the question is answered yes', async () => {
    stubBrowserDialogs()
    renderBare(<AskHost />)
    renderPanel()
    await userEvent.click(within(row('qa1')).getByRole('button', { name: 'Chat actions' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete session' }))
    expect(within(await findAsk()).getByText('Delete "Title qa1"?')).toBeTruthy()
    expect(actions.delete).not.toHaveBeenCalled()
    await answerAsk('Delete')
    await waitFor(() => expect(actions.delete).toHaveBeenCalledWith('qa1'))
    vi.unstubAllGlobals()
  })

  it('draws the whole tree the chat sits in, by default, and marks the chat itself', () => {
    renderPanel()
    expect(rowIds().sort()).toEqual(['dev1', 'dev2', 'qa1', 'root'])
    expect(row('dev1').getAttribute('aria-current')).toBe('true')
    expect(row('dev2').getAttribute('aria-current')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Whole tree' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('4 sessions')).toBeTruthy()
  })

  it('draws each session with the sidebar row: its title, agent avatar and actions menu', () => {
    renderPanel()
    const qa = row('qa1')
    expect(within(qa).getByText('Title qa1')).toBeTruthy()
    expect(qa.querySelector('[data-tree-depth="2"]')).not.toBeNull()
    expect(within(qa).getByRole('button', { name: 'Chat actions' })).toBeTruthy()
    // The row's own tooltip names the employee beside the title, as the sidebar's does.
    expect(qa.querySelector('[title="Senior QA · Title qa1"]')).not.toBeNull()
  })

  it('switches to the chat and its children only, without calling the chat an orphan, and keeps the choice', () => {
    const first = renderPanel()
    fireEvent.click(screen.getByRole('tab', { name: 'Children only' }))
    expect(rowIds().sort()).toEqual(['dev1', 'qa1'])
    expect(document.querySelector('[data-tree-marker]')).toBeNull()
    expect(localStorage.getItem(SESSIONS_SCOPE_KEY)).toBe('children')
    first.unmount()
    renderPanel()
    expect(screen.getByRole('tab', { name: 'Children only' }).getAttribute('aria-selected')).toBe('true')
    expect(rowIds().sort()).toEqual(['dev1', 'qa1'])
    fireEvent.click(screen.getByRole('tab', { name: 'Whole tree' }))
    expect(rowIds()).toHaveLength(4)
  })

  it('names the tree on screen as the panel of the selected tab, after a switch too', () => {
    renderPanel()
    for (const name of ['Whole tree', 'Children only', 'Whole tree']) {
      const tab = screen.getByRole('tab', { name })
      fireEvent.click(tab)
      expect(tab.getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel').id)
    }
  })

  it('shows a working session where it sits, with the way down to it from the top, and counts them', () => {
    loaded.sessions = loaded.sessions.map((session) => (session.id === 'qa1' ? { ...session, status: 'running' } : session))
    renderPanel('dev2')
    const working = document.querySelector('[data-session-working]')
    expect(working?.getAttribute('data-session-row')).toBe('qa1')
    expect(document.querySelectorAll('[data-session-working]')).toHaveLength(1)
    expect(rowIds()).toEqual(expect.arrayContaining(['root', 'dev1', 'qa1']))
    expect(within(working as HTMLElement).getByText('working')).toBeTruthy()
    expect(screen.getByText('1 working')).toBeTruthy()
  })

  it('fills only the open chat\'s row, never a working one, so a tree of working children is not all highlighted', () => {
    loaded.sessions = loaded.sessions.map((session) => (session.parentSessionId ? { ...session, status: 'running' } : session))
    renderPanel('dev1')
    const working = [...document.querySelectorAll('[data-session-working]')]
    expect(working.length).toBeGreaterThan(1)
    const fills = (id: string) => {
      const li = row(id)
      return [li, ...li.querySelectorAll<HTMLElement>('[data-tree-depth]')].filter((el) => /(^|\s)bg-\[var\(--(fill|accent)-/.test(el.className)).length
    }
    expect(fills('dev1')).toBe(1)
    for (const el of working) {
      if (el.getAttribute('data-session-row') !== 'dev1') expect(fills(el.getAttribute('data-session-row')!)).toBe(0)
    }
  })

  it('folds a parent like the sidebar, saying a working child is hidden', () => {
    loaded.sessions = loaded.sessions.map((session) => (session.id === 'qa1' ? { ...session, status: 'running' } : session))
    renderPanel('dev2')
    fireEvent.click(within(row('dev1')).getByRole('button', { name: /^Collapse Title dev1/ }))
    expect(rowIds()).not.toContain('qa1')
    expect(within(row('dev1')).getByTitle('1 nested session hidden, one still working')).toBeTruthy()
    fireEvent.click(within(row('dev1')).getByRole('button', { name: /^Expand Title dev1/ }))
    expect(rowIds()).toContain('qa1')
  })

  it('shows no count while nothing is working', () => {
    renderPanel()
    expect(document.querySelector('[data-sessions-working-count]')).toBeNull()
  })

  it('opens a session in the chat tab system when its row is pressed', () => {
    renderPanel()
    fireEvent.click(within(row('qa1')).getByText('Title qa1'))
    expect(open).toHaveBeenCalledWith('qa1')
  })

  it("answers a row's menu with the page's session actions", async () => {
    const user = userEvent.setup()
    renderPanel()
    await user.click(within(row('qa1')).getByRole('button', { name: 'Chat actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Unpin' }))
    expect(actions.togglePin).toHaveBeenCalledWith('qa1')
  })

  it('places a chat the loaded list does not hold from its own record', () => {
    loaded.sessions = []
    render(
      <MemoryRouter>
        <SessionsPanel sessionId="solo" current={s('solo', null, { employee: 'dev' })} actions={actions} />
      </MemoryRouter>,
    )
    expect(rowIds()).toEqual(['solo'])
  })

  it('says so when the chat is nowhere in the list', () => {
    loaded.sessions = []
    renderPanel('solo')
    expect(screen.getByText(/not in the loaded session list/)).toBeTruthy()
  })
  it('leaves out a console opened from the chat, as the sidebar does', () => {
    loaded.sessions = [s('dev1', null, { employee: 'dev' }), s('term', 'dev1', { engine: 'terminal', source: 'terminal' })]
    renderPanel()
    expect(rowIds()).toEqual(['dev1'])
    expect(screen.getByText('1 session')).toBeTruthy()
  })

  it('keeps a root from a source the sidebar does not list, and the other branches it holds', () => {
    loaded.sessions = [s('root', null, { source: 'telegram' }), s('dev1', 'root', { source: 'web' }), s('dev2', 'root', { source: 'web', status: 'running' })]
    renderPanel()
    expect(rowIds().sort()).toEqual(['dev1', 'dev2', 'root'])
    expect(screen.getByText('1 working')).toBeTruthy()
  })

  it('clears a row\'s unread mark when that session is read in another pane', () => {
    renderPanel()
    const unread = row('dev2').innerHTML
    const other = row('qa1').innerHTML
    act(() => markSessionRead('dev2'))
    expect(row('dev2').innerHTML).not.toBe(unread)
    expect(row('qa1').innerHTML).toBe(other)
  })
})

describe('detaching in the Sessions tab', () => {
  const AT = '2026-01-02T03:04:05Z'
  const detached = (childSessionId: string, suppressed = 3) => ({ childSessionId, createdAt: AT, createdBy: 'operator', suppressed })
  const chooseFrom = async (id: string, name: string) => {
    const user = userEvent.setup()
    await user.click(within(row(id)).getByRole('button', { name: 'Chat actions' }))
    await user.click(await screen.findByRole('menuitem', { name }))
  }
  const line = (id: string) => row(id).querySelector('[data-session-detached]')
  /** qa1 as its parent dev1 let it go, on both rows, as the gateway lists them. */
  const letGo = () => {
    loaded.sessions = loaded.sessions.map((session) => {
      if (session.id === 'dev1') return { ...session, detachments: [detached('qa1')] }
      return session.id === 'qa1' ? { ...session, parentDetached: { parentSessionId: 'dev1', createdAt: AT } } : session
    })
    gateway.view = { detachments: [detached('qa1')], parentDetached: null }
  }

  it('detaches a row from its own parent, at any depth', async () => {
    renderPanel('root')
    await chooseFrom('qa1', 'Detach from parent')
    await waitFor(() => expect(gateway.posts).toEqual([['/api/sessions/dev1/detach', { childSessionId: 'qa1' }]]))
    await chooseFrom('dev2', 'Detach from parent')
    await waitFor(() => expect(gateway.posts[1]).toEqual(['/api/sessions/root/detach', { childSessionId: 'dev2' }]))
  })

  it('offers it neither on a session nothing is above, nor to a board member', async () => {
    const user = userEvent.setup()
    const first = renderPanel()
    await user.click(within(row('root')).getByRole('button', { name: 'Chat actions' }))
    await screen.findByRole('menuitem', { name: 'Rename' })
    expect(screen.queryByRole('menuitem', { name: /etach|attach/ })).toBeNull()
    first.unmount()
    principal.value = { kind: 'member' }
    letGo()
    renderPanel()
    await user.click(within(row('qa1')).getByRole('button', { name: 'Chat actions' }))
    await screen.findByRole('menuitem', { name: 'Rename' })
    expect(screen.queryByRole('menuitem', { name: /etach|attach/ })).toBeNull()
    expect(line('qa1')?.textContent).toBe('Detached · 3 missed')
    expect(screen.queryByRole('button', { name: /^Re-attach/ })).toBeNull()
  })

  it('says under the row what its parent missed, counts it, and re-attaches it, leaving the focus on the row', async () => {
    letGo()
    renderPanel()
    expect(line('qa1')?.textContent).toContain('Detached · 3 missed')
    expect(line('qa1')?.querySelector('[title]')?.getAttribute('title')).toMatch(/^Detached .+\. 3 updates were not sent to its parent\.$/)
    expect(line('dev1')).toBeNull()
    expect(screen.getByText('1 detached')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Re-attach Title qa1' }))
    await waitFor(() => expect(gateway.posts).toEqual([['/api/sessions/dev1/reattach', { childSessionId: 'qa1' }]]))
    expect(document.activeElement).toBe(row('qa1').querySelector('[data-chat-session-row]'))
  })

  it('has no count of missed updates when there are none, and no detached count when nothing is', () => {
    const first = renderPanel()
    expect(document.querySelector('[data-sessions-detached-count]')).toBeNull()
    first.unmount()
    loaded.sessions = loaded.sessions.map((session) => (session.id === 'qa1' ? { ...session, parentDetached: { parentSessionId: 'dev1', createdAt: AT } } : session))
    renderPanel('dev2')
    expect(line('qa1')?.querySelector('span[title]')?.textContent).toBe('Detached')
  })

  it('counts a detached session hidden under a folded parent', () => {
    letGo()
    renderPanel('dev2')
    fireEvent.click(within(row('dev1')).getByRole('button', { name: /^Collapse/ }))
    expect(rowIds()).not.toContain('qa1')
    expect(screen.getByText('1 detached')).toBeTruthy()
  })

  it('shows and re-attaches one that a session above its parent let go, naming that session', async () => {
    loaded.sessions = loaded.sessions.map((session) => (session.id === 'root' ? { ...session, detachments: [detached('qa1', 1)] } : session))
    renderPanel()
    expect(line('qa1')?.querySelector('[title]')?.getAttribute('title')).toContain('1 update was not sent to Title root.')
    await chooseFrom('qa1', 'Re-attach to chat above')
    await waitFor(() => expect(gateway.posts).toEqual([['/api/sessions/root/reattach', { childSessionId: 'qa1' }]]))
  })

  it('explains a refused detach under its own row, naming every Todo, until dismissed or tried again', async () => {
    gateway.post = () => ({ status: 409, body: { error: "Not detached: this session's own Todo waits on TSK-4, TSK-5.", blockingTodos: ['TSK-4', 'TSK-5'] } })
    renderPanel()
    await chooseFrom('qa1', 'Detach from parent')
    const alert = await screen.findByRole('alert')
    expect(row('qa1').contains(alert)).toBe(true)
    expect(alert.textContent).toBe("Can't detach: its parent is waiting on TSK-4 and TSK-5 and would never hear it finish.")
    expect(line('qa1')).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss message' }))
    expect(screen.queryByRole('alert')).toBeNull()
    await chooseFrom('qa1', 'Detach from parent')
    await screen.findByRole('alert')
    gateway.post = () => ({ status: 200, body: {} })
    await chooseFrom('dev2', 'Detach from parent')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('lists every child of the chat, archived ones and those past the loaded page too, and can detach them', async () => {
    gateway.children = [s('qa1', 'dev1'), s('old', 'dev1'), s('filed', 'dev1', { archivedAt: AT })] as unknown as Record<string, unknown>[]
    renderPanel()
    await waitFor(() => expect(rowIds()).toEqual(expect.arrayContaining(['old', 'filed'])))
    expect(rowIds().filter((id) => id === 'qa1')).toHaveLength(1)
    expect(within(row('filed')).getByText('Archived')).toBeTruthy()
    expect(screen.getByText('6 sessions')).toBeTruthy()
    await chooseFrom('filed', 'Detach from parent')
    await waitFor(() => expect(gateway.posts).toEqual([['/api/sessions/dev1/detach', { childSessionId: 'filed' }]]))
  })

  it('finds a session the chat detached from that no list holds', async () => {
    gateway.view = { detachments: [detached('far', 0)], parentDetached: null }
    gateway.others = { far: { id: 'far', title: 'Title far', parentSessionId: 'someone-else', status: 'idle' } }
    renderPanel()
    await waitFor(() => expect(rowIds()).toContain('far'))
    expect(row('far').querySelector('[data-tree-depth="2"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Re-attach Title far' })).toBeTruthy()
  })
})
