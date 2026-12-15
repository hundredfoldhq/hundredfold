import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { ChatPane } from '../chat-pane'
import { PaneTabsContext, type PaneTabsBinding } from '../pane-tabs-context'
import { CHAT_SESSION_DND_MIME } from '@/routes/chat/chat-session-dnd'

let featuresState = {
  notesEnabled: false,
  staleChat: { enabled: true, tokenThreshold: 300_000, staleAfterMinutes: 60 },
}

const apiMocks = vi.hoisted(() => ({
  updateSession: vi.fn(() => Promise.resolve({})),
  sendMessage: vi.fn(() => Promise.resolve({})),
}))

const detachState = vi.hoisted(() => ({ parentDetached: null as { createdAt: string } | null, lastArg: undefined as string | null | undefined }))
// The inspector reads its own queries; these tests are about the pane around it, so it shows only the controls the pane gives it.
vi.mock('@/components/chat/inspector/chat-inspector', () => ({ ChatInspector: ({ modelControl, fallbackControl, statusControl }: { modelControl?: import('react').ReactNode; fallbackControl?: import('react').ReactNode; statusControl?: import('react').ReactNode }) => <aside aria-label="Context inspector">{statusControl}{modelControl}{fallbackControl}</aside> }))
vi.mock('@/components/chat/session-detach-panel', () => ({
  ParentDetachedNotice: ({ at, belowFloatingHeader }: { at: string; belowFloatingHeader?: boolean }) => <div data-testid="detached-notice-stub" data-below-header={String(Boolean(belowFloatingHeader))}>{at}</div>,
  ChildSessionsList: () => null,
  useSessionChildren: (sessionId: string | null) => { detachState.lastArg = sessionId; return { detachments: [], parentDetached: detachState.parentDetached, byId: new Map(), hasChildren: false } },
}))
vi.mock('@/lib/api', () => ({ api: apiMocks }))

// One object for every render: a new chat's selector pre-fill depends on the org, so a fresh one each time never settles.
const orgResult = vi.hoisted(() => ({ data: { employees: [{ name: 'platform-lead', displayName: 'Platform Lead' }] } }))
vi.mock('@/hooks/use-employees', () => ({
  useOrg: () => orgResult,
}))

vi.mock('@/hooks/use-features', () => ({
  useFeatures: () => ({ data: featuresState, isPending: false }),
}))

interface LiveSessionMockState {
  messages: unknown[]
  streamingText: string
  loading: boolean
  hydrating: boolean
  session: Record<string, unknown> | null
  error: Error | null
  liveContextTokens: number | null
  backgroundActivity: unknown
  reload: ReturnType<typeof vi.fn>
  beginSend: ReturnType<typeof vi.fn>
  adoptSent: ReturnType<typeof vi.fn>
  failSend: ReturnType<typeof vi.fn>
  appendLocal: ReturnType<typeof vi.fn>
  reset: ReturnType<typeof vi.fn>
}

const liveSessionDefaults: LiveSessionMockState = {
  messages: [],
  streamingText: '',
  loading: false,
  hydrating: false,
  session: { id: 's1', status: 'idle', engine: 'claude', model: 'opus' },
  error: null,
  liveContextTokens: null,
  backgroundActivity: null,
  reload: vi.fn(),
  beginSend: vi.fn(),
  adoptSent: vi.fn(),
  failSend: vi.fn(),
  appendLocal: vi.fn(),
  reset: vi.fn(),
}

let liveSessionState: LiveSessionMockState
let composerOnSend: ((message: string) => Promise<boolean>) | null
let messagesOnRetry: ((message: string) => void) | null
let composerActive: boolean | undefined

vi.mock('@/hooks/use-live-session', () => ({
  useLiveSession: () => liveSessionState,
}))

vi.mock('@/components/chat/chat-input', () => ({
  ChatInput: ({ selectorSlot, statusSlot, onSend, isActive }: {
    selectorSlot?: React.ReactNode
    statusSlot?: React.ReactNode
    onSend: (message: string) => Promise<boolean>
    isActive?: boolean
  }) => {
    composerOnSend = onSend
    composerActive = isActive
    return <div data-testid="chat-input" data-active={String(isActive)}>{selectorSlot}{statusSlot}</div>
  },
}))

