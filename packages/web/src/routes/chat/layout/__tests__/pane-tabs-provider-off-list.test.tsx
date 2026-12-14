import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useUpdateSession } from '@/hooks/use-sessions'
import { usePaneTabsStrip } from '@/components/chat/pane-tabs-context'
import { PaneTabsProvider } from '../pane-tabs-provider'
import { createSplitLayout, keepTab, openInFocusedGroup } from '../split-layout'
import type { SplitLayoutControls } from '../use-split-working-set'

const getSession = vi.hoisted(() => vi.fn())
const updateSession = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, getSession, updateSession } }
})

vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [{ name: 'op', displayName: 'Operator' }] } }) }))

const state = vi.hoisted(() => ({ listed: [] as Array<Record<string, unknown>>, mobile: false }))
// The loaded sessions page is stubbed; renames go through the real useUpdateSession, as every rename in the app does.
vi.mock('@/hooks/use-sessions', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/hooks/use-sessions')>(),
  useSessions: () => ({ data: state.listed }),
}))
vi.mock('../../use-chat-viewport', () => ({ useChatViewport: () => ({ width: 1280, height: 800, mobile: state.mobile }) }))

const CONSOLE = '\u{1F5A5}️'

function Strip({ paneId }: { paneId: string }) {
  return <div>{usePaneTabsStrip(paneId)}</div>
}

/** A rename from outside the strip (a sidebar row, a pane's menu, the consoles list): the same mutation, another caller. */
function RenameElsewhere({ id, title }: { id: string; title: string }) {
  const { mutateAsync } = useUpdateSession()
  return <button type="button" onClick={() => { void mutateAsync({ id, data: { title } }).catch(() => {}) }}>rename elsewhere</button>
}

let queryClient: QueryClient

function Mount({ ids, elsewhere }: { ids: string[]; elsewhere?: { id: string; title: string } }) {
  const layout = ids.slice(1).reduce((current, id) => keepTab(openInFocusedGroup(current, id), id), createSplitLayout([ids[0]], ids[0]))
  return (
    <QueryClientProvider client={queryClient}>
      <PaneTabsProvider split={{ layout, pin: vi.fn(), unpin: vi.fn() } as unknown as SplitLayoutControls} onSelect={vi.fn()}>
        <Strip paneId={ids[0]} />
        {elsewhere && <RenameElsewhere {...elsewhere} />}
      </PaneTabsProvider>
    </QueryClientProvider>
  )
}

const tab = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)

