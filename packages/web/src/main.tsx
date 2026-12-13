import './lib/legacy-storage-entry'
import { Component, Suspense, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Navigate, Outlet, RouterProvider, createBrowserRouter, type RouteObject } from 'react-router-dom'
import { ClientProviders } from './routes/client-providers'
import { ContributedRoute, reservedSegments } from './routes/contributed-route'
import { registerHostNavigator } from './plugins/sdk/host-bridge'
import { lazyRoute } from './lib/lazy-route'
import { registerRoutePrefetch } from './lib/route-prefetch'
import { startKeyboardInset } from './platform'
import { RouteLoading } from './components/route-loading'
import { RouteFailure } from './components/route-failure'
import { PublicShell } from './routes/auth/public-shell'
import { AriaRouter } from './components/ui/aria-router'
import { TodosBoardRedirect, TodosIndexRedirect, todosBoardLoader, todosIndexLoader } from './routes/todos/board/todos-index-redirect'
import { LegacyChatRedirect } from './routes/chat/legacy-chat-redirect'
import { useFeatures } from './hooks/use-features'
import { APP_ROUTES, type AppRouteId } from './lib/app-routes'
import type { NativeGatewayProfiles, NativeGatewayProfilesSnapshot } from './lib/native-gateway-profiles'
import { nativeBridge } from './platform/native-bridge'
import './routes/app.css'
import './routes/glass-identity.css'

let profiles: NativeGatewayProfiles | undefined
let initialNativeOrigin: string | undefined
let PairingScreen: ComponentType<Record<string, never>> | undefined

const ChatPage = lazyRoute(() => import('./routes/chat/page'), 'chat')
const CronPage = lazyRoute(() => import('./routes/cron/page'), 'cron')
const CronDetailPage = lazyRoute(() => import('./routes/cron/detail'), 'cron-detail')
const TaskPage = lazyRoute(() => import('./routes/todos/task-page/task-page'), 'todo-task')
const NotesPage = lazyRoute(() => import('./routes/notes/page'), 'notes')
const LogsPage = lazyRoute(() => import('./routes/logs/page'), 'logs')
const LimitsPage = lazyRoute(() => import('./routes/limits/page'), 'limits')
const AutoDispatchPage = lazyRoute(() => import('./routes/auto-dispatch/page'), 'auto-dispatch')
const HooksPage = lazyRoute(() => import('./routes/hooks/page'), 'hooks')
const OrgPage = lazyRoute(() => import('./routes/org/page'), 'org')
const SettingsPage = lazyRoute(() => import('./routes/settings/page'), 'settings')
const PluginsSettingsPage = lazyRoute(() => import('./routes/settings/plugins/page'), 'settings-plugins')
const SkillsPage = lazyRoute(() => import('./routes/skills/page'), 'skills')
const SkillDetailPage = lazyRoute(() => import('./routes/skills/detail'), 'skill-detail')
const FilePage = lazyRoute(() => import('./routes/file/page'), 'file')
const ViewPage = lazyRoute(() => import('./routes/view/page'), 'view')
const MorePage = lazyRoute(() => import('./routes/more/page'), 'more')
const InvitePage = lazyRoute(() => import('./routes/auth/invite-page'), 'invite')
const ResetPage = lazyRoute(() => import('./routes/auth/reset-page'), 'reset')

registerRoutePrefetch('/', ChatPage.prefetch)
registerRoutePrefetch('/cron', CronPage.prefetch)
// The board is a tab of the chat route, which a link to it opens: the route's chunk and the tab's own.
registerRoutePrefetch('/todos', async () => {
  await Promise.all([ChatPage.prefetch(), import('./routes/todos/board/todos-tab-view')])
})
registerRoutePrefetch('/notes', NotesPage.prefetch)
registerRoutePrefetch('/logs', LogsPage.prefetch)
registerRoutePrefetch('/limits', LimitsPage.prefetch)
registerRoutePrefetch('/auto-dispatch', AutoDispatchPage.prefetch)
registerRoutePrefetch('/hooks', HooksPage.prefetch)
registerRoutePrefetch('/org', OrgPage.prefetch)
registerRoutePrefetch('/settings', SettingsPage.prefetch)
registerRoutePrefetch('/skills', SkillsPage.prefetch)
registerRoutePrefetch('/more', MorePage.prefetch)


function NotesFeatureRoute() {
  const { data: features, isPending } = useFeatures()
  if (isPending) return <RouteLoading />
  return features?.notesEnabled === true ? <NotesPage /> : <Navigate to="/" replace />
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  override componentDidCatch(error: Error) {
    console.error('[AppErrorBoundary]', error)
  }

  override render() {
    if (!this.state.error) return this.props.children
    return <RouteFailure />
  }
}

function AppShell() {
  const generation = useSyncExternalStore(
    profiles?.subscribe ?? (() => () => {}),
    () => profiles?.snapshot().generation ?? 0,
    () => 0,
  )
  return (
    <AriaRouter>
      <ClientProviders key={`gateway:${generation}`}>
        <Suspense fallback={<RouteLoading />}>
          <Outlet />
        </Suspense>
      </ClientProviders>
    </AriaRouter>
  )
}

