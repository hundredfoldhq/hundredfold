import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, RouterProvider, Routes, createMemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom'
import { vi, type Mock } from 'vitest'
import type { OrgData } from '@/lib/api'
import type { SessionWaitsResponse } from '@/lib/session-waits'
import ChatPageWrapper from '../page'
import { CHAT_SESSION_DND_MIME } from '../chat-session-dnd'

const { sessionIds, chatTabsMock, listLoadGate, listReport, sidebarSwitcher } = vi.hoisted((): {
  sessionIds: string[]
  // The page's open-chats list. A suite that needs it empty, or needs to see the page clear it,
  // moves `tabs` or reads the spy; every other suite gets the four seeded chats, as before.
  chatTabsMock: { tabs: unknown[]; closeAllTabs: Mock }
  // Holds the list's report of its first load, so a suite can act before the page hears it: a loaded host
  // does that by chance. Open by default; `held` is what the page has not heard yet.
  listLoadGate: { hold: boolean; held: Array<() => void> }
  // Reports the loaded list again, as the real sidebar does whenever its sessions change.
  listReport: { current: (() => void) | null }
  // Mounts the real title launcher in the sidebar, as the desktop sidebar does; off by default.
  sidebarSwitcher: { on: boolean }
} => ({
  sessionIds: ['a', 'b', 'c', 'd'],
  chatTabsMock: { tabs: [], closeAllTabs: vi.fn() },
  listLoadGate: { hold: false, held: [] },
  listReport: { current: null },
  sidebarSwitcher: { on: false },
}))
const gateway = vi.hoisted(() => ({
  listeners: new Set<(frame: { event: string; payload: unknown }) => void>(),
}))
const apiMocks = vi.hoisted(() => ({
  getSession: vi.fn(async (id: string) => ({
    id,
    title: `Title ${id}`,
    status: 'idle',
    engine: 'claude',
    engineSessionId: `engine-${id}`,
    messages: [{ id: `${id}-m1`, role: 'assistant', content: `transcript-${id}`, timestamp: 1 }],
  })),
  getSessionMessages: vi.fn(async () => ({ messages: [], hasOlder: false })),
  getSessions: vi.fn(async () => ({
    sessions: sessionIds.map((id) => ({ id, title: `Title ${id}`, status: 'idle' })),
    counts: {},
    perGroup: {},
  })),
  getPins: vi.fn(async () => ({ pins: [] })),
  getPinnedSessions: vi.fn(async (): Promise<Record<string, unknown>[]> => []),
  searchSessions: vi.fn(async (query: string) => sessionIds
    .filter((id) => `Title ${id}`.toLowerCase().includes(query.toLowerCase()))
    .map((id) => ({ id, title: `Title ${id}`, status: 'idle' }))),
  // Only the employees are read from the org here, and suites that need real
  // ones override this — so the mock is typed to what it actually supplies.
  getOrg: vi.fn(async (): Promise<Pick<OrgData, 'employees'>> => ({ employees: [] })),
  getEngines: vi.fn(async () => ({
    engines: {
      claude: { name: 'claude', available: true, defaultModel: 'opus', models: [], supportsPty: true },
    },
  })),
  getFeatures: vi.fn(async (): Promise<{ notesEnabled: boolean; memoryEnabled?: boolean }> => ({ notesEnabled: false })),
  getSkills: vi.fn(async () => []),
  getSessionQueue: vi.fn(async () => []),
  getSessionWaits: vi.fn(async (id: string): Promise<SessionWaitsResponse> => ({ sessionId: id, generatedAt: new Date().toISOString(), items: [] })),
  createSession: vi.fn(async () => ({ id: 'e' })),
  sendMessage: vi.fn(async () => ({})),
  updateSession: vi.fn(async () => ({})),
  deleteSession: vi.fn(async () => ({})),
  duplicateSession: vi.fn(async (id: string) => ({ id: `${id}-copy`, title: `Copy of ${id}` })),
  archiveSession: vi.fn(async () => ({})),
  unarchiveSession: vi.fn(async () => ({})),
  stopSession: vi.fn(async () => ({})),
  pinChat: vi.fn(async () => ({})),
  unpinChat: vi.fn(async () => ({})),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: apiMocks }
})

