import '@/test/preload-menus'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type React from 'react'
import type { EnginesResponse } from '@/lib/api'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { ChatPane } from '../chat-pane'
import { setInspectorOpen, resetInspectorStoreForTest } from '../inspector/inspector-store'

/** The new-chat pane sends, and previews, only a Claude profile it has confirmed. */

const apiMocks = vi.hoisted(() => ({
  updateSession: vi.fn(),
  createSession: vi.fn(),
  getFallbackPreview: vi.fn(),
  sendMessage: vi.fn(() => Promise.resolve({})),
}))
vi.mock('@/lib/api', () => ({ api: apiMocks }))

const orgResult = vi.hoisted(() => ({
  data: { employees: [{ name: 'remote-lead', displayName: 'Remote Lead', remoteHost: 'box-2' }] },
}))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => orgResult }))
vi.mock('@/hooks/use-features', () => ({
  useFeatures: () => ({ data: { notesEnabled: false, staleChat: { enabled: false, tokenThreshold: 1, staleAfterMinutes: 1 } }, isPending: false }),
}))

// `null` = the chains read has not loaded or failed (data undefined).
const declared: { current: string[] | null } = { current: ['work'] }
vi.mock('@/hooks/use-fallback-chains', () => ({
  useFallbackChains: () => ({
    data: declared.current
      ? { profiles: declared.current.map((name) => ({ name, account: name, configDir: `/x/${name}` })), subjects: [] }
      : undefined,
  }),
}))

let liveSessionState: Record<string, unknown>
let composerOnSend: ((message: string) => Promise<boolean>) | null = null
vi.mock('@/hooks/use-live-session', () => ({ useLiveSession: () => liveSessionState }))
const REG: EnginesResponse = {
  default: 'claude',
  engines: {
    claude: {
      name: 'claude', available: true, defaultModel: 'opus', effortMechanism: 'none',
      models: [{ id: 'opus', label: 'Opus', supportsEffort: false, effortLevels: [] }],
    },
    opencode: {
      name: 'opencode', available: true, defaultModel: 'x', effortMechanism: 'none',
      models: [{ id: 'x', label: 'X', supportsEffort: false, effortLevels: [] }],
    },
  },
}
// `undefined` = the engines read has not answered yet.
const registry: { current: EnginesResponse | undefined } = { current: REG }
vi.mock('@/hooks/use-model-registry', async (importActual) => {
  const actual = await importActual<typeof import('@/hooks/use-model-registry')>()
  return { ...actual, useModelRegistry: () => ({ data: registry.current, isLoading: !registry.current }) }
})
vi.mock('@/components/chat/chat-input', () => ({
  ChatInput: ({ selectorSlot, onSend }: { selectorSlot?: React.ReactNode; onSend: (message: string) => Promise<boolean> }) => {
    composerOnSend = onSend
    return <div data-testid="chat-input">{selectorSlot}</div>
  },
}))
vi.mock('@/components/chat/chat-messages', () => ({
  ChatMessages: ({ emptyState }: { emptyState?: React.ReactNode }) => <div data-testid="messages">{emptyState}</div>,
}))
vi.mock('@/components/chat/chat-employee-picker', () => ({
  ChatEmployeePicker: ({ onSelect }: { onSelect: (name: string | null) => void }) => (
    <button type="button" onClick={() => onSelect('remote-lead')}>pick remote employee</button>
  ),
}))
vi.mock('@/components/chat/background-activity-status', () => ({ BackgroundActivityStatus: () => null }))
vi.mock('@/components/chat/cli-keybar', () => ({ CliKeybar: () => null }))

beforeAll(() => {
  const g = globalThis as unknown as { ResizeObserver?: unknown }
  if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const proto = Element.prototype as unknown as Record<string, unknown>
  if (!proto.scrollIntoView) proto.scrollIntoView = () => {}
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false
  if (!proto.setPointerCapture) proto.setPointerCapture = () => {}
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {}
  if (!window.matchMedia) {
    window.matchMedia = (query: string) => ({ matches: true, media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }) as MediaQueryList
  }
})

