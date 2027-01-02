/* A pushed screen has its back control from the first frame, whatever is still on its way: its chunk, its data, or
 * neither because the fetch failed. The documents are drawn for real here, so that their own states are what is seen. */
import '@/test/preload-menus'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceShell } from '@/components/shell/workspace-shell'
import PhoneApp from '../phone-app'

/** The Todo's chunk: asked for, and held until it is let go. */
const chunk = vi.hoisted(() => {
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  return { asked: 0, held, release: () => release() }
})
const apiMocks = vi.hoisted(() => ({
  getSession: vi.fn(async (id: string) => ({ id, title: `Title ${id}`, status: 'idle', engine: 'claude', messages: [] })),
  getSessions: vi.fn(async () => ({ sessions: [], counts: {}, perGroup: {} })),
  getOrg: vi.fn(async () => ({ employees: [] })),
  getFeatures: vi.fn(async () => ({ notesEnabled: true })),
  getWorkItem: vi.fn((): Promise<never> => new Promise(() => {})),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, ...apiMocks } }
})
vi.mock('@/hooks/use-gateway', () => ({
  useGateway: () => ({ events: [], connected: true, connectionSeq: 0, skillsVersion: 0, subscribe: () => () => {} }),
}))
vi.mock('@/components/page-layout', () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('@/components/chat/chat-sidebar', () => ({ ChatSidebar: () => <div data-testid="chat-list" /> }))
vi.mock('@/components/chat/chat-pane', () => ({
  ChatPane: ({ sessionId }: { sessionId: string }) => {
    if (sessionId === 'broken') throw new Error('Failed to fetch dynamically imported module')
    return <div data-testid="pane" />
  },
}))
vi.mock('@/routes/todos/task-page/task-page', async (importOriginal) => {
  chunk.asked += 1
  await chunk.held
  return importOriginal()
})
vi.mock('@/routes/calendar/calendar-view', () => { throw new Error('Failed to fetch dynamically imported module') })

let router: ReturnType<typeof createBrowserRouter>

function open(path: string) {
  window.history.replaceState(null, '', path)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  router = createBrowserRouter([{ path: '*', element: <WorkspaceShell workspace={<div />} phone={<PhoneApp />} /> }])
  return render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
}

const layers = () => [...document.querySelectorAll<HTMLElement>('[data-screen]')]
const top = () => layers().find((layer) => !layer.hasAttribute('inert'))!
const onTop = (view: string) => waitFor(() => expect(top()?.dataset.screen).toBe(view))
const push = (to: string) => act(async () => { await router.navigate(to) })
const backControl = () => top().querySelector<HTMLButtonElement>('[data-phone-back], [data-testid="task-crumb-back"]')
const loading = () => within(top()).queryByRole('status', { name: 'Loading' }) ?? within(top()).queryByTestId('task-page-skeleton')

/** Back, by the control the screen on top draws, lands on the list again. */
async function goesBack() {
  await act(async () => { fireEvent.click(backControl()!) })
  await onTop('chats')
}

async function start() {
  open('/')
  await screen.findByTestId('chat-list')
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), media: query, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  window.sessionStorage.clear()
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  router.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a pushed screen that is not here yet', () => {
  // First, while the chunk is still to come.
  it('has its back control and a loading state while its chunk is held back, which was asked for before the push', async () => {
    await start()
    await waitFor(() => expect(chunk.asked).toBe(1), { timeout: 4000 })
    await push('/todos/TSK-1')
    await onTop('todo:TSK-1')
    expect(backControl()).not.toBeNull()
    expect(loading()).not.toBeNull()
    await goesBack()

    await push('/todos/TSK-1')
    await act(async () => { chunk.release() })
    // The chunk lands, the data is still to come: the same back control, and the same loading state.
    await waitFor(() => expect(within(top()).getByTestId('task-page-scroll')).toBeTruthy())
    expect(backControl()).not.toBeNull()
    expect(loading()).not.toBeNull()
    await goesBack()
  }, 15_000)

  it('has its back control when the Todo cannot be read', async () => {
    apiMocks.getWorkItem.mockImplementationOnce(() => Promise.reject(new Error('unreachable')))
    await start()
    await push('/todos/TSK-2')
    await waitFor(() => expect(within(top()).getByTestId('task-load-error')).toBeTruthy(), { timeout: 4000 })
    expect(backControl()).not.toBeNull()
    await goesBack()
  })

  it('has its back control when its chunk fails to load', async () => {
    await start()
    await push('/calendar')
    await waitFor(() => expect(within(top()).getByRole('alert')).toBeTruthy())
    expect(backControl()).not.toBeNull()
    await goesBack()
  })

  it('keeps its header when the chat in it fails', async () => {
    await start()
    await push('/?session=broken')
    await waitFor(() => expect(within(top()).getByRole('alert')).toBeTruthy())
    expect(backControl()).not.toBeNull()
    await goesBack()
  })
})