vi.mock('@/hooks/use-gateway', () => ({
  useGateway: () => ({
    events: [],
    connected: true,
    connectionSeq: 0,
    skillsVersion: 0,
    subscribe: (listener: (frame: { event: string; payload: unknown }) => void) => {
      gateway.listeners.add(listener)
      return () => gateway.listeners.delete(listener)
    },
  }),
}))

// The shell reduced to what the page reacts to: the app's one keyboard dispatcher and the commands the shell owns,
// which is where the page's shortcuts are read now (components/page-layout.tsx mounts them in the real app).
vi.mock('@/components/page-layout', async () => {
  const { SearchOverlayProvider } = await import('@/components/search-overlay-context')
  const { CommandDispatcher } = await import('@/components/command-dispatcher')
  const { AppCommands } = await import('@/components/app-commands')
  return {
    PageLayout: ({ children }: { children: React.ReactNode }) => (
      <SearchOverlayProvider>
        <CommandDispatcher />
        <AppCommands />
        {children}
      </SearchOverlayProvider>
    ),
  }
})

/** The sidebar reduced to what the route reacts to: the loaded session list it
 *  primes the newest chat from, the computed order the pane suites navigate by,
 *  the rows the operator taps, and the two ways into the composer. Rows and the
 *  roster contact hang off the mobile instance only, so the desktop suites keep
 *  the surface they were written against. */
vi.mock('@/components/chat/chat-sidebar', async () => {
  const { startTransition, useEffect, useRef } = await import('react')
  const { WorkspaceLauncher } = await import('@/components/workspaces/workspace-menu')
  return {
    ChatSidebar: ({ variant, onNewChat, onSelect, onSessionsLoaded, onOrderComputed, onContactEmployee }: {
      variant?: string
      onNewChat: () => void
      onSelect: (id: string) => void
      onSessionsLoaded?: (sessions: { id: string }[]) => void
      onOrderComputed?: (order: unknown) => void
      onContactEmployee?: (name: string) => void
    }) => {
      const announced = useRef(false)
      // As the real sidebar does: the report goes to the latest handler, from a transition.
      const latest = useRef(onSessionsLoaded)
      useEffect(() => { latest.current = onSessionsLoaded })
      useEffect(() => { listReport.current = () => latest.current?.(sessionIds.map((id) => ({ id }))) })
      useEffect(() => {
        if (variant !== 'mobile' || announced.current) return
        announced.current = true
        const report = () => latest.current?.(sessionIds.map((id) => ({ id })))
        // A held report is delivered at the moment the suite chooses; otherwise it takes the transition.
        if (listLoadGate.hold) listLoadGate.held.push(report)
        else startTransition(report)
      })
      useEffect(() => {
        onOrderComputed?.({ sessionIds, employeeNames: [], employeeSessionMap: {} })
      }, [onOrderComputed])
      return (
        <div data-testid="chat-sidebar">
          {sidebarSwitcher.on && variant !== 'mobile' && (
            <WorkspaceLauncher
              trigger="title"
              workspaces={[
                { id: 'main', name: 'main', displayName: 'Main gateway', port: 45101, running: true, current: true, switchUrl: 'http://main.test/' },
                { id: 'team', name: 'team', displayName: 'Team gateway', port: 45102, running: true, current: false, switchUrl: 'http://team.test/' },
              ]}
              onAdd={() => {}}
              onStart={() => {}}
            />
          )}
          <button type="button" onClick={onNewChat}>Start empty chat</button>
          {variant === 'mobile' && sessionIds.map((id) => (
            <button key={id} type="button" data-testid={`list-row-${id}`} onClick={() => onSelect(id)} />
          ))}
          {variant === 'mobile' && (
            <button type="button" data-testid="contact-employee" onClick={() => onContactEmployee?.('alpha')} />
          )}
        </div>
      )
    },
    pickDeleteFallbackId: () => null,
  }
})

/** The list the harness starts every suite with: one tab per seeded chat. */
export function seededChatTabs() {
  return sessionIds.map((sessionId) => ({
    kind: 'session' as const,
    sessionId,
    label: sessionId,
    status: 'idle' as const,
    unread: false,
  }))
}
chatTabsMock.tabs = seededChatTabs()

