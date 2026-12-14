import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { ChatPane } from '../chat-pane'

const apiMocks = vi.hoisted(() => ({
  updateSession: vi.fn(() => Promise.resolve({})),
  sendMessage: vi.fn(() => Promise.resolve({})),
}))
vi.mock('@/components/chat/session-detach-panel', () => ({ ParentDetachedNotice: () => null, ChildSessionsList: () => null, useSessionChildren: () => ({ detachments: [], parentDetached: null, byId: new Map(), hasChildren: false }) }))
vi.mock('@/lib/api', () => ({ api: apiMocks }))
// Stable references: a fresh object per render would re-trigger the pane's effects.
const orgResult = { data: { employees: [] } }
const featuresResult = { data: { notesEnabled: false, staleChat: { enabled: false } }, isPending: false }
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
vi.mock('@/components/chat/model-selector-row', () => ({ ModelSelectorRow: () => null }))
vi.mock('@/components/chat/chat-messages', () => ({ ChatMessages: () => <div data-testid="messages" /> }))
vi.mock('@/components/chat/chat-employee-picker', () => ({ ChatEmployeePicker: () => null }))
vi.mock('@/components/chat/background-activity-status', () => ({ BackgroundActivityStatus: () => null }))
vi.mock('@/components/chat/cli-keybar', () => ({ CliKeybar: () => null }))
vi.mock('@/components/chat/inspector/chat-inspector', () => ({
  ChatInspector: (props: Record<string, unknown>) => {
    useEffect(() => { mounts.push(String(props.sessionId)) }, [])
    const { modelControl: _model, fallbackControl: _fallback, onClose: _close, ...figures } = props
    return <aside data-testid="inspector" data-props={JSON.stringify(figures)} />
  },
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

  it('has no inspector, and no meter, on a new chat', () => {
    renderPane(null)
    expect(screen.queryByTestId('inspector')).toBeNull()
    expect(composer.props.at(-1)?.sessionStatusSlot).toBeUndefined()
  })
})
