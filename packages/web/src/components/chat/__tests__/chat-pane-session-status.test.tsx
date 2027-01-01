import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { answerAsk, renderAskHost, stubBrowserDialogs } from '@/test/ask'
import { inspectorTabOf, revealInspectorSection, resetInspectorStoreForTest, setInspectorOpen } from '@/components/chat/inspector/inspector-store'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import { useEffect, type ReactNode } from 'react'
import type { EnginesResponse } from '@/lib/api'
import { preloadMenuPopup } from '@/components/ui/menu-root'
import { ChatPane } from '../chat-pane'

const apiMocks = vi.hoisted(() => ({
  updateSession: vi.fn(() => Promise.resolve({})),
  sendMessage: vi.fn(() => Promise.resolve({})),
}))
vi.mock('@/components/chat/session-detach-panel', () => ({ ParentDetachedNotice: () => null, useSessionChildren: () => ({ detachments: [], parentDetached: null, children: [] }) }))
vi.mock('@/lib/api', () => ({ api: apiMocks }))
// Stable references: a fresh object per render would re-trigger the pane's effects.
const orgResult = { data: { employees: [] } }
const featuresResult = { data: { notesEnabled: false }, isPending: false }
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => orgResult }))
vi.mock('@/hooks/use-features', () => ({ useFeatures: () => featuresResult }))

const mounts = vi.hoisted(() => [] as string[])
const live = vi.hoisted(() => ({ state: {} as Record<string, unknown> }))
vi.mock('@/hooks/use-live-session', () => ({ useLiveSession: () => live.state }))

const composer = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }))
vi.mock('@/components/chat/chat-input', () => ({
  ChatInput: (props: Record<string, unknown>) => {
    composer.props.push(props)
    return <div data-testid="chat-input" />
  },
}))
vi.mock('@/components/chat/new-chat-start', () => ({ NewChatStart: () => null }))
vi.mock('@/components/chat/model-selector-row', async (importActual) => ({
  ...(await importActual<typeof import('@/components/chat/model-selector-row')>()),
  ModelSelectorRow: () => null,
}))
vi.mock('@/components/chat/chat-messages', () => ({ ChatMessages: () => <div data-testid="messages" /> }))
vi.mock('@/components/chat/chat-employee-picker', () => ({ ChatEmployeePicker: () => null }))
vi.mock('@/components/chat/background-activity-status', () => ({ BackgroundActivityStatus: () => null }))
vi.mock('@/components/chat/cli-keybar', () => ({ CliKeybar: () => null }))
vi.mock('@/components/chat/inspector/chat-inspector', () => ({
  ChatInspector: (props: Record<string, unknown>) => {
    useEffect(() => { mounts.push(String(props.sessionId)) }, [])
    const { modelControl: _model, fallbackControl: _fallback, statusControl: _status, session: _session, onClose: _close, ...figures } = props
    return <aside data-testid="inspector" data-props={JSON.stringify(figures)} />
  },
}))

vi.mock('@/components/chat/inspector/inspector-sheet', () => ({
  InspectorLineButton: ({ label, onOpen }: { label: string; onOpen: () => void }) => <button type="button" data-testid="new-chat-line" aria-label={label} onClick={onOpen} />,
  InspectorSheet: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div data-testid="new-chat-sheet">{children}</div> : null),
  PhoneInspector: (props: { open: boolean; sessionId: string; onOpenChange: (open: boolean) => void }) => (
    <>
      <button type="button" data-testid="context-line" data-session={props.sessionId} onClick={() => props.onOpenChange(true)}>context</button>
      {props.open ? <div data-testid="inspector-sheet" data-session={props.sessionId} /> : null}
    </>
  ),
}))

function renderPane(sessionId: string | null) {
  return render(
    <ChatPane sessionId={sessionId} isActive onFocus={() => {}} subscribe={() => () => {}} />,
  )
}

