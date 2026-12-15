import "@/test/preload-menus"
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { emojiForName } from '@/lib/emoji-pool'
import type { Session } from '@/components/chat/session-signals'
import { PaneTabsContext, type PaneTabsBinding } from '@/components/chat/pane-tabs-context'
import { ChatPaneTitleBar, paneViewControls } from '../chat-pane-title-bar'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { inspectorQueryKey } from '@/components/chat/inspector/inspector-api'

// The child list needs a query client and the gateway; these tests are about the menu around it.
const childMenu = vi.hoisted(() => ({ item: null as unknown }))
vi.mock('@/components/chat/child-sessions-menu', () => ({ useChildSessionsMenu: () => ({ item: childMenu.item, dialog: null }) }))

describe('ChatPaneTitleBar', () => {
  it('shows no Todo number for a session linked to a Todo; the inspector owns it', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    client.setQueryData(inspectorQueryKey('a'), {
      sessionId: 'a', todos: { main: { id: 'OPS-1', title: 'Linked', status: 'executing' }, others: [] },
      engine: { engine: 'claude', model: null, effort: null, fallback: null, profile: null },
      attachments: [], skills: [], mcpServers: [], spendUsd: null, scheduledSends: null,
    })
    const { container } = render(
      <QueryClientProvider client={client}><MemoryRouter>
        <ChatPaneTitleBar active title="Chat" employee="op" session={{ id: 'a', status: 'idle' }} onClose={vi.fn()} />
      </MemoryRouter></QueryClientProvider>,
    )
    expect(screen.getByTestId('chat-pane-title-bar')).toBeTruthy()
    expect(container.querySelector('[data-session-todo-links]')).toBeNull()
    expect(screen.queryByText('OPS-1')).toBeNull()
  })

  it('renders pane identity with a quiet id and a stable trailing cluster', () => {
    render(
      <ChatPaneTitleBar
        active={false}
        title="#42 - Release planning"
        employee="platform-lead"
        session={{ id: 'a', status: 'idle' }}
        onClose={vi.fn()}
      />,
    )

    const bar = screen.getByTestId('chat-pane-title-bar')
    expect(bar.className).toContain('h-[34px]')
    expect(screen.getByText(emojiForName('platform-lead'))).toBeTruthy()
    expect(screen.getByText('#42').className).toContain('text-[var(--text-quaternary)]')
    expect(screen.getByText('Release planning').closest('[data-chat-pane-title]')?.className).toContain('text-[var(--text-tertiary)]')
    expect(screen.getByText('Release planning').closest('[title]')?.getAttribute('title')).toBe('#42 - Release planning')
    expect(screen.getByTestId('chat-pane-title-actions').className).not.toContain('w-[52px]')
  })

  it('cross-fades only selection ink', () => {
    const session = { id: 'a', status: 'running' }
    const { rerender } = render(
      <ChatPaneTitleBar active={false} title="Focus work" employee="operator" session={session} onClose={vi.fn()} />,
    )

    const bar = screen.getByTestId('chat-pane-title-bar')
    const emoji = screen.getByText(emojiForName('operator'))
    const title = document.querySelector<HTMLElement>('[data-chat-pane-title]')!
    // The band comes from the shared pane-bar rule, focused or not: the bar never turns transparent.
    expect(bar.hasAttribute('data-pane-bar')).toBe(true)
    expect(bar.className).not.toContain('bg-transparent')
    expect(title.className).toContain('text-[var(--text-tertiary)]')
    expect(emoji.className).toContain('opacity-50')
    expect(bar.className).not.toContain('transform')
    expect([bar, emoji, title].map((node) => node.className).join(' ')).not.toMatch(/accent|border|ring|backdrop|blur|translate|scale|transform|veil|gutter/)

    rerender(<ChatPaneTitleBar active title="Focus work" employee="operator" session={session} onClose={vi.fn()} />)
    expect(bar.hasAttribute('data-pane-bar')).toBe(true)
    expect(bar.className).not.toContain('bg-transparent')
    expect(title.className).toContain('text-[var(--text-primary)]')
    expect(title.className).toContain('font-[var(--weight-medium)]')
    expect(emoji.className).toContain('opacity-100')
  })

  it.each([
    ['running', { id: 'a', status: 'running' }],
    ['background', { id: 'b', status: 'idle', backgroundActivity: { activeStreams: 1, lastActivityAt: new Date().toISOString() } }],
    ['stalled', { id: 'c', status: 'running', turnProgress: { lastProgressAt: Date.now() - 60_000, awaitingSubmit: false } }],
  ] as const)('draws no status dot or pulse for a %s pane', (_name, session) => {
    const { container } = render(<ChatPaneTitleBar active={false} title="Status pane" employee="operator" session={session} onClose={vi.fn()} />)

    expect(screen.queryByTestId('chat-pane-status-dot')).toBeNull()
    expect(container.querySelector('.animate-sidebar-pulse')).toBeNull()
  })

  it('draws no status dot and omits the actions cluster when there is no menu or close to show', () => {
    render(<ChatPaneTitleBar active={false} title="New chat" employee="operator" session={{ id: 'new', status: 'running' }} />)

    expect(screen.queryByTestId('chat-pane-status-dot')).toBeNull()
    expect(screen.queryByTestId('chat-pane-title-actions')).toBeNull()
  })

  it('offers no header close button or status dot when the pane has a tab strip, and keeps the menu', () => {
    const onClose = vi.fn()
    const actions = { pinnedIds: new Set<string>(), rename: vi.fn(), togglePin: vi.fn(), duplicate: vi.fn(), archive: vi.fn(), stop: vi.fn(), copyId: vi.fn(), delete: vi.fn() }
    const binding: PaneTabsBinding = {
      renderStrip: () => <span data-testid="pane-tab-strip-stub" />,
      hasStrips: true,
      keep: () => {},
      shownDoc: () => null,
    }
    render(
      <PaneTabsContext.Provider value={binding}>
        <ChatPaneTitleBar active title="Tabbed chat" employee="operator" session={{ id: 'a', status: 'running' }} sessionActions={actions} onClose={onClose} />
      </PaneTabsContext.Provider>,
    )

    expect(screen.getByTestId('pane-tab-strip-stub')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Actions for Tabbed chat' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Close Tabbed chat' })).toBeNull()
    expect(screen.queryByTestId('chat-pane-status-dot')).toBeNull()
    expect(screen.getByTestId('chat-pane-title-actions').className).not.toContain('w-[52px]')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('reveals a tabless pane\'s close control without bubbling pane focus', () => {
    const onClose = vi.fn()
    const onPaneClick = vi.fn()
    render(
      <div onClick={onPaneClick}>
        <ChatPaneTitleBar
          active={false}
          title="Release planning"
          employee="platform-lead"
          session={{ id: 'a', status: 'idle' }}
          onClose={onClose}
        />
      </div>,
    )

    const close = screen.getByRole('button', { name: 'Close Release planning' })
    expect(screen.getByTestId('chat-pane-title-actions').className).not.toContain('w-[52px]')
    expect(close.className).toContain('group-hover/chat-pane:opacity-100')
    expect(close.className).toContain('focus-visible:opacity-100')
    expect(close.className).toContain('group-focus-within/title-actions:opacity-100')
    fireEvent.click(close)
    expect(onClose).toHaveBeenCalledOnce()
    expect(onPaneClick).not.toHaveBeenCalled()
  })

  it('leads with only its own truncated drill-in back control', () => {
    const onBack = vi.fn()
    const onPaneClick = vi.fn()
    render(
      <div onClick={onPaneClick}>
        <ChatPaneTitleBar
          active
          title="Child thread"
          employee="platform-lead"
          session={{ id: 'child', status: 'idle' }}
          backTo={{ label: 'A parent title long enough to truncate', onClick: onBack }}
          onClose={vi.fn()}
        />
      </div>,
    )

    const back = screen.getByRole('button', { name: 'Back to A parent title long enough to truncate' })
    const label = screen.getByText('A parent title long enough to truncate')
    const emoji = screen.getByText(emojiForName('platform-lead'))
    expect(label.className).toContain('max-w-[90px]')
    expect(label.className).toContain('truncate')
    expect(back.compareDocumentPosition(emoji) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(back)
    expect(onBack).toHaveBeenCalledOnce()
    expect(onPaneClick).not.toHaveBeenCalled()
  })

  it.each([[false], [true]])("lists the child-sessions entry in the pane menu only when it has children (%s)", async (hasChildren) => {
    childMenu.item = hasChildren ? <DropdownMenuItem>Child sessions…</DropdownMenuItem> : null
    const actions = { pinnedIds: new Set<string>(), rename: vi.fn(), togglePin: vi.fn(), duplicate: vi.fn(), archive: vi.fn(), stop: vi.fn(), copyId: vi.fn(), delete: vi.fn() }
    render(<ChatPaneTitleBar active title="Parent" employee="platform-lead" session={{ id: 'pane-p', status: 'idle' }} sessionActions={actions} onClose={vi.fn()} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Parent' }), { button: 0, ctrlKey: false })
    await screen.findByRole('menuitem', { name: 'Rename' })
    expect(screen.queryByRole('menuitem', { name: 'Child sessions…' }) !== null).toBe(hasChildren)
    childMenu.item = null
  })

  it.each([
    ['a console', { id: 'pane-t', status: 'idle', engine: 'terminal', source: 'terminal' }, true],
    ['a chat', { id: 'pane-c', status: 'idle', engine: 'claude' }, false],
  ])('says whether the session it deletes is a console when it is %s', async (_kind, session, isConsole) => {
    const actions = { pinnedIds: new Set<string>(), rename: vi.fn(), togglePin: vi.fn(), duplicate: vi.fn(), archive: vi.fn(), stop: vi.fn(), copyId: vi.fn(), delete: vi.fn() }
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<ChatPaneTitleBar active title="Pane" employee="platform-lead" session={session as unknown as Session} sessionActions={actions} onClose={vi.fn()} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Pane' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete session' }))
    expect(actions.delete).toHaveBeenCalledWith(session.id, { console: isConsole })
  })

  it('renames the owning pane immediately through its dropdown', async () => {
    const actions = {
      pinnedIds: new Set<string>(),
      rename: vi.fn(),
      togglePin: vi.fn(),
      duplicate: vi.fn(),
      archive: vi.fn(),
      stop: vi.fn(),
      copyId: vi.fn(),
      delete: vi.fn(),
    }
    vi.spyOn(window, 'prompt').mockReturnValue('New pane title')
    render(
      <ChatPaneTitleBar
        active
        title="Old pane title"
        employee="platform-lead"
        session={{ id: 'pane-c', status: 'idle' }}
        sessionActions={actions}
        onClose={vi.fn()}
      />,
    )

    const trigger = screen.getByRole('button', { name: 'Actions for Old pane title' })
    expect(trigger.className).toContain('group-focus-within/title-actions:opacity-100')
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))

    expect(actions.rename).toHaveBeenCalledWith('pane-c', 'New pane title')
    expect(document.querySelector('[data-chat-pane-title]')?.getAttribute('title')).toBe('New pane title')
  })

  it('rolls an optimistic pane rename back when persistence fails', async () => {
    const actions = {
      pinnedIds: new Set<string>(),
      rename: vi.fn().mockRejectedValue(new Error('offline')),
      togglePin: vi.fn(),
      duplicate: vi.fn(),
      archive: vi.fn(),
      stop: vi.fn(),
      copyId: vi.fn(),
      delete: vi.fn(),
    }
    vi.spyOn(window, 'prompt').mockReturnValue('Temporary title')
    render(<ChatPaneTitleBar active title="Durable title" employee="operator" session={{ id: 'pane-c' }} sessionActions={actions} onClose={vi.fn()} />)

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Durable title' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))

    await waitFor(() => expect(document.querySelector('[data-chat-pane-title]')?.getAttribute('title')).toBe('Durable title'))
  })
})

