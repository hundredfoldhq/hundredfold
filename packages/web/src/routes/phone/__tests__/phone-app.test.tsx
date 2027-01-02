import '@/test/preload-menus'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getReadSessions } from '@/components/chat/chat-sidebar-prefs'
import { AskHost } from '@/components/ask-host'
import { WorkspaceShell } from '@/components/shell/workspace-shell'
import { phoneIntentLoader } from '@/lib/phone-intent-loader'
import { EMPTY_WORKSPACE_STORAGE_KEY } from '@/routes/chat/layout/empty-workspace'
import { createSplitLayout } from '@/routes/chat/layout/split-layout'
import { persistSplitLayout, SPLIT_LAYOUT_STORAGE_KEY } from '@/routes/chat/layout/split-layout-storage'
import { TAB_UNREAD_STORAGE_KEY } from '@/routes/chat/layout/tab-unread'
import PhoneApp from '../phone-app'

const gateway = vi.hoisted(() => ({ listeners: new Set<(frame: { event: string; payload: unknown }) => void>() }))
const apiMocks = vi.hoisted(() => {
  const ids = ['a', 'b']
  return {
    getSession: vi.fn(async (id: string) => ({ id, title: `Title ${id}`, status: 'idle', engine: 'claude', messages: [{ id: `${id}-m1`, role: 'assistant', content: `transcript-${id}`, timestamp: 1 }] })),
    getSessionMessages: vi.fn(async () => ({ messages: [], hasOlder: false })),
    getSessions: vi.fn(async () => ({ sessions: ids.map((id) => ({ id, title: `Title ${id}`, status: 'idle' })), counts: {}, perGroup: {} })),
    getPins: vi.fn(async () => ({ pins: [] })),
    getPinnedSessions: vi.fn(async () => []),
    getOrg: vi.fn(async () => ({ employees: [] })),
    getEngines: vi.fn(async () => ({ engines: { claude: { name: 'claude', available: true, defaultModel: 'opus', models: [], supportsPty: true } } })),
    getFeatures: vi.fn(async () => ({ notesEnabled: true })),
    getSkills: vi.fn(async () => []),
    getSessionQueue: vi.fn(async () => []),
    getSessionWaits: vi.fn(async (id: string) => ({ sessionId: id, generatedAt: new Date().toISOString(), items: [] })),
    createSession: vi.fn(async () => ({ id: 'e' })),
    sendMessage: vi.fn(async () => ({})),
    deleteSession: vi.fn(async () => ({})),
  }
})

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: apiMocks }
})
vi.mock('@/hooks/use-gateway', () => ({
  useGateway: () => ({
    events: [], connected: true, connectionSeq: 0, skillsVersion: 0,
    subscribe: (listener: (frame: { event: string; payload: unknown }) => void) => {
      gateway.listeners.add(listener)
      return () => gateway.listeners.delete(listener)
    },
  }),
}))
// The shell reduced to the app's keyboard dispatcher, as the page suites reduce it.
vi.mock('@/components/page-layout', async () => {
  const { SearchOverlayProvider } = await import('@/components/search-overlay-context')
  const { CommandDispatcher } = await import('@/components/command-dispatcher')
  return {
    PageLayout: ({ children }: { children: React.ReactNode }) => (
      <SearchOverlayProvider><CommandDispatcher />{children}</SearchOverlayProvider>
    ),
  }
})
vi.mock('@/components/chat/chat-sidebar', () => ({
  ChatSidebar: ({ onSelect, onNewChat }: { onSelect: (id: string) => void; onNewChat: () => void }) => (
    <div data-testid="chat-list">
      <button type="button" onClick={onNewChat}>Start empty chat</button>
      {['a', 'b'].map((id) => <button key={id} type="button" data-testid={`row-${id}`} onClick={() => onSelect(id)} />)}
    </div>
  ),
}))
// Every document but the Notes page, which is drawn as it is, is reduced to what kind it is.
vi.mock('@/components/chat/doc-view', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/chat/doc-view')>()
  const { DocView } = actual
  return { ...actual, DocView: (props: Parameters<typeof DocView>[0]) => ('tabId' in props.doc && props.doc.tabId === 'app:notes' ? <DocView {...props} /> : <div data-testid="doc">{props.doc.kind}</div>) }
})
vi.mock('@/routes/notes/use-notes', () => {
  const note = { path: 'plan.md', folder: null, title: 'Plan', body: '', updatedAt: '2027-01-01T00:00:00Z' }
  return {
    useNotes: () => ({ data: { notes: [note], folders: [] }, isPending: false, isError: false }),
    useNote: (path: string | null) => ({ data: path ? { note } : undefined, isPending: false, isError: false }),
    useCreateNote: () => ({ mutateAsync: vi.fn(), error: null }),
  }
})
vi.mock('@/routes/notes/note-editor', () => ({ NoteEditor: () => <div data-testid="note-editor" /> }))