vi.mock('@/components/chat/new-chat-start', () => ({ NewChatStart: () => null }))
vi.mock('@/components/chat/model-selector-row', () => ({
  ModelSelectorRow: ({ onChange }: { onChange: (next: { engine?: string; model?: string; effortLevel?: string }) => void }) => (
    <button
      type="button"
      onClick={() => onChange({ engine: 'codex', model: 'gpt-5.5', effortLevel: 'medium' })}
    >
      selector switch engine
    </button>
  ),
}))

vi.mock('@/components/chat/chat-messages', () => ({
  ChatMessages: ({ footer, onRetry, emptyState }: { footer?: React.ReactNode; onRetry?: (message: string) => void; emptyState?: React.ReactNode }) => {
    messagesOnRetry = onRetry ?? null
    return <div data-testid="messages">{footer}{emptyState}</div>
  },
}))

vi.mock('@/components/chat/chat-employee-picker', () => ({
  ChatEmployeePicker: ({ onSelect }: { onSelect: (name: string | null) => void }) => (
    <button type="button" data-testid="employee-picker" onClick={() => onSelect('platform-lead')} />
  ),
}))


vi.mock('@/components/chat/background-activity-status', () => ({
  BackgroundActivityStatus: ({ delegatedActivity, employeeDisplayNames }: {
    delegatedActivity?: { activeSessions: number; employees: string[] } | null
    employeeDisplayNames?: Record<string, string>
  }) => (
    <div data-testid="background-status">
      {delegatedActivity?.activeSessions ?? 0}:{employeeDisplayNames?.['platform-lead'] ?? ''}
    </div>
  ),
}))

vi.mock('@/components/chat/cli-keybar', () => ({
  CliKeybar: () => null,
}))

function renderPane(props: Partial<React.ComponentProps<typeof ChatPane>> = {}) {
  return render(
    <ChatPane
      sessionId="s1"
      isActive
      onFocus={() => {}}
      subscribe={() => () => {}}
      {...props}
    />,
  )
}

