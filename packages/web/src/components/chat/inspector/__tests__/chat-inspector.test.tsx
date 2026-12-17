import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { TodoOpenContext, ViewTabOpenContext } from '@/components/chat/file-open-context'
import { usageFixture } from '@/components/chat/session-status/__tests__/fixtures'
import type { ContextUsageWire } from '@/lib/api-context-usage'
import { ChatInspector } from '../chat-inspector'
import type { SessionInspectorWire } from '../inspector-api'
import { inspectorTabOf, pendingInspectorReveal, resetInspectorStoreForTest, revealInspectorSection, setInspectorTab } from '../inspector-store'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import { takeScheduledEdit, useScheduledEditRequest } from '@/components/chat/scheduled-edit-request'

const fetchMock = vi.fn()
// The tree itself is covered by its own tests; here only that the tab shows it.
vi.mock('../sessions-panel', () => ({ SessionsPanel: () => <div data-testid="sessions-panel" /> }))
const sessionActions = { pinnedIds: new Set<string>() } as unknown as PaneSessionActions
vi.mock('@/lib/auth', async (orig) => ({ ...(await orig<typeof import('@/lib/auth')>()), authFetch: (...a: unknown[]) => fetchMock(...a) }))

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers({ 'content-type': 'application/json' }) })

function fixture(overrides: Partial<SessionInspectorWire> = {}): SessionInspectorWire {
  return {
    sessionId: 'S1',
    todos: {
      main: { id: 'OPS-12', title: 'Ship the export', status: 'executing' },
      others: [{ id: 'OPS-9', title: 'Review the plan', status: 'in_review' }],
    },
    engine: { engine: 'claude', model: 'opus', effort: 'high', fallback: { active: false, chain: ['codex · gpt-5.5'] }, profile: null },
    attachments: [{ name: 'shot.png', url: '/api/files/abc', kind: 'image', size: 2048 }],
    skills: Array.from({ length: 15 }, (_, i) => `skill-${String(i).padStart(2, '0')}`),
    mcpServers: ['browser'],
    spendUsd: 1.5,
    scheduledSends: null,
    ...overrides,
  }
}

let inspector: SessionInspectorWire
let usage: ContextUsageWire
let children: unknown[]
const openTodo = vi.fn(() => true)
const openView = vi.fn(() => true)

beforeEach(() => {
  localStorage.clear()
  resetInspectorStoreForTest()
  inspector = fixture()
  usage = usageFixture()
  children = []
  openTodo.mockClear()
  openView.mockClear()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (path: string) => {
    if (path.endsWith('/inspector')) return json(inspector)
    if (path.endsWith('/context-usage')) return json(usage)
    if (path.endsWith('/children')) return json(children)
    return json({ detachments: [], parentDetached: null, todoDetachment: null })
  })
})