describe('the context figures of a chat', () => {
  beforeEach(() => {
    live.state = {
      messages: [],
      streamingText: '',
      loading: false,
      hydrating: false,
      session: { id: 's1', status: 'idle', engine: 'claude', model: 'opus', lastContextTokens: 42_000 },
      error: null,
      liveContextTokens: 55_000,
      backgroundActivity: null,
      reload: vi.fn(),
      beginSend: vi.fn(),
      failSend: vi.fn(),
      appendLocal: vi.fn(),
      reset: vi.fn(),
    }
    localStorage.clear()
    composer.props = []
  })

  it('go to the inspector, with the status and token figures; the composer has no meter', () => {
    renderPane('s1')
    const props = JSON.parse(screen.getByTestId('inspector').getAttribute('data-props') ?? '{}')
    expect(props).toMatchObject({
      sessionId: 's1',
      loading: false,
      status: 'idle',
      lastContextTokens: 42_000,
      liveContextTokens: 55_000,
    })
    expect(composer.props.at(-1)?.sessionStatusSlot).toBeUndefined()
  })

  it('passes the pane turn flag so a running turn blocks the manual compact', () => {
    live.state = { ...live.state, loading: true }
    renderPane('s1')
    const props = JSON.parse(screen.getByTestId('inspector').getAttribute('data-props') ?? '{}')
    expect(props.loading).toBe(true)
  })

  it('starts a fresh inspector (and meter) when the pane switches to another session', () => {
    mounts.length = 0
    const pane = (id: string) => (
      <ChatPane sessionId={id} isActive onFocus={() => {}} subscribe={() => () => {}} />
    )
    const { rerender } = render(pane('s1'))
    rerender(pane('s2'))
    expect(mounts).toEqual(['s1', 's2'])
  })

  it('keeps a rail of view icons at the right edge: an icon shows its view, the one already shown hides it, and the rail stays', () => {
    resetInspectorStoreForTest()
    setInspectorOpen('s1', false)
    render(<ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} sessionActions={{ pinnedIds: new Set() } as unknown as PaneSessionActions} />)
    const context = () => screen.getByRole('button', { name: 'Context' })
    const sessions = () => screen.getByRole('button', { name: 'Sessions' })
    expect(screen.queryByTestId('inspector')).toBeNull()
    expect(context().getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(sessions())
    expect(screen.getByTestId('inspector')).toBeTruthy()
    expect(inspectorTabOf('s1')).toBe('sessions')
    expect(sessions().getAttribute('aria-pressed')).toBe('true')
    expect(context().getAttribute('aria-pressed')).toBe('false')
    // The other icon switches the view without closing the bar.
    fireEvent.click(context())
    expect(screen.getByTestId('inspector')).toBeTruthy()
    expect(inspectorTabOf('s1')).toBe('context')
    expect(context().getAttribute('aria-pressed')).toBe('true')
    // The shown one hides the bar; the rail is still there to bring it back.
    fireEvent.click(context())
    expect(screen.queryByTestId('inspector')).toBeNull()
    expect(sessions().getAttribute('aria-pressed')).toBe('false')
  })

  it('has no Sessions icon on the rail where the page gives the pane no session actions', () => {
    resetInspectorStoreForTest()
    setInspectorOpen('s1', false)
    renderPane('s1')
    expect(screen.getByRole('button', { name: 'Context' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sessions' })).toBeNull()
  })

  it('keeps the chat\'s actions above the Context icon, opened by the keyboard, copying this chat\'s id', async () => {
    resetInspectorStoreForTest()
    const copyId = vi.fn()
    // The menu's popup is fetched on first use; have it here so the test does not race the import.
    await preloadMenuPopup()
    render(<ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} sessionActions={{ pinnedIds: new Set(), copyId } as unknown as PaneSessionActions} />)
    const trigger = screen.getByRole('button', { name: /^Session menu for / })
    const rail = screen.getByRole('toolbar', { name: 'Inspector views' })
    expect(rail.querySelector('button')).toBe(trigger)
    // Never hidden until a hover: no class that fades or removes it at rest.
    expect(trigger.className).not.toMatch(/(^|\s|:)(opacity-0|hidden|invisible)(\s|$)/)
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Copy Session ID' }))
    expect(copyId).toHaveBeenCalledWith('s1')
  })

  it('shows a rename made from the rail at once, on the rail and in the next prompt', async () => {
    resetInspectorStoreForTest()
    await preloadMenuPopup()
    stubBrowserDialogs()
    renderAskHost()
    const rename = vi.fn(() => Promise.resolve())
    live.state = { ...live.state, session: { id: 's1', status: 'idle', engine: 'claude', title: 'Before' } }
    render(<ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} sessionActions={{ pinnedIds: new Set(), rename } as unknown as PaneSessionActions} />)
    await userEvent.click(screen.getByRole('button', { name: 'Session menu for Before' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    await answerAsk('Rename', 'After')
    await waitFor(() => expect(rename).toHaveBeenCalledWith('s1', 'After'))
    expect(screen.getByRole('button', { name: 'Session menu for After' })).toBeTruthy()
  })

  it('shows a rename made from the title bar on the rail too', async () => {
    resetInspectorStoreForTest()
    await preloadMenuPopup()
    stubBrowserDialogs()
    renderAskHost()
    const rename = vi.fn(() => Promise.resolve())
    live.state = { ...live.state, session: { id: 's1', status: 'idle', engine: 'claude', title: 'Before' } }
    render(<ChatPane sessionId="s1" isActive multiPane onClose={() => {}} onFocus={() => {}} subscribe={() => () => {}} sessionActions={{ pinnedIds: new Set(), rename } as unknown as PaneSessionActions} />)
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Before' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    await answerAsk('Rename', 'After')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Session menu for After' })).toBeTruthy())
  })

  it('has no actions menu on the rail of a chat that is not started', () => {
    render(<ChatPane sessionId={null} isActive onFocus={() => {}} subscribe={() => () => {}} sessionActions={{ pinnedIds: new Set() } as unknown as PaneSessionActions} />)
    expect(screen.getByRole('toolbar', { name: 'Inspector views' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Session menu for / })).toBeNull()
  })

  it('has no session inspector, and no meter, on a new chat: its inspector holds only the model controls', () => {
    renderPane(null)
    expect(screen.queryByTestId('inspector')).toBeNull()
    expect(screen.getByRole('complementary', { name: 'Context inspector' }).querySelector('[data-inspector-section]:not([data-inspector-section="model"])')).toBeNull()
    expect(composer.props.at(-1)?.sessionStatusSlot).toBeUndefined()
  })
})