vi.mock('@/hooks/use-chat-tabs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-chat-tabs')>()
  const noop = () => {}
  return {
    ...actual,
    useChatTabs: () => ({
      tabs: chatTabsMock.tabs,
      activeTab: chatTabsMock.tabs[0] ?? null,
      activeIndex: chatTabsMock.tabs.length ? 0 : -1,
      hydrated: true,
      openTab: noop,
      openFileTab: noop,
      closeTab: noop,
      switchTab: noop,
      nextTab: noop,
      prevTab: noop,
      pinTab: noop,
      moveTab: noop,
      clearActiveTab: noop,
      updateTabStatus: noop,
      closeTabBySessionId: noop,
      reconcileTabs: noop,
      closeAllTabs: chatTabsMock.closeAllTabs,
    }),
  }
})

export function pane(id: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`[data-chat-pane-session="${id}"]`)
  if (!node) throw new Error(`missing pane ${id}`)
  return node
}

export function emit(event: string, payload: unknown) {
  act(() => gateway.listeners.forEach((listener) => listener({ event, payload })))
}

/** The page's router, for a test that moves the address as a link anywhere in the app would. */
export const testNavigate: { current: NavigateFunction | null } = { current: null }

function BackProbe() {
  const navigate = useNavigate()
  testNavigate.current = navigate
  const location = useLocation()
  return <><output data-testid="route-location">{location.pathname}{location.search}</output><output data-testid="route-state">{JSON.stringify(location.state)}</output><button type="button" onClick={() => navigate(-1)}>Test browser back</button><button type="button" onClick={() => navigate(1)}>Test browser forward</button></>
}

type RouteEntry = string | { pathname: string; search?: string; state?: unknown }

export function renderRoute(initialEntry: RouteEntry | RouteEntry[] = '/?session=a'): { unmount: () => void } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const initialEntries = Array.isArray(initialEntry) ? initialEntry : [initialEntry]
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={initialEntries} initialIndex={initialEntries.length - 1}>
        <BackProbe />
        {/* Every address renders the page, as the workspace shell does in the app (components/shell/workspace-shell.tsx). */}
        <Routes><Route path="*" element={<ChatPageWrapper />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/**
 * `renderRoute` on the app's kind of router: a data router, where a navigation is asynchronous and a later one
 * interrupts the one still pending, which MemoryRouter's synchronous history hides.
 */
export function renderDataRoute(initialEntry: RouteEntry | RouteEntry[] = '/?session=a'): { unmount: () => void } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const initialEntries = Array.isArray(initialEntry) ? initialEntry : [initialEntry]
  const router = createMemoryRouter(
    [{ path: '*', loader: () => null, element: <><BackProbe /><ChatPageWrapper /></> }],
    { initialEntries, initialIndex: initialEntries.length - 1 },
  )
  return render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
}

export function sessionTransfer(sessionId: string): DataTransfer {
  return {
    types: [CHAT_SESSION_DND_MIME],
    files: [] as unknown as FileList,
    effectAllowed: 'copy',
    dropEffect: 'none',
    setData: vi.fn(),
    getData: (type: string) => type === CHAT_SESSION_DND_MIME ? sessionId : '',
  } as unknown as DataTransfer
}

/** The sidebar's "+ New", which a desktop always shows. */
export function pressNewChat() {
  fireEvent.click(screen.getByRole('button', { name: 'Start empty chat' }))
}

/** The chat's menu: the header's More where the page draws its header, else the focused pane's own. */
export async function openChatMenu() {
  // The composer takes focus a frame after a chat opens, which would close a menu opened before it: let it land first.
  await new Promise((resolve) => setTimeout(resolve, 60))
  const header = document.querySelector<HTMLElement>('[data-chat-desktop-actions]')
  const trigger = header
    ? within(header).getByRole('button', { name: 'More options' })
    : within(document.querySelector<HTMLElement>('[data-chat-pane-active="true"]')!).getAllByRole('button', { name: /^Actions for / })[0]!
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
  await screen.findByRole('menu')
}

/** Opens the picker beside the chat from its menu. */
export async function openChatBeside() {
  await openChatMenu()
  fireEvent.click((await screen.findAllByRole('menuitem', { name: 'Open beside' }))[0]!)
}

export { apiMocks, chatTabsMock, gateway, listLoadGate, listReport, sessionIds, sidebarSwitcher }
