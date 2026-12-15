import "@/test/preload-menus"
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TURN_STALL_VISIBLE_MS } from '@/components/chat/session-signals'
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
    expect(screen.getByTestId('chat-pane-title-actions').className).toContain('w-[52px]')
  })

  it('keeps the state dot on hover when there is no close button to give way to', () => {
    const session = { id: 'a', status: 'running' }
    const { rerender } = render(<ChatPaneTitleBar active title="Chat" employee="op" session={session} onClose={vi.fn()} />)
    const slot = () => screen.getByTestId('chat-pane-status-dot').parentElement!.className
    expect(slot()).toContain('group-hover/chat-pane:opacity-0')
    rerender(<ChatPaneTitleBar active title="Chat" employee="op" session={session} />)
    expect(screen.queryByRole('button', { name: 'Close Chat' })).toBeNull()
    expect(slot()).not.toContain('opacity-0')
  })

  it('cross-fades only selection ink and keeps the state dot fully legible', () => {
    const session = { id: 'a', status: 'running' }
    const { rerender } = render(
      <ChatPaneTitleBar active={false} title="Focus work" employee="operator" session={session} onClose={vi.fn()} />,
    )

    const bar = screen.getByTestId('chat-pane-title-bar')
    const emoji = screen.getByText(emojiForName('operator'))
    const title = document.querySelector<HTMLElement>('[data-chat-pane-title]')!
    const dotClass = screen.getByTestId('chat-pane-status-dot').className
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
    expect(screen.getByTestId('chat-pane-status-dot').className).toBe(dotClass)
  })

  it.each([
    ['running', { id: 'a', status: 'running' }, 'var(--system-blue)', true],
    ['background', { id: 'b', status: 'idle', backgroundActivity: { activeStreams: 1, lastActivityAt: new Date().toISOString() } }, 'var(--system-orange)', true],
  ] as const)('renders the %s state with the shared status dot', (_name, session, color, pulse) => {
    render(<ChatPaneTitleBar active={false} title="Status pane" employee="operator" session={session} onClose={vi.fn()} />)

    const dot = screen.getByTestId('chat-pane-status-dot')
    expect(dot.getAttribute('style')).toContain(`background: ${color}`)
    expect(dot.className.includes('animate-sidebar-pulse')).toBe(pulse)
  })

  it('turns a stalled pane amber without waiting for an unrelated render', () => {
    vi.useFakeTimers()
    try {
      const now = Date.now()
      render(
        <ChatPaneTitleBar
          active={false}
          title="Stalling pane"
          employee="operator"
          session={{ id: 'a', status: 'running', turnProgress: { lastProgressAt: now, awaitingSubmit: false } }}
          onClose={vi.fn()}
        />,
      )
      expect(screen.getByTestId('chat-pane-status-dot').getAttribute('style')).toContain('var(--system-blue)')

      act(() => { vi.advanceTimersByTime(TURN_STALL_VISIBLE_MS + 15_000) })

      expect(screen.getByTestId('chat-pane-status-dot').getAttribute('style')).toContain('var(--system-orange)')
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders no dot for a resting read pane', () => {
    render(<ChatPaneTitleBar active={false} title="Resting pane" employee="operator" session={{ id: 'a', status: 'idle' }} onClose={vi.fn()} />)

    expect(screen.queryByTestId('chat-pane-status-dot')).toBeNull()
  })

  it('offers no header close button when the pane has a tab strip, and keeps the dot and menu', () => {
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
    expect(screen.getByTestId('chat-pane-status-dot').parentElement!.className).not.toContain('group-hover/chat-pane:opacity-0')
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
    expect(screen.getByTestId('chat-pane-title-actions').firstElementChild?.className).toContain('group-focus-within/title-actions:opacity-0')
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

describe('the close-all a pane with no strip carries', () => {
  /** The binding the layout gives a pane's bar; `strip` draws a tab strip for the pane. */
  function binding({ closeAll, strip = null }: { closeAll?: () => void; strip?: ReactNode | null }): PaneTabsBinding {
    return { renderStrip: () => strip, hasStrips: strip !== null, keep: () => {}, shownDoc: () => null, closeAll }
  }
  const bar = (active: boolean) => (
    <ChatPaneTitleBar active={active} title="Chat" employee="op" session={{ id: 'a', status: 'idle' }} onClose={vi.fn()} />
  )

  it('sits in the focused bar when the pane shows no strip, and runs', () => {
    const closeAll = vi.fn()
    render(<PaneTabsContext.Provider value={binding({ closeAll })}>{bar(true)}</PaneTabsContext.Provider>)

    fireEvent.click(screen.getByRole('button', { name: 'Close all tabs' }))
    expect(closeAll).toHaveBeenCalledTimes(1)
  })

  it('is left to the strip when the pane has one, so one bar carries it', () => {
    render(
      <PaneTabsContext.Provider value={binding({ closeAll: vi.fn(), strip: <span data-testid="strip" /> })}>
        {bar(true)}
      </PaneTabsContext.Provider>,
    )

    expect(screen.getByTestId('strip')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Close all tabs' })).toBeNull()
  })

  it('lets the strip run to the bar\'s left edge, where a lone tab keeps its inset', () => {
    const { unmount } = render(
      <PaneTabsContext.Provider value={binding({ strip: <span data-testid="strip" /> })}>{bar(true)}</PaneTabsContext.Provider>,
    )
    expect(screen.getByTestId('chat-pane-title-bar').className).toContain('pl-0')
    unmount()
    render(<PaneTabsContext.Provider value={binding({})}>{bar(true)}</PaneTabsContext.Provider>)
    expect(screen.getByTestId('chat-pane-title-bar').className).toContain('pl-[12px]')
  })

  it('is offered by the focused pane only', () => {
    render(<PaneTabsContext.Provider value={binding({ closeAll: vi.fn() })}>{bar(false)}</PaneTabsContext.Provider>)
    expect(screen.queryByRole('button', { name: 'Close all tabs' })).toBeNull()
  })

  it('is absent when nothing is open to close', () => {
    render(<PaneTabsContext.Provider value={binding({})}>{bar(true)}</PaneTabsContext.Provider>)
    expect(screen.queryByRole('button', { name: 'Close all tabs' })).toBeNull()
  })
})
