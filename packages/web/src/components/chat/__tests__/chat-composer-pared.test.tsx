import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatPane } from '@/components/chat/chat-pane'

/* FR-053: an existing chat's composer holds attach, the text field, Queue / Send now, voice, stop and send.
 * The model chooser and the context meter (Compact now) are the inspector's. A new chat has no session to
 * inspect, so its composer keeps the chooser it creates the chat with. */

const stable = vi.hoisted(() => ({
  org: { data: { employees: [] } },
  features: {
    data: { notesEnabled: false, staleChat: { enabled: false, tokenThreshold: 300_000, staleAfterMinutes: 60 } },
    isPending: false,
  },
  liveSession: {
    messages: [],
    streamingText: '',
    loading: false,
    hydrating: false,
    session: { id: 's1', status: 'idle', engine: 'claude', model: 'opus' },
    error: null,
    liveContextTokens: null,
    backgroundActivity: null,
    reload: () => {},
    beginSend: () => {},
    failSend: () => {},
    appendLocal: () => {},
    reset: () => {},
  },
  composerProps: [] as Array<Record<string, unknown>>,
}))

vi.mock('@/components/chat/session-detach-panel', () => ({ ParentDetachedNotice: () => null, TodoDetachedNotice: () => null, ChildSessionsList: () => null, useSessionChildren: () => ({ detachments: [], parentDetached: null, todoDetachment: null, byId: new Map(), hasChildren: false }) }))
vi.mock('@/lib/api', () => ({ api: { updateSession: vi.fn(() => Promise.resolve({})) }, get: vi.fn(() => new Promise(() => {})), post: vi.fn() }))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => stable.org }))
vi.mock('@/hooks/use-features', () => ({ useFeatures: () => stable.features }))
vi.mock('@/hooks/use-live-session', () => ({
  useLiveSession: () => stable.liveSession,
  shouldRecoverStuckTurn: () => false,
}))
vi.mock('@/components/chat/chat-input', () => ({
  ChatInput: (props: Record<string, unknown>) => {
    stable.composerProps.push(props)
    return <div data-testid="chat-input" />
  },
}))
vi.mock('@/components/chat/chat-messages', () => ({ ChatMessages: () => <div data-testid="messages" /> }))
vi.mock('@/components/chat/chat-employee-picker', () => ({ ChatEmployeePicker: () => null }))
vi.mock('@/components/chat/background-activity-status', () => ({ BackgroundActivityStatus: () => null }))
vi.mock('@/components/chat/cli-keybar', () => ({ CliKeybar: () => null }))
vi.mock('@/components/chat/model-selector-row', () => ({ ModelSelectorRow: () => <span data-testid="model-chooser" /> }))
vi.mock('@/components/chat/fallback-mode-chip', () => ({ FallbackModeChip: () => <span data-testid="fallback-chip" /> }))

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>
}

const lastComposer = () => stable.composerProps[stable.composerProps.length - 1]

beforeEach(() => {
  localStorage.clear()
  stable.composerProps = []
})

describe('the composer of an existing chat', () => {
  it('carries no model chooser and no context meter', async () => {
    render(wrap(<ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} />))
    await screen.findByTestId('chat-input')
    expect(lastComposer().selectorSlot).toBeUndefined()
    expect(lastComposer().sessionStatusSlot).toBeUndefined()
  })

  it('leaves the model chooser to the inspector beside it', async () => {
    render(wrap(<ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} />))
    const inspector = await screen.findByRole('complementary', { name: 'Context inspector' })
    expect(inspector.contains(screen.getByTestId('model-chooser'))).toBe(true)
  })
})

describe('the composer of a new chat', () => {
  it('keeps the model chooser it creates the chat with', async () => {
    render(wrap(<ChatPane sessionId={null} isActive onFocus={() => {}} subscribe={() => () => {}} />))
    await screen.findByTestId('chat-input')
    expect(lastComposer().selectorSlot).toBeDefined()
    expect(screen.queryByRole('complementary', { name: 'Context inspector' })).toBeNull()
  })
})