function renderInspector(extra: { loading?: boolean; layout?: 'column' | 'overlay' | 'sheet'; onClose?: () => void; statusControl?: ReactNode; tabs?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (node: ReactNode) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TodoOpenContext.Provider value={openTodo}>
          <ViewTabOpenContext.Provider value={openView}>{node}</ViewTabOpenContext.Provider>
        </TodoOpenContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  return render(ui(
    <ChatInspector
      sessionId="S1"
      layout={extra.layout ?? 'column'}
      loading={extra.loading ?? false}
      status="idle"
      modelControl={<button type="button">Opus · High</button>}
      fallbackControl={<button type="button">Fallback</button>}
      statusControl={extra.statusControl}
      sessionActions={extra.tabs ? sessionActions : undefined}
      onClose={extra.onClose ?? (() => {})}
    />,
  ))
}

const section = (name: string) => screen.findByRole('region', { name })

describe('the context inspector', () => {
  it('lists the main Todo first, marked, then the others, and opens one as a tab', async () => {
    renderInspector()
    const todos = await section('Todos')
    const rows = within(todos).getAllByRole('link')
    expect(rows.map((row) => row.getAttribute('data-inspector-todo'))).toEqual(['OPS-12', 'OPS-9'])
    expect(within(rows[0]).getByText('Main')).toBeTruthy()
    expect(within(rows[1]).queryByText('Main')).toBeNull()
    fireEvent.click(rows[1])
    expect(openTodo).toHaveBeenCalledWith('OPS-9', 'S1')
  })

  it("pads each section's heading row so its rounded highlight stays off the dividers", async () => {
    renderInspector()
    for (const name of ['Todos', 'Model', 'Attachments', 'Spend']) {
      const heading = (await section(name)).querySelector('h3')
      expect(heading?.className).toContain('py-1.5')
    }
  })

  it("names each Todo's state once: in the row's words, not again by its disc", async () => {
    renderInspector()
    const todos = await section('Todos')
    const [main, other] = within(todos).getAllByRole('link')
    expect(within(main).queryAllByRole('img', { name: 'In progress' })).toHaveLength(0)
    expect(within(main).getAllByText('In progress')).toHaveLength(1)
    expect(within(other).queryAllByRole('img', { name: 'In review' })).toHaveLength(0)
    expect(within(other).getAllByText('In review')).toHaveLength(1)
  })

  it('shows the chooser that switches the model and the fallback block it is given', async () => {
    renderInspector()
    const model = await section('Model')
    expect(within(model).getByRole('button', { name: 'Opus · High' })).toBeTruthy()
    expect(within(model).getByRole('button', { name: 'Fallback' })).toBeTruthy()
  })

  it("tells what the session is working on above the sections, and draws no block when it is idle", async () => {
    const working = renderInspector({ statusControl: <span role="status">Senior Developer working</span> })
    await section('Model')
    const status = document.querySelector('[data-inspector-status]') as HTMLElement
    expect(within(status).getByRole('status').textContent).toBe('Senior Developer working')
    expect(status.nextElementSibling?.getAttribute('data-inspector-section')).not.toBeNull()
    working.unmount()
    renderInspector({ statusControl: null })
    await section('Model')
    expect((document.querySelector('[data-inspector-status]') as HTMLElement).childElementCount).toBe(0)
  })

  it('in the phone sheet has a Context tab and a Sessions tab, and shows the one pressed', async () => {
    renderInspector({ tabs: true, layout: 'sheet' })
    await section('Model')
    expect(screen.getByRole('tab', { name: 'Context' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByTestId('sessions-panel')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Sessions' }))
    expect(screen.getByRole('tab', { name: 'Sessions' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('sessions-panel')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Model' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Context' }))
    expect(await section('Model')).toBeTruthy()
  })

  it('closes the phone sheet when the tab already shown is pressed again', async () => {
    const onClose = vi.fn()
    renderInspector({ tabs: true, layout: 'sheet', onClose })
    await section('Model')
    fireEvent.click(screen.getByRole('tab', { name: 'Sessions' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: 'Sessions' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('opens on the Sessions tab when the Sessions button asks, and takes the request', async () => {
    renderInspector({ tabs: true })
    await section('Model')
    act(() => { revealInspectorSection('S1', 'sessions') })
    expect(await screen.findByTestId('sessions-panel')).toBeTruthy()
    await waitFor(() => expect(pendingInspectorReveal('S1')).toBeNull())
    act(() => { revealInspectorSection('S1', 'teammates') })
    expect(inspectorTabOf('S1')).toBe('context')
    expect(await section('Model')).toBeTruthy()
  })

  it('beside the chat draws no tabs (the rail chooses the view) and titles the view shown', async () => {
    const column = renderInspector({ tabs: true })
    await section('Model')
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Context' })).toBeTruthy()
    act(() => { setInspectorTab('S1', 'sessions') })
    expect(await screen.findByRole('heading', { name: 'Sessions' })).toBeTruthy()
    expect(screen.getByTestId('sessions-panel')).toBeTruthy()
    act(() => { setInspectorTab('S1', 'context') })
    column.unmount()
  })

  it('names itself after the view shown, with no hide button in its header', async () => {
    renderInspector({ tabs: true })
    expect(await screen.findByRole('heading', { name: 'Context' })).toBeTruthy()
    expect(screen.getByRole('complementary', { name: 'Context inspector' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Hide / })).toBeNull()
    act(() => setInspectorTab('S1', 'sessions'))
    expect(screen.getByRole('complementary', { name: 'Sessions inspector' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Sessions' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Hide / })).toBeNull()
  })

  it('draws the tabs in the phone sheet, and has none where there are no session actions', async () => {
    const sheet = renderInspector({ tabs: true, layout: 'sheet' })
    await section('Model')
    expect(screen.getByRole('tablist', { name: 'Inspector views' })).toBeTruthy()
    sheet.unmount()
    renderInspector()
    await section('Model')
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Context' })).toBeTruthy()
  })

  it('shows the context used with Compact now, and why it cannot run while the turn does', async () => {
    renderInspector({ loading: true })
    const context = await section('Context window')
    expect(within(context).getByRole('button', { name: 'Compact now' }).hasAttribute('disabled')).toBe(true)
    expect(within(context).getByTestId('compact-reason').textContent).toMatch(/busy/)
  })

  it('opens an attachment as a view tab', async () => {
    renderInspector()
    const attachments = await section('Attachments')
    fireEvent.click(within(attachments).getByRole('button', { name: /Attachments/ }))
    fireEvent.click(within(attachments).getByRole('link', { name: /shot\.png/ }))
    expect(openView).toHaveBeenCalledWith({ url: '/api/files/abc', name: 'shot.png' }, 'S1')
  })

  it('shows the MCP servers and the first skills, with the rest on request', async () => {
    renderInspector()
    const tools = await section('Skills and MCP servers')
    fireEvent.click(within(tools).getByRole('button', { name: /Skills and MCP servers/ }))
    expect(within(tools).getByText('browser')).toBeTruthy()
    expect(within(tools).queryByText('skill-14')).toBeNull()
    fireEvent.click(within(tools).getByRole('button', { name: '3 more' }))
    expect(within(tools).getByText('skill-14')).toBeTruthy()
  })

  it('shows the spend', async () => {
    renderInspector()
    expect((await screen.findByTestId('inspector-spend')).textContent).toBe('$1.50')
  })

  it('hides every section the gateway has nothing for, and invents nothing', async () => {
    inspector = fixture({ todos: { main: null, others: [] }, attachments: [], skills: [], mcpServers: [], spendUsd: null, engine: { engine: 'codex', model: null, effort: null, fallback: null, profile: null } })
    usage = usageFixture({ engine: 'codex', contextTokens: null, compact: { available: false, reason: { code: 'unsupported', message: 'no' } } })
    renderInspector()
    await section('Model')
    for (const name of ['Todos', 'Attachments', 'Skills and MCP servers', 'Spend', 'Scheduled sends', 'Context window', 'Teammates']) {
      expect(screen.queryByRole('region', { name })).toBeNull()
    }
  })

  it('lists the teammates when the chat has child sessions', async () => {
    children = [{ id: 'C1', title: 'Builder' }]
    renderInspector()
    const teammates = await section('Teammates')
    fireEvent.click(within(teammates).getByRole('button', { name: /Teammates/ }))
    expect(within(teammates).getByTestId('session-detach-panel')).toBeTruthy()
  })

  it('opens a section another surface asked for', async () => {
    renderInspector()
    const attachments = await section('Attachments')
    expect(within(attachments).queryByRole('link')).toBeNull()
    act(() => { revealInspectorSection('S1', 'attachments') })
    await waitFor(() => expect(within(attachments).getByRole('link', { name: /shot\.png/ })).toBeTruthy())
  })

  describe('scheduled sends', () => {
    const sends = [
      { id: 'sm-1', at: new Date(2026, 11, 9, 9, 0).toISOString(), preview: 'Send the weekly report' },
      { id: 'sm-2', at: new Date(2026, 11, 9, 14, 30).toISOString(), preview: 'Ping the reviewer' },
    ]

    it('is hidden when nothing is scheduled, and when the gateway answers null', async () => {
      inspector = fixture({ scheduledSends: [] })
      const first = renderInspector()
      await section('Spend')
      expect(screen.queryByRole('region', { name: 'Scheduled sends' })).toBeNull()
      first.unmount()
      inspector = fixture({ scheduledSends: null })
      renderInspector()
      await section('Spend')
      expect(screen.queryByRole('region', { name: 'Scheduled sends' })).toBeNull()
    })

    it('lists each send in the order given, with its count, time and preview, after Spend', async () => {
      inspector = fixture({ scheduledSends: sends })
      renderInspector()
      const region = await section('Scheduled sends')
      const rows = within(region).getAllByRole('button').filter((b) => b.hasAttribute('data-inspector-scheduled'))
      expect(rows.map((row) => row.getAttribute('data-inspector-scheduled'))).toEqual(['sm-1', 'sm-2'])
      expect(rows[0].textContent).toMatch(/09:00.*Send the weekly report/)
      expect(rows[1].textContent).toMatch(/14:30.*Ping the reviewer/)
      expect(within(region).getByRole('heading').textContent).toContain('2')
      const order = [...document.querySelectorAll('[data-inspector-section]')].map((el) => el.getAttribute('data-inspector-section'))
      expect(order.indexOf('scheduled')).toBeGreaterThan(order.indexOf('spend'))
    })

    it("asks the strip to open that row's editor when it is clicked", async () => {
      inspector = fixture({ scheduledSends: sends })
      const seen: Array<string | undefined> = []
      function Watch() {
        seen.push(useScheduledEditRequest('S1')?.id)
        return null
      }
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <Watch />
            <ChatInspector sessionId="S1" layout="column" loading={false} status="idle" modelControl={<span />} fallbackControl={<span />} onClose={() => {}} />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      const region = await section('Scheduled sends')
      fireEvent.click(within(region).getByText('Ping the reviewer'))
      await waitFor(() => expect(seen.at(-1)).toBe('sm-2'))
      act(() => { takeScheduledEdit('S1', 1e9) }) // a stale take changes nothing
      expect(seen.at(-1)).toBe('sm-2')
    })

    it.each(['sheet', 'overlay'] as const)('closes the inspector in the %s layout so the editor is not left behind it', async (layout) => {
      inspector = fixture({ scheduledSends: sends })
      const onClose = vi.fn()
      renderInspector({ layout, onClose })
      const region = await section('Scheduled sends')
      fireEvent.click(within(region).getByText('Ping the reviewer'))
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('stays open in the column layout, beside the strip', async () => {
      inspector = fixture({ scheduledSends: sends })
      const onClose = vi.fn()
      renderInspector({ layout: 'column', onClose })
      const region = await section('Scheduled sends')
      fireEvent.click(within(region).getByText('Ping the reviewer'))
      expect(onClose).not.toHaveBeenCalled()
    })

    it('breaks a long unbroken run in a preview instead of widening the column', async () => {
      inspector = fixture({ scheduledSends: [{ id: 'sm-9', at: sends[0].at, preview: `https://example.test/${'a'.repeat(150)}` }] })
      renderInspector()
      const region = await section('Scheduled sends')
      const preview = within(region).getByText(/https:\/\/example\.test\//)
      expect(preview.className).toContain('[overflow-wrap:anywhere]')
      expect(preview.className).toContain('max-w-full')
    })
  })
})