let router: ReturnType<typeof createBrowserRouter>
let client: QueryClient

function draw() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  router = createBrowserRouter([{ path: '*', element: <><WorkspaceShell workspace={<div data-testid="desktop" />} phone={<PhoneApp />} /><AskHost /></> }])
  return render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
}

/** A new load at `path`, as a tab that has been nowhere before. */
function open(path: string) {
  window.history.replaceState(null, '', path)
  return draw()
}

const width = (value: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value })
const layers = () => [...document.querySelectorAll<HTMLElement>('[data-screen]')]
const views = () => layers().map((layer) => layer.dataset.screen)
const top = () => layers().find((layer) => !layer.hasAttribute('inert'))!
const idx = () => (window.history.state as { idx: number }).idx
const onTop = (view: string) => waitFor(() => expect(top()?.dataset.screen).toBe(view))
const settled = () => waitFor(() => expect(layers().every((layer) => !layer.style.transform)).toBe(true))
const go = (to: string | number, options?: object) => act(async () => { await router.navigate(to as string, options) })
const press = async (element: Element) => { await act(async () => { fireEvent.click(element) }) }
const backControl = () => within(top()).getByRole('button', { name: /^Back to / })

async function openChat(id: string) {
  await press(await screen.findByTestId(`row-${id}`))
  await onTop(id)
  await waitFor(() => expect(top().querySelector(`[data-chat-pane-session="${id}"]`)).not.toBeNull())
  await settled()
}

beforeEach(() => {
  width(390)
  // What a phone's window answers: narrow, and nothing else.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), media: query, addEventListener: () => {}, removeEventListener: () => {} }))
  window.sessionStorage.clear()
  localStorage.clear()
  gateway.listeners.clear()
})

afterEach(() => {
  cleanup()
  router.dispose()
  vi.unstubAllGlobals()
})