const SELECTOR_KEY = 'hundredfold-chat-new-session-selector'
const remember = (profile: string) => localStorage.setItem(SELECTOR_KEY, JSON.stringify({ engine: 'claude', model: 'opus', profile }))
const remembered = () => JSON.parse(localStorage.getItem(SELECTOR_KEY) ?? '{}') as { profile?: string }

beforeEach(() => {
  localStorage.clear()
  resetInspectorStoreForTest()
  declared.current = ['work']
  registry.current = REG
  composerOnSend = null
  Object.values(apiMocks).forEach((m) => m.mockReset())
  apiMocks.getFallbackPreview.mockResolvedValue({ fallback: null })
  apiMocks.createSession.mockResolvedValue({ id: 'new-session' })
  liveSessionState = {
    messages: [], streamingText: '', loading: false, hydrating: false, session: null, error: null,
    liveContextTokens: null, backgroundActivity: null, reload: vi.fn(), beginSend: vi.fn(), failSend: vi.fn(),
    appendLocal: vi.fn(), reset: vi.fn(),
  }
})

const engines = () => within(screen.getByRole('group', { name: 'Engines' }))

function renderExisting(session: Record<string, unknown>) {
  liveSessionState = { ...liveSessionState, session: { id: 's1', status: 'idle', engine: 'claude', model: 'opus', ...session } }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} /></MemoryRouter>
    </QueryClientProvider>,
  )
}
const chipLabel = () => screen.getByRole('button', { name: /model and effort/i }).getAttribute('aria-label')
async function pickRow(name: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: /model and effort/i }))
  fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
  fireEvent.click(await engines().findByRole('button', { name }))
}

const paneClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const paneElement = () => (
  <QueryClientProvider client={paneClient}>
    <ChatPane sessionId={null} isActive onFocus={() => {}} subscribe={() => () => {}} />
  </QueryClientProvider>
)
const renderPane = () => render(paneElement())
const send = () => act(async () => { await composerOnSend?.('hello') })
const sentEngine = () => (apiMocks.createSession.mock.calls[0][0] as { engine?: string }).engine
const previewedEngines = () => apiMocks.getFallbackPreview.mock.calls.map((c) => (c[0] as { engine?: string }).engine)

describe('the new-chat pane and the Claude profile', () => {
  it('sends the remembered declared profile with the create request and previews its chain', async () => {
    remember('work')
    renderPane()
    await waitFor(() => expect(previewedEngines()).toContain('claude:work'))
    await send()
    expect(sentEngine()).toBe('claude:work')
  })

  it('sends the bare engine while the chains read has not confirmed the profile, and previews it too', async () => {
    declared.current = null
    remember('work')
    renderPane()
    await waitFor(() => expect(apiMocks.getFallbackPreview).toHaveBeenCalled())
    expect(previewedEngines()).not.toContain('claude:work')
    await send()
    expect(sentEngine()).toBe('claude')
  })

  it('still creates the chat on the remembered profile when its inspector, which holds the model controls, is folded', async () => {
    resetInspectorStoreForTest()
    setInspectorOpen('new-chat', false)
    remember('work')
    renderPane()
    await waitFor(() => expect(previewedEngines()).toContain('claude:work'))
    await send()
    expect(sentEngine()).toBe('claude:work')
  })

  it('sends the bare engine for a profile that is no longer declared, without erasing the remembered choice', async () => {
    remember('gone')
    renderPane()
    await waitFor(() => expect(apiMocks.getFallbackPreview).toHaveBeenCalled())
    await send()
    expect(sentEngine()).toBe('claude')
    expect(remembered().profile).toBe('gone')
  })

  it('sends the bare engine once a remote employee is picked, and keeps the remembered profile for later', async () => {
    renderPane()
    // A deliberate pick in the selector marks the composer as hand-edited, so the employee does not reset it.
    fireEvent.click(await screen.findByRole('button', { name: /model and effort/i }))
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    fireEvent.click(await engines().findByRole('button', { name: /claude · work/i }))
    expect(remembered().profile).toBe('work')

    fireEvent.click(screen.getByRole('button', { name: 'pick remote employee' }))
    await send()
    expect(apiMocks.createSession.mock.calls[0][0]).toMatchObject({ employee: 'remote-lead', engine: 'claude' })
    expect(remembered().profile).toBe('work')
  })

  it('settles the profile the same with the Model section folded, which unmounts the chooser', async () => {
    renderPane()
    await pickRow(/claude · work/i)
    fireEvent.click(screen.getByRole('button', { name: 'Model' }))
    expect(screen.queryByRole('button', { name: /model and effort/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'pick remote employee' }))
    await send()
    expect(apiMocks.createSession.mock.calls[0][0]).toMatchObject({ employee: 'remote-lead', engine: 'claude' })
  })

  it('replaces a remembered engine that is not installed while the bar is hidden', async () => {
    setInspectorOpen('new-chat', false)
    localStorage.setItem(SELECTOR_KEY, JSON.stringify({ engine: 'gone-engine', model: 'm' }))
    registry.current = undefined
    const { rerender } = renderPane()
    registry.current = REG
    rerender(paneElement())
    await send()
    expect(apiMocks.createSession.mock.calls[0][0]).toMatchObject({ engine: 'claude', model: 'opus' })
  })
})