const routeElements: Partial<Record<AppRouteId, ReactNode>> = {
  // Its own boundary, and the announcement is the chat's rather than the shell's:
  // the pane that replaces this fallback carries the same wait straight on, so
  // the reader sees one loading state instead of "loading page" and then, a beat
  // later, "loading chat".
  chat: <Suspense fallback={<RouteLoading label="Loading chat" />}><ChatPage /></Suspense>,
  "chat-redirect": <LegacyChatRedirect />,
  "cron-list": <CronPage />,
  "cron-detail": <CronDetailPage />,
  // Todos v2 slice 6 (stage-C cutover): the board is /todos and /todos/:todoId
  // is the full task page. The board is a tab of the chat route now: both
  // board addresses open it there (see their loaders).
  "todos-index": <TodosIndexRedirect />,
  "todo-board": <TodosBoardRedirect />,
  "todo-detail": <TaskPage />,
  "notes-list": <NotesFeatureRoute />,
  // Folder/note deep links: /notes/f/<folder>, /notes/n/<rel>, or both.
  notes: <NotesFeatureRoute />,
  // GRS-021d: Kanban became Todos. Old links redirect (loader-level, like
  // todos-index — straight to the board, no intermediate hop).
  "kanban-redirect": <Navigate to="/todos" replace />,
  logs: <LogsPage />,
  limits: <LimitsPage />,
  "auto-dispatch": <AutoDispatchPage />,
  hooks: <HooksPage />,
  org: <OrgPage />,
  settings: <SettingsPage />,
  "settings-plugins": <PluginsSettingsPage />,
  "skills-list": <SkillsPage />,
  "skill-detail": <SkillDetailPage />,
  file: <FilePage />,
  view: <ViewPage />,
  more: <MorePage />,
}

// Redirect routes resolve at the ROUTER level so they never commit an
// intermediate frame (see todosIndexLoader). An element-level <Navigate>
// renders null for a full commit — the mobile "tab bar flashes out on the way
// to Todos" bug.
const routeLoaders: Partial<Record<AppRouteId, RouteObject["loader"]>> = {
  "todos-index": todosIndexLoader,
  "todo-board": todosBoardLoader,
  "kanban-redirect": todosIndexLoader,
}

const appRoutes: RouteObject[] = APP_ROUTES.flatMap((route) => {
  if (route.id === "plugin-contributed") return []
  const element = routeElements[route.id]
  const loader = routeLoaders[route.id]
  return element ? [{ path: route.path, element, ...(loader ? { loader } : {}) }] : []
})

// Reserved for the app although they sit outside APP_ROUTES: a person arriving on one has no
// session, so they are not part of the authenticated surface that list describes.
const PUBLIC_PATHS = ['/invite', '/reset'] as const

const router = createBrowserRouter([
  { path: '/invite', element: <PublicShell><InvitePage /></PublicShell> },
  { path: '/reset', element: <PublicShell><ResetPage /></PublicShell> },
  {
    element: <AppShell />,
    // Outside AppShell, so it needs its own router provider for a link in it.
    errorElement: <AriaRouter><RouteFailure /></AriaRouter>,
    children: [
      ...appRoutes,
      // A plugin's page, last and on the splat so the app's own routes are
      // matched first — a contribution can never shadow one of them.
      {
        path: '*',
        element: <ContributedRoute reserved={reservedSegments([...APP_ROUTES.filter((route) => route.id !== "plugin-contributed").map((route) => route.path), ...PUBLIC_PATHS])} />,
      },
    ],
  },
])

// A plugin navigates from an event handler or a backend callback rather than
// from a render, so it reaches the router through a module-level handle. The
// promise is dropped rather than handed back: a plugin has no latency clock to
// time against the landing.
registerHostNavigator((path) => void router.navigate(path))

/**
 * Whether the native window has to show its own gateway surface instead of the
 * app. A remembered gateway that stopped answering counts: the app behind it can
 * only reach a dead origin, and the browser's pairing screen it would fall
 * through to belongs to a gateway that replied. A failed SWITCH does not count:
 * the working gateway stays active there and the switcher reports it in place.
 */
function nativeGatewayBlocked(snapshot: NativeGatewayProfilesSnapshot | undefined, origin: string | undefined): boolean {
  if (!origin) return true
  return snapshot ? !snapshot.activeReachable : false
}

function App() {
  const snapshot = useSyncExternalStore(
    profiles?.subscribe ?? (() => () => {}),
    () => profiles?.snapshot(),
    () => undefined,
  )
  const nativeOrigin = snapshot?.profiles.find((profile) => profile.id === snapshot.activeId)?.origin ?? initialNativeOrigin
  if (nativeBridge() && PairingScreen && nativeGatewayBlocked(snapshot, nativeOrigin)) return <PairingScreen />
  return (
    <AppErrorBoundary>
      <RouterProvider router={router} />
    </AppErrorBoundary>
  )
}

/**
 * The precached shell is what makes an installed Hundredfold open on its own paint
 * instead of on a network round trip. Production only: in `vite dev` a worker
 * would sit in front of the gateway proxy and serve yesterday's bundle.
 */
if (import.meta.env.PROD && !nativeBridge() && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
      console.error('[service-worker] registration failed', error)
    })
  })
}

// Runs for the life of the document, so the unsubscribe is deliberately dropped.
startKeyboardInset()

const rootEl = document.getElementById('root')
if (!rootEl) throw new Error('Root element #root not found')

async function mount(): Promise<void> {
  if (nativeBridge()) {
    const [bootstrap, pairing] = await Promise.all([
      import('./lib/native-gateway-bootstrap'),
      import('./components/auth/native-pairing-screen'),
    ])
    // Before the first read of the saved workspace, so the page opens on the shell's
    // record when the WebView lost the last selection.
    await bootstrap.restoreNativeGatewayState()
    initialNativeOrigin = bootstrap.installSavedNativeGateway()
    profiles = bootstrap.nativeGatewayProfiles()
    PairingScreen = pairing.NativePairingScreen
    // Synchronous up to its first await, so the first paint is already the
    // connecting state rather than a router mounted on an origin nobody proved.
    void profiles?.verifyActive()
  }
  createRoot(rootEl!).render(<App />)
}

void mount()