describe('the phone app', () => {
  it('draws the stack at phone width and the chat page at desktop width', async () => {
    width(1280)
    open('/')
    expect(await screen.findByTestId('desktop')).toBeTruthy()
    expect(layers()).toHaveLength(0)
    cleanup()
    width(390)
    open('/')
    await screen.findByTestId('chat-list')
    expect(screen.queryByTestId('desktop')).toBeNull()
    expect(views()).toEqual(['chats'])
  })

  it('pushes a chat over the list, which stays as it was, and goes back to it', async () => {
    open('/')
    const list = await screen.findByTestId('chat-list')
    await openChat('a')
    expect(screen.getByTestId('chat-list')).toBe(list)
    expect(within(top()).queryByRole('navigation', { name: 'Primary' })).toBeNull()
    expect(idx()).toBe(1)

    await press(backControl())
    await onTop('chats')
    await settled()
    expect(idx()).toBe(0)
    expect(screen.getByTestId('chat-list')).toBe(list)
    expect(views()).toEqual(['chats'])
  })

  it('wears the bottom bar on the bottom screen only, where a press swaps that screen with no history entry', async () => {
    open('/')
    await screen.findByTestId('chat-list')
    const bar = () => within(top()).getByRole('navigation', { name: 'Primary' })
    await press(within(bar()).getByRole('link', { name: 'Todos' }))
    await onTop('todos:')
    expect(views()).toEqual(['todos:'])
    expect(idx()).toBe(0)
    expect(within(top()).queryByRole('button', { name: /^Back to / })).toBeNull()

    await press(within(bar()).getByRole('link', { name: 'Chat' }))
    await onTop('chats')
    expect(views()).toEqual(['chats'])
    expect(idx()).toBe(0)
  })

  it('neither reads nor writes the tab layout', async () => {
    persistSplitLayout(localStorage, createSplitLayout(['a', 'b'], 'b'))
    localStorage.setItem('hundredfold-chat-tabs', JSON.stringify({ tabs: [{ kind: 'session', sessionId: 'b', label: 'b', status: 'idle', unread: false }], activeIndex: 0 }))
    localStorage.setItem(EMPTY_WORKSPACE_STORAGE_KEY, '1')
    localStorage.setItem(TAB_UNREAD_STORAGE_KEY, JSON.stringify({ b: 2 }))
    const keys = [SPLIT_LAYOUT_STORAGE_KEY, 'hundredfold-chat-tabs', EMPTY_WORKSPACE_STORAGE_KEY, TAB_UNREAD_STORAGE_KEY]
    const stored = () => keys.map((key) => localStorage.getItem(key))
    const before = stored()
    const reads = vi.spyOn(localStorage, 'getItem')
    const writes = vi.spyOn(localStorage, 'setItem')

    open('/')
    await openChat('a')
    await go('/todos/TSK-1')
    await onTop('todo:TSK-1')
    await go('/settings')
    await press(backControl())
    await onTop('todo:TSK-1')
    await go(-2)
    await onTop('chats')
    await openChat('b')

    const touched = [...reads.mock.calls, ...writes.mock.calls].map(([key]) => key).filter((key) => keys.includes(key))
    reads.mockRestore()
    writes.mockRestore()
    expect(touched).toEqual([])
    expect(stored()).toEqual(before)
  })

  it('marks nothing read and takes no focus for a covered chat', async () => {
    open('/')
    await openChat('a')
    await go('/?session=b')
    await onTop('b')
    await settled()
    cleanup()
    router.dispose()

    // A reload builds the covered chat again, under the one on top.
    localStorage.clear()
    draw()
    await onTop('b')
    await waitFor(() => expect(document.querySelector('[data-chat-pane-session="a"]')).not.toBeNull())
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect([...getReadSessions()]).toEqual(['b'])
    const covered = layers().find((layer) => layer.dataset.screen === 'a')!
    expect(covered.contains(document.activeElement)).toBe(false)
    expect(covered.querySelector('[data-chat-pane-active="true"]')).toBeNull()
  })

  it('keeps a new chat\'s composer through its first message, which becomes the chat on the same screen', async () => {
    open('/')
    await press(await screen.findByText('Start empty chat'))
    await onTop('new:n=0')
    await settled()
    const composer = await waitFor(() => top().querySelector<HTMLTextAreaElement>('[data-chat-textarea]')!)
    const layer = top()
    fireEvent.change(composer, { target: { value: 'first message' } })
    await act(async () => { fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' }) })
    await waitFor(() => expect(router.state.location.search).toBe('?session=e'))
    await onTop('e')
    expect(top()).toBe(layer)
    expect(top().querySelector('[data-chat-textarea]')).toBe(composer)
    expect(idx()).toBe(1)
  })

  it('goes back by itself from a chat deleted from its own menu', async () => {
    open('/')
    await openChat('a')
    fireEvent.pointerDown(within(top()).getByRole('button', { name: 'More options' }), { button: 0, ctrlKey: false })
    await press(await screen.findByRole('menuitem', { name: /Delete Session/ }))
    await press(await screen.findByRole('button', { name: 'Delete' }))
    await onTop('chats')
    await settled()
    expect(apiMocks.deleteSession).toHaveBeenCalledWith('a')
    expect(views()).toEqual(['chats'])
  })

  it('skips a covered chat the gateway reports deleted', async () => {
    open('/')
    await openChat('a')
    await go('/settings')
    await onTop('app:settings:/settings')
    await settled()
    await act(async () => { gateway.listeners.forEach((listener) => listener({ event: 'session:deleted', payload: { sessionId: 'a' } })) })
    await press(backControl())
    await onTop('chats')
    await settled()
    expect(idx()).toBe(0)
  })

  it('answers Android\'s Back with the stage', async () => {
    open('/')
    await openChat('a')
    let taken = false
    await act(async () => { taken = window.__HUNDREDFOLD_BACK__!.commit() })
    expect(taken).toBe(true)
    await onTop('chats')
    await settled()
    await act(async () => { taken = window.__HUNDREDFOLD_BACK__!.commit() })
    expect(taken).toBe(false)
  })
})

describe('Notes in the phone app', () => {
  const LAST = 'hundredfold:notes:last-location:v1'
  const remember = () => localStorage.setItem(LAST, '/notes/n/plan.md')

  it('stays on the folders at a cold start on /notes, whatever was open last', async () => {
    remember()
    open('/notes')
    await onTop('app:notes:/notes')
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(router.state.location.pathname).toBe('/notes')
  })

  it('shows the list under a note a link opened cold, and back stays on it', async () => {
    // The last note is the one linked, as it is after any visit to it.
    remember()
    open('/notes/n/plan.md')
    await screen.findByTestId('note-editor')
    await press(backControl())
    await waitFor(() => expect(router.state.location.pathname).toBe('/notes'))
    await settled()
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(router.state.location.pathname).toBe('/notes')
    expect(screen.queryByTestId('note-editor')).toBeNull()
  })
})

describe('a phone start', () => {
  const ask = (path: string) => phoneIntentLoader({ request: new Request(`http://app.test${path}`) })?.headers.get('location') ?? null

  it('sends a link that asks the chat page for a tab to the screen\'s own address', () => {
    expect(ask('/?open=todos')).toBe('/todos')
    expect(ask('/?open=calendar')).toBe('/calendar')
    expect(ask('/?open=todo-board:TSK-1')).toBe('/todos/TSK-1?view=board')
    expect(ask('/?open=nothing')).toBe('/')
    expect(ask('/?session=a')).toBeNull()
    width(1280)
    expect(ask('/?open=todos')).toBeNull()
  })

  it('has the screens it would have been reached through under a chat opened cold', async () => {
    open('/?session=a')
    await onTop('a')
    await waitFor(() => expect(idx()).toBe(1))
    expect(views()).toEqual(['chats', 'a'])
  })
})