const UNKNOWN = 'Unknown profile'

describe('an existing chat and the Claude profile', () => {
  beforeEach(() => { apiMocks.updateSession.mockResolvedValue({}) })

  it('seeds the selector from the session profile and shows own login when it has none', () => {
    const first = renderExisting({ claudeProfile: { name: 'work', key: 'k' } })
    expect(chipLabel()).toContain('Claude · work · Opus')
    first.unmount()
    renderExisting({ claudeProfile: null })
    expect(chipLabel()).toContain('Claude · Own login · Opus')
  })

  it('sends the profile with the update when it changed', async () => {
    renderExisting({ claudeProfile: null })
    await pickRow(/claude · work/i)
    await waitFor(() => expect(apiMocks.updateSession).toHaveBeenCalledTimes(1))
    expect(apiMocks.updateSession.mock.calls[0]).toEqual(['s1', expect.objectContaining({ engine: 'claude', profile: 'work' })])
  })

  it('sends null when the pick is own login', async () => {
    renderExisting({ claudeProfile: { name: 'work', key: 'k' } })
    await pickRow(/^claude · own login$/i)
    await waitFor(() => expect(apiMocks.updateSession).toHaveBeenCalledTimes(1))
    expect(apiMocks.updateSession.mock.calls[0][1]).toHaveProperty('profile', null)
  })

  it('leaves the profile out of an update that does not change it', async () => {
    renderExisting({ claudeProfile: { name: 'work', key: 'k' } })
    await pickRow(/claude · work/i)
    await waitFor(() => expect(apiMocks.updateSession).toHaveBeenCalled())
    expect(apiMocks.updateSession.mock.calls[0][1]).not.toHaveProperty('profile')
  })

  it('does not send a profile when the engine moves off claude', async () => {
    renderExisting({ claudeProfile: { name: 'work', key: 'k' } })
    await pickRow(/^opencode$/i)
    await waitFor(() => expect(apiMocks.updateSession).toHaveBeenCalled())
    expect(apiMocks.updateSession.mock.calls[0][1]).toMatchObject({ engine: 'opencode' })
    expect(apiMocks.updateSession.mock.calls[0][1]).not.toHaveProperty('profile')
  })

  it('rolls the selection back and shows the error when the gateway refuses (turn running)', async () => {
    apiMocks.updateSession.mockRejectedValue(new Error('Cannot switch engine or profile while a turn is running, waiting, or queued'))
    renderExisting({ claudeProfile: null })
    await pickRow(/claude · work/i)
    await waitFor(() => expect(chipLabel()).toContain('Claude · Own login'))
    if (!screen.queryByText(/Cannot switch/)) fireEvent.click(screen.getByRole('button', { name: /model and effort/i }))
    expect(await screen.findByText(/Cannot switch engine or profile while a turn is running/)).toBeTruthy()
  })

  it('offers the rows from the session\'s own employee, whatever employee the new-chat picker holds', async () => {
    // The pane's own session belongs to a remote employee: no rows, even though nothing is picked.
    const remote = renderExisting({ employee: 'remote-lead' })
    fireEvent.click(await screen.findByRole('button', { name: /model and effort/i }))
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    expect(await engines().findByRole('button', { name: /^claude$/i })).toBeTruthy()
    expect(engines().queryByRole('button', { name: /claude ·/i })).toBeNull()
    remote.unmount()
    renderExisting({ employee: 'local-lead' })
    await pickRow(/claude · work/i)
    expect(apiMocks.updateSession).toHaveBeenCalled()
  })

  it('says null for own login when coming back to claude after leaving it', async () => {
    renderExisting({ claudeProfile: { name: 'work', key: 'k' } })
    await pickRow(/^opencode$/i)
    await waitFor(() => expect(apiMocks.updateSession).toHaveBeenCalledTimes(1))
    expect(apiMocks.updateSession.mock.calls[0][1]).not.toHaveProperty('profile')
    await screen.findByRole('button', { name: /model and effort/i })
    // The menu may still be open on the main panel after the pick; reach the engine panel either way.
    if (!screen.queryByRole('button', { name: /switch engine/i })) fireEvent.click(screen.getByRole('button', { name: /model and effort/i }))
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    fireEvent.click(await engines().findByRole('button', { name: /^claude · own login$/i }))
    await waitFor(() => expect(apiMocks.updateSession).toHaveBeenCalledTimes(2))
    expect(apiMocks.updateSession.mock.calls[1][1]).toMatchObject({ engine: 'claude', profile: null })
  })

  it('shows a profile the config no longer declares as unknown, and moves off it to own login with null', async () => {
    renderExisting({ claudeProfile: { name: null, key: 'k' } })
    expect(chipLabel()).toContain(`Claude · ${UNKNOWN}`)
    await pickRow(/^claude · own login$/i)
    await waitFor(() => expect(apiMocks.updateSession).toHaveBeenCalled())
    expect(apiMocks.updateSession.mock.calls[0][1]).toHaveProperty('profile', null)
  })

  it('keeps the selection while its own update is in flight, even if an older record arrives', async () => {
    let finish: (v: unknown) => void = () => {}
    apiMocks.updateSession.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const view = renderExisting({ claudeProfile: null })
    await pickRow(/claude · work/i)
    liveSessionState = { ...liveSessionState, session: { ...(liveSessionState.session as object), lastContextTokens: 5 } }
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} /></MemoryRouter>
      </QueryClientProvider>,
    )
    expect(chipLabel()).toContain('Claude · work')
    await act(async () => { finish({}) })
  })

  it('never sends the unknown label as a profile', async () => {
    renderExisting({ claudeProfile: { name: null, key: 'k' } })
    fireEvent.click(await screen.findByRole('button', { name: /model and effort/i }))
    fireEvent.click((await screen.findAllByText('Opus')).at(-1)!)
    await waitFor(() => expect(apiMocks.updateSession).toHaveBeenCalled())
    expect(apiMocks.updateSession.mock.calls[0][1]).not.toHaveProperty('profile')
  })

  it('shows no profile segment for a remote employee\'s chat', () => {
    renderExisting({ employee: 'remote-lead' })
    expect(chipLabel()).toMatch(/^Model and effort: Claude · Opus/)
  })

  it('keeps "applies to your next message" when the record echoes this pane\'s own update', async () => {
    const view = renderExisting({ claudeProfile: null })
    await pickRow(/claude · work/i)
    await screen.findByText(/applies to your next message/i)
    liveSessionState = { ...liveSessionState, session: { ...(liveSessionState.session as object), claudeProfile: { name: 'work', key: 'k' } } }
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} /></MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(chipLabel()).toContain('Claude · work'))
    expect(screen.getByText(/applies to your next message/i)).toBeTruthy()
  })
})