describe('the context inspector on a phone (T407)', () => {
  const wide = window.innerWidth
  beforeEach(() => {
    live.state = { ...live.state, session: { id: 's1', status: 'idle', engine: 'claude', model: 'opus', lastContextTokens: 42_000 } }
    localStorage.clear()
    resetInspectorStoreForTest()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    return () => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: wide }) }
  })

  it('is a context line above the composer, not a column or its toggle, and the line opens the sheet', () => {
    renderPane('s1')
    expect(screen.queryByTestId('inspector')).toBeNull()
    expect(screen.queryByRole('toolbar', { name: 'Inspector views' })).toBeNull()
    expect(screen.queryByTestId('inspector-sheet')).toBeNull()
    const line = screen.getByTestId('context-line')
    // Above the composer, in document order.
    expect(line.compareDocumentPosition(screen.getByTestId('chat-input')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(line)
    expect(screen.getByTestId('inspector-sheet').getAttribute('data-session')).toBe('s1')
  })

  it('opens the sheet when a section is asked for (a header\'s +N, the Sessions menu entry)', () => {
    renderPane('s1')
    act(() => { revealInspectorSection('s1', 'todos') })
    expect(screen.getByTestId('inspector-sheet')).toBeTruthy()
  })

  it('has a model line on a new chat, not a context line, and the line opens a sheet of the model controls', () => {
    renderPane(null)
    expect(screen.queryByTestId('context-line')).toBeNull()
    expect(screen.queryByTestId('new-chat-sheet')).toBeNull()
    fireEvent.click(screen.getByTestId('new-chat-line'))
    expect(screen.getByTestId('new-chat-sheet')).toBeTruthy()
  })

  it('names the model and the effort a new chat will run at on that line, before anything is sent', () => {
    localStorage.setItem('hundredfold-chat-new-session-selector', JSON.stringify({ engine: 'claude', model: 'sonnet-5', effortLevel: 'high' }))
    const registry = {
      default: 'claude',
      engines: { claude: { name: 'claude', available: true, defaultModel: 'sonnet-5', effortMechanism: 'claude-flag', models: [{ id: 'sonnet-5', label: 'Sonnet 5.5', supportsEffort: true, effortLevels: ['low', 'medium', 'high'] }] } },
    } as unknown as EnginesResponse
    render(<ChatPane sessionId={null} isActive onFocus={() => {}} subscribe={() => () => {}} engineRegistry={registry} />)
    expect(screen.getByTestId('new-chat-line').getAttribute('aria-label')).toBe('Model and fallback: Sonnet 5.5 · High. Open the context sheet')
  })
})
