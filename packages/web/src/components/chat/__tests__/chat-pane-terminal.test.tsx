import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { ChatPane } from '../chat-pane'
import type { PaneSessionActions } from '../pane-session-actions'
import { resetInspectorStoreForTest, revealInspectorSection } from '../inspector/inspector-store'

// A terminal session renders as its shell alone: no transcript and no
// composer, whether the pane learns it from session detail or from list meta.

const live = vi.hoisted(() => ({ session: null as Record<string, unknown> | null, hydrating: false }))

// The inspector reads its own queries; these tests are about the pane around it, so it shows only the controls the pane gives it.
vi.mock('@/components/chat/inspector/chat-inspector', () => ({ ChatInspector: ({ modelControl, fallbackControl }: { modelControl?: import('react').ReactNode; fallbackControl?: import('react').ReactNode }) => <aside aria-label="Context inspector">{modelControl}{fallbackControl}</aside> }))
vi.mock('@/components/chat/session-detach-panel', () => ({ ParentDetachedNotice: () => null, ChildSessionsList: () => null, useSessionChildren: () => ({ detachments: [], parentDetached: null, byId: new Map(), hasChildren: false }) }))
vi.mock('@/lib/api', () => ({ api: { updateSession: vi.fn(), sendMessage: vi.fn() } }))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock('@/hooks/use-features', () => ({ useFeatures: () => ({ data: { notesEnabled: false, staleChat: { enabled: false } }, isPending: false }) }))
vi.mock('@/hooks/use-live-session', () => ({
  useLiveSession: () => ({
    messages: [], streamingText: '', loading: false, hydrating: live.hydrating, session: live.session,
    error: null, liveContextTokens: null, backgroundActivity: null,
    reload: vi.fn(), beginSend: vi.fn(), failSend: vi.fn(), appendLocal: vi.fn(), reset: vi.fn(),
  }),
}))
vi.mock('@/components/chat/chat-input', () => ({ ChatInput: () => <div data-testid="chat-input" /> }))
vi.mock('@/components/chat/chat-messages', () => ({ ChatMessages: () => <div data-testid="messages" /> }))
vi.mock('@/components/chat/model-selector-row', () => ({ ModelSelectorRow: () => null }))
vi.mock('@/components/chat/chat-employee-picker', () => ({ ChatEmployeePicker: () => null }))
vi.mock('@/components/chat/background-activity-status', () => ({ BackgroundActivityStatus: () => null }))
vi.mock('@/components/chat/cli-keybar', () => ({ CliKeybar: () => null }))
// A console's context inspector holds its details; it reads its own queries, so here it only says whose it is.
vi.mock('@/components/consoles/console-inspector', () => ({
  ConsoleInspector: ({ sessionId, layout }: { sessionId: string; layout: string }) => (
    <aside aria-label="Console context" data-session={sessionId} data-layout={layout} />
  ),
}))
vi.mock('@/components/chat/terminal-pane-body', () => ({
  TerminalPaneBody: ({ sessionId }: { sessionId: string }) => <div data-testid="terminal-body" data-session={sessionId} />,
}))

function renderPane(props: Partial<React.ComponentProps<typeof ChatPane>> = {}) {
  return render(<ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} {...props} />)
}

beforeEach(() => {
  localStorage.clear()
  resetInspectorStoreForTest()
})

describe('ChatPane for a terminal session', () => {
  it('renders the shell alone — no transcript, no composer', () => {
    live.session = { id: 's1', status: 'idle', engine: 'terminal', source: 'terminal' }
    live.hydrating = false
    renderPane({ viewMode: 'chat' })
    expect(screen.getByTestId('terminal-body').getAttribute('data-session')).toBe('s1')
    expect(screen.queryByTestId('chat-input')).toBeNull()
    expect(screen.queryByTestId('messages')).toBeNull()
  })

  it('renders a terminal from list meta before the session detail has loaded', () => {
    live.session = null
    live.hydrating = true
    renderPane({ terminal: true })
    expect(screen.getByTestId('terminal-body')).toBeTruthy()
    expect(screen.queryByTestId('chat-input')).toBeNull()
  })

  it('stays a chat for any other session', () => {
    live.session = { id: 's1', status: 'idle', engine: 'claude', source: 'web' }
    live.hydrating = false
    renderPane()
    expect(screen.queryByTestId('terminal-body')).toBeNull()
    expect(screen.getByTestId('chat-input')).toBeTruthy()
  })

  it('puts the console\'s details in the context inspector beside the terminal, not the chat\'s context', () => {
    live.session = { id: 's1', status: 'idle', engine: 'terminal', source: 'terminal' }
    live.hydrating = false
    renderPane()
    const aside = screen.getByRole('complementary', { name: 'Console context' })
    expect(aside.getAttribute('data-session')).toBe('s1')
    expect(aside.getAttribute('data-layout')).toBe('column')
    expect(screen.queryByRole('complementary', { name: 'Context inspector' })).toBeNull()
  })

  it('folds the console\'s inspector to the rail toggle and opens it again, and remembers it for that console', () => {
    live.session = { id: 's1', status: 'idle', engine: 'terminal', source: 'terminal' }
    live.hydrating = false
    const { unmount } = renderPane()
    const context = () => screen.getByRole('button', { name: 'Context' })
    expect(context().getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(context())
    expect(screen.queryByRole('complementary', { name: 'Console context' })).toBeNull()
    expect(context().getAttribute('aria-pressed')).toBe('false')
    unmount()
    renderPane()
    expect(screen.queryByRole('complementary', { name: 'Console context' })).toBeNull()
    fireEvent.click(context())
    expect(screen.getByRole('complementary', { name: 'Console context' })).toBeTruthy()
    expect(context().getAttribute('aria-pressed')).toBe('true')
  })
  it('has only Context on the rail, and its icon hides the bar even when Sessions was what was last asked for', () => {
    live.session = { id: 's1', status: 'idle', engine: 'terminal', source: 'terminal' }
    live.hydrating = false
    revealInspectorSection('s1', 'sessions')
    renderPane({ sessionActions: { pinnedIds: new Set() } as unknown as PaneSessionActions })
    expect(screen.queryByRole('button', { name: 'Sessions' })).toBeNull()
    const context = screen.getByRole('button', { name: 'Context' })
    expect(context.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(context)
    expect(screen.queryByRole('complementary', { name: 'Console context' })).toBeNull()
    expect(context.getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the working dot on the rail while the bar is shown, since a console\'s bar has no status', () => {
    live.session = { id: 's1', status: 'idle', engine: 'terminal', source: 'terminal' }
    live.hydrating = false
    renderPane({ viewMode: 'chat', delegatedActivity: { activeSessions: 1, employees: ['platform-lead'] } })
    expect(screen.getByRole('complementary', { name: 'Console context' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Working' })).toBeTruthy()
  })
})