describe('ChatPane', () => {
  beforeEach(() => {
    detachState.parentDetached = null
    liveSessionState = { ...liveSessionDefaults }
    featuresState = {
      notesEnabled: false,
      staleChat: { enabled: true, tokenThreshold: 300_000, staleAfterMinutes: 60 },
    }
    apiMocks.updateSession.mockClear()
    apiMocks.sendMessage.mockReset()
    apiMocks.sendMessage.mockResolvedValue({})
    composerOnSend = null
    messagesOnRetry = null
    composerActive = undefined
    localStorage.clear()
  })

  describe('new chat employee, reported for the page header', () => {
    it('reports the employee the picker chooses', () => {
      const onNewChatEmployeeChange = vi.fn()
      renderPane({ sessionId: null, onNewChatEmployeeChange })
      expect(onNewChatEmployeeChange).not.toHaveBeenCalled()

      fireEvent.click(screen.getByTestId('employee-picker'))
      expect(onNewChatEmployeeChange).toHaveBeenCalledExactlyOnceWith('platform-lead')
    })

    it('reports nothing from a pane that stands another picker in the picker\'s place', () => {
      const onNewChatEmployeeChange = vi.fn()
      renderPane({ sessionId: null, newChatEmptyState: <div data-testid="other-picker" />, onNewChatEmployeeChange })
      expect(screen.queryByTestId('employee-picker')).toBeNull()
      expect(onNewChatEmployeeChange).not.toHaveBeenCalled()
    })

    it('reports nothing for an existing chat, which has no picker', () => {
      const onNewChatEmployeeChange = vi.fn()
      renderPane({ sessionId: 's1', onNewChatEmployeeChange })
      expect(screen.queryByTestId('employee-picker')).toBeNull()
      expect(onNewChatEmployeeChange).not.toHaveBeenCalled()
    })
  })

  it('shows no floating child panel, and no notice, for a session whose parent still listens', () => {
    detachState.parentDetached = null
    renderPane({ sessionId: 's1' })
    expect(screen.queryByTestId('detached-notice-stub')).toBeNull()
    expect(screen.queryByTestId('session-detach-panel')).toBeNull()
  })

  it('puts the parent-detached notice in the pane, below the floating header of a lone chat', () => {
    detachState.parentDetached = { createdAt: '2026-01-02T03:04:05Z' }
    const { container } = renderPane({ sessionId: 's1' })
    expect(screen.getByTestId('detached-notice-stub').getAttribute('data-below-header')).toBe('true')
    const body = container.querySelector<HTMLElement>('[data-chat-pane-body]')!
    // The transcript's own header band gives way to the notice, which starts below the page header.
    expect(body.style.getPropertyValue('--chat-header-band')).toBe('0px')
  })

  it('asks for no detach state on a new chat', () => {
    detachState.parentDetached = null
    renderPane({ sessionId: undefined })
    expect(detachState.lastArg).toBeNull()
    expect(screen.queryByTestId('detached-notice-stub')).toBeNull()
  })

  it('makes focus state real at the pane and composer boundaries', () => {
    const onFocus = vi.fn()
    const { container } = renderPane({ isActive: false, onFocus })

    expect(container.querySelector('[data-chat-pane-active="false"]')).toBeTruthy()
    expect(composerActive).toBe(false)
    fireEvent.focusIn(screen.getByTestId('chat-input'))
    expect(onFocus).toHaveBeenCalledOnce()
  })

  // A single plain transcript marks its body (data-composer-float); the composer sits below it in flow, so the
  // overlap the mark reserves is 0 (globals.css), but the mark is what tells the two layouts apart.
  it('marks a single plain transcript as the composer\'s float region', () => {
    const { container } = renderPane()

    expect(container.querySelector('[data-chat-pane-body]')?.hasAttribute('data-composer-float')).toBe(true)
    expect(container.querySelector('[data-chat-multi-pane]')).toBeNull()
  })

  it('leaves the float mark off beside other panes, and marks the pane as one of several', () => {
    const { container } = renderPane({ multiPane: true })

    expect(container.querySelector('[data-chat-pane-body]')?.hasAttribute('data-composer-float')).toBe(false)
    expect(container.querySelector('[data-chat-multi-pane]')).toBeTruthy()
  })

  it('leaves the float mark off under a terminal view', () => {
    const { container } = renderPane({ viewMode: 'cli' })

    expect(container.querySelector('[data-chat-pane-body]')?.hasAttribute('data-composer-float')).toBe(false)
  })

  it('renders pane-owned chrome only in a multi-pane layout, without a header close button', () => {
    const onFocus = vi.fn()
    liveSessionState = {
      ...liveSessionDefaults,
      loading: true,
      session: { id: 's1', title: '#9 - Focus work', employee: 'platform-lead', status: 'running' },
    }
    const binding: PaneTabsBinding = { renderStrip: () => <span data-testid="pane-tab-strip-stub" />, hasStrips: true, keep: () => undefined, shownDoc: () => null }
    const { rerender } = render(
      <PaneTabsContext.Provider value={binding}>
        <ChatPane
          sessionId="s1"
          isActive
          onFocus={onFocus}
          subscribe={() => () => {}}
          multiPane
          paneTitle="Warm title"
          paneEmployee="fallback-employee"
          onClose={vi.fn()}
        />
      </PaneTabsContext.Provider>,
    )

    expect(screen.getByTestId('chat-pane-title-bar')).toBeTruthy()
    expect(screen.getByTestId('pane-tab-strip-stub')).toBeTruthy()
    expect(screen.getByTestId('chat-pane-status-dot').getAttribute('style')).toContain('var(--system-blue)')
    expect(screen.queryByRole('button', { name: 'Close #9 - Focus work' })).toBeNull()

    rerender(
      <PaneTabsContext.Provider value={binding}>
        <ChatPane
          sessionId="s1"
          isActive
          onFocus={() => {}}
          subscribe={() => () => {}}
          multiPane={false}
          paneTitle="Warm title"
          paneEmployee="fallback-employee"
          onClose={vi.fn()}
        />
      </PaneTabsContext.Provider>,
    )
    expect(screen.queryByTestId('chat-pane-title-bar')).toBeNull()
  })

  it('lets session drags bubble to the grid while retaining file drops', () => {
    const outerDrop = vi.fn()
    const { container } = render(
      <div onDrop={outerDrop}>
        <ChatPane sessionId="s1" isActive onFocus={() => {}} subscribe={() => () => {}} />
      </div>,
    )
    const pane = container.querySelector<HTMLElement>('[data-chat-pane-session="s1"]')!
    fireEvent.drop(pane, {
      dataTransfer: { types: [CHAT_SESSION_DND_MIME], files: [], getData: () => 's2' },
    })
    expect(outerDrop).toHaveBeenCalledOnce()
    outerDrop.mockClear()

    fireEvent.drop(pane, {
      dataTransfer: { types: ['Files'], files: [new File(['x'], 'x.txt')] },
    })
    expect(outerDrop).not.toHaveBeenCalled()
  })

  it('returns failed delivery while retaining the optimistic bubble and retry path', async () => {
    apiMocks.sendMessage.mockRejectedValueOnce(new Error('transport aborted')).mockResolvedValueOnce({})
    renderPane()
    const first = await composerOnSend?.('Retry this message.')
    expect(first).toBe(false)
    expect(liveSessionState.beginSend).toHaveBeenCalledTimes(1)
    expect(liveSessionState.failSend).toHaveBeenCalledWith('transport aborted')

    messagesOnRetry?.('Retry this message.')

    await vi.waitFor(() => expect(apiMocks.sendMessage).toHaveBeenCalledTimes(2))
    expect(liveSessionState.beginSend).toHaveBeenCalledTimes(2)
    expect(liveSessionState.failSend).toHaveBeenCalledTimes(1)
  })

  it('a send while a turn runs waits behind it, and is matched to the id the gateway gave it', async () => {
    liveSessionState = { ...liveSessionDefaults, loading: true, session: { id: 's1', status: 'running', engine: 'claude', model: 'opus' } }
    apiMocks.sendMessage.mockResolvedValueOnce({ status: 'queued', messageId: 'canonical-1' })
    renderPane()
    expect(await composerOnSend?.('Next, the tests.')).toBe(true)
    expect(liveSessionState.beginSend).toHaveBeenLastCalledWith(expect.objectContaining({ content: 'Next, the tests.' }), { behindTurn: true })
    const localId = (liveSessionState.beginSend.mock.lastCall![0] as { id: string }).id
    expect(liveSessionState.adoptSent).toHaveBeenLastCalledWith(localId, { status: 'queued', messageId: 'canonical-1' })
  })

  it('a send with no turn running starts its own turn', async () => {
    renderPane()
    await composerOnSend?.('Hello.')
    expect(liveSessionState.beginSend).toHaveBeenLastCalledWith(expect.objectContaining({ content: 'Hello.' }), { behindTurn: false })
  })

  it('persists existing-chat engine switching on the same session', () => {
    const onNewChat = vi.fn()
    renderPane({ onNewChat })

    fireEvent.click(screen.getByRole('button', { name: /selector switch engine/i }))

    expect(apiMocks.updateSession).toHaveBeenCalledWith('s1', {
      engine: 'codex',
      model: 'gpt-5.5',
      effortLevel: 'medium',
    })
    expect(onNewChat).not.toHaveBeenCalled()
  })

  it('shows a lightweight loading status instead of an empty new-chat picker while a session hydrates', () => {
    vi.useFakeTimers()
    try {
      liveSessionState = { ...liveSessionDefaults, hydrating: true, session: null }

      renderPane()

      // The spinner is a threshold, not a default — see chat-hydration.
      act(() => { vi.advanceTimersByTime(250) })
      expect(screen.getByRole('status', { name: /loading chat/i })).toBeTruthy()
      expect(screen.queryByTestId('employee-picker')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('passes parent delegated activity and employee display names to the inspector status', () => {
    renderPane({
      delegatedActivity: { activeSessions: 1, employees: ['platform-lead'] },
    })

    expect(screen.getByRole('complementary', { name: 'Context inspector' }).contains(screen.getByTestId('background-status'))).toBe(true)
    expect(screen.getByTestId('background-status').textContent).toBe('1:Platform Lead')
    // The bar tells it, so the rail's dot waits until the bar is hidden.
    expect(screen.queryByRole('img', { name: 'Working' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Context' }))
    expect(screen.getByRole('img', { name: 'Working' })).toBeTruthy()
  })

  it('releases destination readiness once per session, before paint', () => {
    const onContentReady = vi.fn()
    const props = {
      sessionId: 's1',
      isActive: true,
      onFocus: () => {},
      subscribe: () => () => {},
      onContentReady,
    }
    const { rerender } = render(<ChatPane {...props} />)

    // In the commit that paints the transcript, not a frame after it: what this
    // releases positions the scroller, and a frame later is a visible jump.
    expect(onContentReady).toHaveBeenCalledOnce()
    expect(onContentReady).toHaveBeenCalledWith('s1')

    liveSessionState = {
      ...liveSessionState,
      session: { ...liveSessionState.session, title: 'Metadata landed before paint' },
    }
    rerender(<ChatPane {...props} />)
    expect(onContentReady).toHaveBeenCalledOnce()
  })
})