describe('paneViewControls', () => {
  const registry = {
    engines: {
      codex: { supportsPty: true, ptyLockedDuringTurn: true },
      musecode: { supportsPty: true, ptyLockedDuringTurn: true },
      grok: { supportsPty: true, ptyLockedDuringTurn: true },
      claude: { supportsPty: true },
    },
  } as never
  const session = (engine: string, status: string) => ({ id: 's1', engine, status }) as unknown as Session

  it.each([['codex', 'Codex'], ['musecode', 'Muse Code'], ['grok', 'Grok']])('locks the %s view switch while a turn is running', (engine, name) => {
    const controls = paneViewControls(session(engine, 'running'), registry)
    expect(controls.viewSwitchLocked).toBe(true)
    expect(controls.cliTitle).toBe(`${name} view switching is locked while a turn is running`)
  })

  it('lets the view switch once the turn is over, and never locks an engine whose terminal and turns coexist', () => {
    expect(paneViewControls(session('musecode', 'idle'), registry).viewSwitchLocked).toBe(false)
    expect(paneViewControls(session('claude', 'running'), registry).viewSwitchLocked).toBe(false)
  })

  it('takes the live-turn signal from the caller over the session status', () => {
    expect(paneViewControls(session('musecode', 'running'), registry, false).viewSwitchLocked).toBe(false)
    expect(paneViewControls(session('musecode', 'idle'), registry, true).viewSwitchLocked).toBe(true)
  })

  it('says the registry is still loading, not that the engine has no CLI view, until it has', () => {
    expect(paneViewControls(session('musecode', 'idle')).cliModeAvailable).toBe(false)
    expect(paneViewControls(session('musecode', 'idle')).cliTitle).toBe('Checking which engines offer a CLI view…')
    expect(paneViewControls(session('musecode', 'idle'), { engines: { musecode: { supportsPty: false } } } as never).cliTitle).toBe('CLI view is not available for this engine')
  })

  it('does not lock while the registry has not loaded', () => {
    expect(paneViewControls(session('codex', 'running')).viewSwitchLocked).toBe(false)
  })
})

describe('the bar with and without a strip', () => {
  /** The binding the layout gives a pane's bar; `strip` draws a tab strip for the pane. */
  function binding(strip: ReactNode | null): PaneTabsBinding {
    return { renderStrip: () => strip, hasStrips: strip !== null, keep: () => {}, shownDoc: () => null }
  }
  const bar = () => (
    <ChatPaneTitleBar active title="Chat" employee="op" session={{ id: 'a', status: 'idle' }} onClose={vi.fn()} />
  )

  it('lets the strip run to the bar\'s left edge, where a lone tab keeps its inset', () => {
    const { unmount } = render(
      <PaneTabsContext.Provider value={binding(<span data-testid="strip" />)}>{bar()}</PaneTabsContext.Provider>,
    )
    expect(screen.getByTestId('strip')).toBeTruthy()
    expect(screen.getByTestId('chat-pane-title-bar').className).toContain('pl-0')
    unmount()
    render(<PaneTabsContext.Provider value={binding(null)}>{bar()}</PaneTabsContext.Provider>)
    expect(screen.getByTestId('chat-pane-title-bar').className).toContain('pl-[12px]')
  })
})