describe('the desktop pane strip and sessions beyond the loaded sessions page', () => {
  beforeEach(() => {
    getSession.mockReset()
    updateSession.mockReset().mockResolvedValue({})
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
    state.mobile = false
    // The loaded sessions page carries `a` and a listed console only: the other tabs' sessions are past the newest 50 of their group.
    state.listed = [
      { id: 'a', title: 'Alpha', employee: 'op', status: 'idle' },
      { id: 'listed-console', title: '', employee: null, engine: 'terminal', source: 'terminal', status: 'idle' },
    ]
  })

  it('titles a chat tab from a lookup, not "Chat"', async () => {
    getSession.mockResolvedValue({ id: 'far-chat', title: 'Older chat', employee: 'op' })
    const { container } = render(<Mount ids={['a', 'far-chat']} />)

    await waitFor(() => expect(tab(container, 'far-chat')?.textContent).toContain('Older chat'))
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(getSession).toHaveBeenCalledWith('far-chat', { messages: false })
  })

  it('draws a console beyond the page with its title and the console glyph', async () => {
    getSession.mockResolvedValue({ id: 'far-console', title: 'Build host', employee: null, engine: 'terminal', source: 'terminal' })
    const { container } = render(<Mount ids={['a', 'far-console']} />)

    await waitFor(() => expect(tab(container, 'far-console')?.textContent).toContain('Build host'))
    expect(tab(container, 'far-console')?.textContent).toContain(CONSOLE)
    expect(tab(container, 'a')?.textContent).not.toContain(CONSOLE)
  })

  it('calls an untitled console a console, beyond the page and on it', async () => {
    getSession.mockResolvedValue({ id: 'far-console', title: '', employee: null, engine: 'terminal', source: 'terminal' })
    const { container } = render(<Mount ids={['a', 'far-console', 'listed-console']} />)

    await waitFor(() => expect(tab(container, 'far-console')?.textContent).toContain('Console'))
    expect(tab(container, 'listed-console')?.textContent).toContain('Console')
    expect(tab(container, 'listed-console')?.textContent).toContain(CONSOLE)
    expect(screen.queryByText('Chat')).toBeNull()
  })

  it('keeps the tab as "Chat" when the lookup fails', async () => {
    getSession.mockRejectedValue(new Error('offline'))
    const { container } = render(<Mount ids={['a', 'far-chat']} />)

    await waitFor(() => expect(getSession).toHaveBeenCalled())
    expect(tab(container, 'far-chat')?.textContent).toContain('Chat')
  })

  it('draws no running ring from a lookup: its status is a snapshot nothing refreshes', async () => {
    getSession.mockResolvedValue({ id: 'far-chat', title: 'Older chat', employee: 'op', status: 'running', queueDepth: 2 })
    const { container } = render(<Mount ids={['a', 'far-chat']} />)

    await waitFor(() => expect(tab(container, 'far-chat')?.textContent).toContain('Older chat'))
    expect(container.querySelector('[data-tab-run-ring]')).toBeNull()
    expect(container.querySelector('[data-tab-state="queued"]')).toBeNull()
  })

  it('shows a rename made from the tab of a session the list does not carry', async () => {
    getSession.mockResolvedValue({ id: 'far-chat', title: 'Older chat', employee: 'op' })
    const { container } = render(<Mount ids={['a', 'far-chat']} />)
    await waitFor(() => expect(tab(container, 'far-chat')?.textContent).toContain('Older chat'))

    fireEvent.keyDown(tab(container, 'far-chat')!, { key: 'F2' })
    const input = await screen.findByLabelText('Rename tab')
    fireEvent.change(input, { target: { value: 'Renamed chat' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })

    expect(updateSession).toHaveBeenCalledWith('far-chat', { title: 'Renamed chat' })
    await waitFor(() => expect(tab(container, 'far-chat')?.textContent).toContain('Renamed chat'))
  })

  it('shows a rename made outside the strip, for a session the list does not carry', async () => {
    getSession.mockResolvedValue({ id: 'far-console', title: 'Build host', employee: null, engine: 'terminal', source: 'terminal' })
    const { container } = render(<Mount ids={['a', 'far-console']} elsewhere={{ id: 'far-console', title: 'Deploy host' }} />)
    await waitFor(() => expect(tab(container, 'far-console')?.textContent).toContain('Build host'))

    await act(async () => { fireEvent.click(screen.getByText('rename elsewhere')) })

    expect(updateSession).toHaveBeenCalledWith('far-console', { title: 'Deploy host' })
    await waitFor(() => expect(tab(container, 'far-console')?.textContent).toContain('Deploy host'))
    expect(tab(container, 'far-console')?.textContent).toContain(CONSOLE)
  })

  it('goes back to the looked-up title when a rename does not save', async () => {
    getSession.mockResolvedValue({ id: 'far-chat', title: 'Older chat', employee: 'op' })
    updateSession.mockRejectedValue(new Error('offline'))
    const { container } = render(<Mount ids={['a', 'far-chat']} elsewhere={{ id: 'far-chat', title: 'Never saved' }} />)
    await waitFor(() => expect(tab(container, 'far-chat')?.textContent).toContain('Older chat'))

    await act(async () => { fireEvent.click(screen.getByText('rename elsewhere')) })

    await waitFor(() => expect(updateSession).toHaveBeenCalled())
    await waitFor(() => expect(tab(container, 'far-chat')?.textContent).toContain('Older chat'))
    expect(tab(container, 'far-chat')?.textContent).not.toContain('Never saved')
  })

  it('makes no lookup on a phone, whose own strip looks sessions up', async () => {
    state.mobile = true
    getSession.mockResolvedValue({ id: 'far-chat', title: 'Older chat', employee: 'op' })
    render(<Mount ids={['a', 'far-chat']} />)

    await act(async () => { await Promise.resolve() })
    expect(getSession).not.toHaveBeenCalled()
  })

  it('lets the list win once a looked-up session enters it', async () => {
    getSession.mockResolvedValue({ id: 'late', title: 'From the lookup', employee: 'op' })
    const { container, rerender } = render(<Mount ids={['a', 'late']} />)
    await waitFor(() => expect(tab(container, 'late')?.textContent).toContain('From the lookup'))

    state.listed = [...state.listed, { id: 'late', title: 'From the list', employee: 'op', status: 'idle' }]
    rerender(<Mount ids={['a', 'late']} />)

    await waitFor(() => expect(tab(container, 'late')?.textContent).toContain('From the list'))
    expect(tab(container, 'late')?.textContent).not.toContain('From the lookup')
  })
})
