import "@/test/preload-menus"
import "@/test/preload-dialogs"
import { useReducer, useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

// A console's row in the Consoles sidebar opens its tab's menu: the same items as a right-click on its tab, from the
// same code, with Pin tab / Unpin tab only while the tab is open, never Close tab (a list row closes no tab), and
// Delete console of its own. Renaming from either shows on both.

const store = vi.hoisted(() => {
  let sessions: Record<string, unknown>[] = []
  const listeners = new Set<() => void>()
  return {
    get: () => sessions,
    set: (next: Record<string, unknown>[]) => { sessions = next; for (const listener of listeners) listener() },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    // The write the rename makes, patching the list as useUpdateSession does before the write lands.
    update: vi.fn(async ({ id, data }: { id: string; data: { title?: string } }) => {
      sessions = sessions.map((row) => (row.id === id ? { ...row, ...data } : row))
      for (const listener of listeners) listener()
    }),
  }
})

vi.mock('@/hooks/use-sessions', () => ({
  useRenamedTitles: () => ({}),
  useSessions: () => ({ data: useSyncExternalStore(store.subscribe, store.get), isLoading: false }),
  useSessionSearch: () => ({ data: undefined }),
  usePinnedSessions: () => ({ data: [] }),
  useUpdateSession: () => ({ mutateAsync: store.update }),
}))
vi.mock('@/hooks/use-pins', () => ({ usePins: () => ({ data: new Set<string>() }) }))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock('@/lib/api-terminals', () => ({
  terminalsApi: {
    listTerminalHosts: () => Promise.resolve({ enabled: true, hosts: [{ id: 'local', label: 'gateway-host', kind: 'local', detail: 'This gateway' }], problems: [] }),
    createTerminal: vi.fn(),
  },
}))
vi.mock('@/components/chat/file-view', () => ({ FileView: () => <div /> }))
vi.mock('@/routes/todos/task-page/task-page', () => ({ TaskView: () => <div /> }))

import { SessionOpenContext } from '@/components/chat/file-open-context'
import { LayoutTabActionsContext, usePaneTabsStrip } from '@/components/chat/pane-tabs-context'
import { PaneTabsProvider, useLayoutTabActionsOf } from '@/routes/chat/layout/pane-tabs-provider'
import { closeAllUnpinned, closeUserTab, pinTab, unpinTab } from '@/routes/chat/layout/pinned-tabs'
import { createSplitLayout, keepTab, openInFocusedGroup, placeTab, showTab, type SplitLayout } from '@/routes/chat/layout/split-layout'
import type { SplitLayoutControls } from '@/routes/chat/layout/use-split-working-set'
import { ConsolesSidebar } from '../consoles-sidebar'
import { resetConsoleLiveForTests } from '../console-live'

const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const terminal = (id: string, title: string, minutes: number) =>
  ({ id, title, source: 'terminal', engine: 'terminal', sourceRef: 'local', lastActivity: at(minutes), createdAt: at(minutes) })

/** The real layout ops on a layout held in a variable, re-rendered on change (as use-split-working-set holds it). */
function harness(start: SplitLayout) {
  let layout = start
  let rerender: () => void = () => undefined
  const set = (next: SplitLayout) => { layout = next; act(() => rerender()) }
  const controls = (): SplitLayoutControls => ({
    layout,
    resize: vi.fn(),
    equalize: vi.fn(),
    place: (groupId, id, index) => set(placeTab(layout, groupId, id, index)),
    close: (id) => set(closeUserTab(layout, id)),
    closeAll: () => set(closeAllUnpinned(layout)),
    keep: (id) => set(keepTab(layout, id)),
    pin: (id) => set(pinTab(layout, id)),
    unpin: (id) => set(unpinTab(layout, id)),
    duplicate: vi.fn(),
    show: (id) => set(showTab(layout, id)),
    focusPane: vi.fn(),
    snap: vi.fn(),
    closeOthers: vi.fn(),
    splitRight: vi.fn(),
  })
  return { controls, bind: (fn: () => void) => { rerender = fn }, get layout() { return layout } }
}

function Strip({ sessionId }: { sessionId: string }) {
  return <div data-testid="strip">{usePaneTabsStrip(sessionId)}</div>
}

/** The page's wiring: the layout's tab actions (with no close) for the sidebar beside the panes' own strip. */
function Page({ h, children }: { h: ReturnType<typeof harness>; children: ReactNode }) {
  const [, force] = useReducer((n: number) => n + 1, 0)
  h.bind(force)
  const split = h.controls()
  const actions = useLayoutTabActionsOf(split)
  return (
    <LayoutTabActionsContext.Provider value={actions}>
      <PaneTabsProvider split={split} onSelect={vi.fn()}>{children}</PaneTabsProvider>
    </LayoutTabActionsContext.Provider>
  )
}

/** A layout with the console `term-a` open beside the chat `chat-1`; `term-b` is listed but has no tab. */
function mount({ pinned = false, onDelete = undefined as ((sessionId: string) => void) | undefined } = {}) {
  let layout = openInFocusedGroup(createSplitLayout(['chat-1'], 'chat-1'), 'term-a')
  layout = keepTab(layout, 'term-a')
  if (pinned) layout = pinTab(layout, 'term-a')
  const h = harness(layout)
  const open = vi.fn()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <SessionOpenContext.Provider value={open}>
          <Page h={h}>
            <ConsolesSidebar onDelete={onDelete} />
            <Strip sessionId="chat-1" />
          </Page>
        </SessionOpenContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { h, open }
}

const row = async (id: string) => {
  await screen.findByRole('region', { name: 'gateway-host' })
  const found = document.querySelector<HTMLElement>(`[data-console-row="${id}"]`)
  if (!found) throw new Error(`no row for ${id}`)
  return found
}
/** A tab of the panes' strip, by its tab id. */
function tab(id: string): HTMLElement {
  const found = screen.getByTestId('strip').querySelector<HTMLElement>(`[role="tab"][data-pane-tab-id="${id}"]`)
  if (!found) throw new Error(`no tab for ${id}`)
  return found
}
const menuItems = async () => (await screen.findAllByRole('menuitem')).map((item) => item.textContent)
const closeMenu = async () => {
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
}

beforeEach(() => {
  store.set([
    { id: 'chat-1', title: 'A chat', source: 'web', employee: 'op', lastActivity: at(1) },
    terminal('term-a', 'deploy watch', 2),
    terminal('term-b', 'build logs', 5),
  ])
  store.update.mockClear()
  resetConsoleLiveForTests()
})

afterEach(() => vi.useRealTimers())

describe('a console row\'s menu in the Consoles sidebar', () => {
  it('offers on a right-click the items its open tab offers, in the same order, but Close tab', async () => {
    mount()
    fireEvent.contextMenu(tab('term-a'), { clientX: 10, clientY: 10 })
    const fromTab = await menuItems()
    await closeMenu()

    fireEvent.contextMenu(await row('term-a'), { clientX: 10, clientY: 10 })

    expect(fromTab).toEqual(['Rename', 'Pin tab', 'Close tab'])
    expect(await menuItems()).toEqual(['Rename', 'Pin tab'])
    expect(screen.getByRole('menu', { name: 'Tab menu' })).toBeTruthy()
  })

  it('pins and unpins the console\'s tab, which the strip shows', async () => {
    const { h } = mount()
    fireEvent.contextMenu(await row('term-a'), { clientX: 10, clientY: 10 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pin tab' }))
    expect(h.layout.pinned).toContain('term-a')
    await waitFor(() => expect(tab('term-a').closest('[data-pane-tab-cell]')?.hasAttribute('data-pinned')).toBe(true))

    // A pinned tab cannot be closed: its menu, from the row as from the tab, offers Unpin tab and no Close tab.
    fireEvent.contextMenu(await row('term-a'), { clientX: 10, clientY: 10 })
    expect(await menuItems()).toEqual(['Rename', 'Unpin tab'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin tab' }))
    expect(h.layout.pinned ?? []).not.toContain('term-a')
  })

  it('offers only Rename for a console with no tab open: pinning acts on a tab', async () => {
    mount()
    fireEvent.contextMenu(await row('term-b'), { clientX: 10, clientY: 10 })
    expect(await menuItems()).toEqual(['Rename'])
  })

  it.each([['Shift+F10', '{Shift>}{F10}{/Shift}'], ['the Menu key', '{ContextMenu}']])('opens from %s on the focused row', async (_name, keys) => {
    mount()
    ;(await row('term-a')).focus()
    await userEvent.keyboard(keys)
    expect(await menuItems()).toEqual(['Rename', 'Pin tab'])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Rename' })))
  })

  it('opens on a touch held for 700 ms, as the phone opens it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mount()
    const target = await row('term-b')
    fireEvent.pointerDown(target, { pointerType: 'touch', clientX: 30, clientY: 30 })
    await act(async () => { await vi.advanceTimersByTimeAsync(800) })
    expect(await menuItems()).toEqual(['Rename'])
  })
})

describe('renaming a console from its row', () => {
  it.each([['with its tab open', 'term-a', 'deploy watch'], ['with no tab open', 'term-b', 'build logs']])('edits in place and saves to the session, %s', async (_name, id, title) => {
    mount()
    fireEvent.contextMenu(await row(id), { clientX: 10, clientY: 10 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))

    const input = await screen.findByLabelText('Rename console') as HTMLInputElement
    expect(input.value).toBe(title)
    await waitFor(() => expect(document.activeElement).toBe(input))
    fireEvent.change(input, { target: { value: '  nightly export  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(store.update).toHaveBeenCalledExactlyOnceWith({ id, data: { title: 'nightly export' } })
    expect((await row(id)).textContent).toContain('nightly export')
    // Ended from the keyboard, focus is back on the row.
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector(`[data-console-row="${id}"]`)))
  })

  it('shows a rename from the row on the console\'s tab at once', async () => {
    mount()
    fireEvent.contextMenu(await row('term-a'), { clientX: 10, clientY: 10 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    const input = await screen.findByLabelText('Rename console')
    fireEvent.change(input, { target: { value: 'tail -f' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(tab('term-a').textContent).toContain('tail -f'))
  })

  it('shows a rename from the tab on the console\'s row at once', async () => {
    mount()
    fireEvent.contextMenu(tab('term-a'), { clientX: 10, clientY: 10 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    const input = await screen.findByLabelText('Rename tab')
    fireEvent.change(input, { target: { value: 'tail -f' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(store.update).toHaveBeenCalledExactlyOnceWith({ id: 'term-a', data: { title: 'tail -f' } })
    await waitFor(async () => expect((await row('term-a')).textContent).toContain('tail -f'))
  })

  it('starts on F2, as on the tab, and Escape leaves the title as it was', async () => {
    mount()
    const target = await row('term-b')
    target.focus()
    fireEvent.keyDown(target, { key: 'F2' })
    const input = await screen.findByLabelText('Rename console')
    fireEvent.change(input, { target: { value: 'something else' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(store.update).not.toHaveBeenCalled()
    expect((await row('term-b')).textContent).toContain('build logs')
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-console-row="term-b"]')))
  })

  it('opens the console on a click, and not while it is being renamed', async () => {
    const { open } = mount()
    fireEvent.click(await row('term-b'))
    expect(open).toHaveBeenCalledExactlyOnceWith('term-b')
    open.mockClear()
    ;(await row('term-b')).focus()
    fireEvent.keyDown(await row('term-b'), { key: 'F2' })
    fireEvent.click(await screen.findByLabelText('Rename console'))
    expect(open).not.toHaveBeenCalled()
  })
})

describe('deleting a console from its row', () => {
  it('offers Delete console last, with its tab open or not, and deletes once it is confirmed', async () => {
    const onDelete = vi.fn()
    mount({ onDelete })
    fireEvent.contextMenu(await row('term-a'), { clientX: 10, clientY: 10 })
    expect(await menuItems()).toEqual(['Rename', 'Pin tab', 'Delete console'])
    await closeMenu()
    fireEvent.contextMenu(await row('term-b'), { clientX: 10, clientY: 10 })
    expect(await menuItems()).toEqual(['Rename', 'Delete console'])

    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete console' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete "build logs"?' })
    expect(onDelete).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Delete' })))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

    // It says the session is a console: the page's fallback cannot tell from a row it may never have loaded.
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('term-b', { console: true })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('deletes nothing when the confirmation is cancelled', async () => {
    const onDelete = vi.fn()
    mount({ onDelete })
    fireEvent.contextMenu(await row('term-a'), { clientX: 10, clientY: 10 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete console' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete "deploy watch"?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(onDelete).not.toHaveBeenCalled()
  })

  it('offers no Delete console where the page gives it no delete', async () => {
    mount()
    fireEvent.contextMenu(await row('term-b'), { clientX: 10, clientY: 10 })
    expect(await menuItems()).toEqual(['Rename'])
  })
})
