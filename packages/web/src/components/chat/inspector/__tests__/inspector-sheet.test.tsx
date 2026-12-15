import '@/test/preload-dialogs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { useState } from 'react'
import { usageFixture } from '@/components/chat/session-status/__tests__/fixtures'
import type { ContextUsageWire } from '@/lib/api-context-usage'
import { PhoneInspector } from '../inspector-sheet'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import type { SessionInspectorWire } from '../inspector-api'
import { resetInspectorStoreForTest } from '../inspector-store'

/** T407: on the phone, a context line above the composer opens the inspector as a bottom sheet. */

const fetchMock = vi.fn()
vi.mock('@/lib/auth', async (orig) => ({ ...(await orig<typeof import('@/lib/auth')>()), authFetch: (...a: unknown[]) => fetchMock(...a) }))

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers({ 'content-type': 'application/json' }) })

const inspector: SessionInspectorWire = {
  sessionId: 'S1',
  todos: { main: { id: 'OPS-12', title: 'Ship the export', status: 'executing' }, others: [] },
  engine: { engine: 'claude', model: 'opus', effort: 'high', fallback: null, profile: null },
  attachments: [], skills: [], mcpServers: [], spendUsd: 2.5, scheduledSends: null,
}
let usage: ContextUsageWire

beforeEach(() => {
  localStorage.clear()
  resetInspectorStoreForTest()
  usage = usageFixture()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (path: string) => {
    if (path.endsWith('/inspector')) return json(inspector)
    if (path.endsWith('/context-usage')) return json(usage)
    if (path.endsWith('/children')) return json([])
    return json({ detachments: [], parentDetached: null, todoDetachment: null })
  })
})

function Phone({ tabs = false }: { tabs?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <PhoneInspector
      open={open}
      onOpenChange={setOpen}
      sessionId="S1"
      loading={false}
      status="idle"
      lastContextTokens={null}
      liveContextTokens={null}
      modelControl={<button type="button">Opus · High</button>}
      fallbackControl={<button type="button">Fallback</button>}
      sessionActions={tabs ? ({ pinnedIds: new Set<string>() } as unknown as PaneSessionActions) : undefined}
    />
  )
}

function renderPhone(tabs = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter><Phone tabs={tabs} /></MemoryRouter></QueryClientProvider>)
}

describe('the phone context line and sheet', () => {
  it('reads the model by its display name, its effort and how full the window is', async () => {
    renderPhone()
    const line = await screen.findByRole('button', { name: /^Context: Opus 5\.5, high effort, \d+% of the context window\. Open the context sheet$/ })
    expect(line.getAttribute('aria-haspopup')).toBe('dialog')
    expect(line.textContent).toContain('Opus 5.5 · high')
    await waitFor(() => expect(within(line).getByTestId('context-meter-text').textContent).toMatch(/^\d+%$/))
  })

  it('opens the inspector as a sheet docked to the bottom, with its sections, and closes it', async () => {
    renderPhone()
    fireEvent.click(await screen.findByRole('button', { name: /Open the context sheet/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Context' })
    expect(sheet.getAttribute('data-placement')).toBe('sheet-bottom')
    expect(sheet.className).toContain('overflow-hidden')
    const aside = within(sheet).getByRole('complementary', { name: 'Context inspector' })
    expect(aside.getAttribute('data-chat-inspector')).toBe('sheet')
    // The sheet has its own close; the column's hide button is not drawn in it.
    expect(within(sheet).queryByRole('button', { name: 'Hide the context inspector' })).toBeNull()
    expect(await within(sheet).findByRole('region', { name: 'Model' })).toBeTruthy()
    expect(within(sheet).getByRole('button', { name: 'Opus · High' })).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Context' })).toBeNull())
  })

  it('names the view by its tabs where the chat has them, keeping the sheet title for a screen reader, and closes on the tab already shown', async () => {
    renderPhone(true)
    fireEvent.click(await screen.findByRole('button', { name: /Open the context sheet/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Context' })
    expect(within(sheet).getByRole('tab', { name: 'Context' }).getAttribute('aria-selected')).toBe('true')
    expect(within(sheet).getByRole('heading', { name: 'Context' }).className).toContain('sr-only')
    fireEvent.click(within(sheet).getByRole('tab', { name: 'Context' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Context' })).toBeNull())
  })

  it('shows a compaction started in the sheet on the line\'s ring: one flow for both', async () => {
    fetchMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.endsWith('/compact') && init?.method === 'POST') return json({ status: 'queued', sessionId: 'S1', engine: 'claude' })
      if (path.endsWith('/inspector')) return json(inspector)
      if (path.endsWith('/context-usage')) return json(usage)
      if (path.endsWith('/children')) return json([])
      return json({ detachments: [], parentDetached: null, todoDetachment: null })
    })
    renderPhone()
    fireEvent.click(await screen.findByRole('button', { name: /Open the context sheet/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Context' })
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Compact now' }))
    expect(await within(sheet).findByRole('button', { name: /Compacting…/ })).toBeTruthy()
    const ring = screen.getAllByTestId('context-meter-ring').find((node) => !sheet.contains(node))
    expect(ring?.getAttribute('class')).toContain('animate-pulse')
  })

  it('names a running compaction on the line, not by the ring\'s pulse alone', async () => {
    fetchMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.endsWith('/compact') && init?.method === 'POST') return json({ status: 'queued', sessionId: 'S1', engine: 'claude' })
      if (path.endsWith('/inspector')) return json(inspector)
      if (path.endsWith('/context-usage')) return json(usage)
      if (path.endsWith('/children')) return json([])
      return json({ detachments: [], parentDetached: null, todoDetachment: null })
    })
    renderPhone()
    const idle = await screen.findByRole('button', { name: /Open the context sheet/ })
    expect(idle.getAttribute('aria-label')).not.toMatch(/compacting/i)
    fireEvent.click(idle)
    const sheet = await screen.findByRole('dialog', { name: 'Context' })
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Compact now' }))
    await within(sheet).findByRole('button', { name: /Compacting…/ })
    const line = document.querySelector('[data-inspector-context-line]')!
    expect(line.getAttribute('aria-label')).toMatch(/, compacting\. Open the context sheet$/)
  })

  it('says "Context" alone before the session has a model, with no reading when the engine cannot measure', async () => {
    inspector.engine.model = null
    inspector.engine.effort = null
    usage = { ...usage, contextTokens: null, model: null, modelLabel: null, compact: { ...usage.compact, reason: { code: 'unsupported', message: 'no' } } } as ContextUsageWire
    renderPhone()
    const line = await screen.findByRole('button', { name: 'Context. Open the context sheet' })
    await waitFor(() => expect(within(line).queryByTestId('context-meter-text')).toBeNull())
    inspector.engine.model = 'opus'
    inspector.engine.effort = 'high'
  })
})
