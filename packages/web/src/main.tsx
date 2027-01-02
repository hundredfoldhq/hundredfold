import './lib/legacy-storage-entry'
import { Component, Suspense, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Outlet, RouterProvider, createBrowserRouter, redirect, Navigate, type RouteObject } from 'react-router-dom'
import { ClientProviders } from './routes/client-providers'
import { registerHostNavigator } from './apps/sdk/host-bridge'
import { lazyRoute } from './lib/lazy-route'
import { registerRoutePrefetch } from './lib/route-prefetch'
import { queryClient } from './lib/query-client'
import { restorePressAfterDrag, startKeyboardInset } from './platform'
import { RouteLoading } from './components/route-loading'
import { RouteFailure } from './components/route-failure'
import { PublicShell } from './routes/auth/public-shell'
import { AriaRouter } from './components/ui/aria-router'
import { OpenInAppBar } from './components/open-in-app-bar'
import { todosBoardLoader, todosIndexLoader } from './routes/todos/board/todos-index-redirect'
import { WorkspaceShell } from './components/shell/workspace-shell'
import { phoneStage } from './components/phone-stack/back-driver'
import { isTabLayoutWidth } from './lib/tab-layout-width'
import { intentAddress } from './lib/todos-tab-entry'
import { opensOnCalendar } from './components/shell/shell-section'
import { CronPage, LimitsPage, MemoryPage, StatisticsPage, LogsPage, AutoDispatchPage, HooksPage, WorkPage, MorePage, NotesPage, OrgPage, PAGE_ROUTE_ELEMENTS, SettingsPage, SkillsPage } from './components/shell/page-routes'
import { APP_ROUTES, type AppRouteId } from './lib/app-routes'
import type { NativeGatewayProfiles, NativeGatewayProfilesSnapshot } from './lib/native-gateway-profiles'
import { nativeBridge } from './platform/native-bridge'
import './routes/app.css'
import './components/shell/window-chrome/window-chrome.css'
import { startWindowChrome } from './components/shell/window-chrome/window-chrome-state'
import { MacosButtonsCutout, WindowControls, WindowDragStrip } from './components/shell/window-chrome/window-controls'
import { Notices } from './components/ui/notices'

let profiles: NativeGatewayProfiles | undefined
let initialNativeOrigin: string | undefined
let PairingScreen: ComponentType<Record<string, never>> | undefined
let SwitchingScreen: ComponentType<Record<string, never>> | undefined

const ChatPage = lazyRoute(() => import('./routes/chat/page'), 'chat')
const PhoneApp = lazyRoute(() => import('./routes/phone/phone-app'), 'phone')
const InvitePage = lazyRoute(() => import('./routes/auth/invite-page'), 'invite')
const ResetPage = lazyRoute(() => import('./routes/auth/reset-page'), 'reset')

registerRoutePrefetch('/', () => (isTabLayoutWidth(window.innerWidth) ? ChatPage : PhoneApp).prefetch())
registerRoutePrefetch('/cron', CronPage.prefetch)
// The board is a tab of the chat route, which a link to it opens: the route's chunk and the tab's own.
registerRoutePrefetch('/todos', async () => {
  await Promise.all([ChatPage.prefetch(), import('./routes/todos/board/todos-tab-view')])
})
let calendarWarm: typeof import('./routes/calendar/warm') | undefined
const loadCalendarWarm = async () => (calendarWarm ??= await import('./routes/calendar/warm'))
// Once its code is here the reads go out in the caller's own turn: a browser keeps six connections to the gateway, so a read made
// a moment after six others waits for one of them to end.
registerRoutePrefetch('/calendar', async () => (calendarWarm ?? await loadCalendarWarm()).warmCalendar(queryClient))
// The code is fetched while the gateway is still being asked who this is, so that it is here when that is known.
if (opensOnCalendar(window.location.pathname)) void loadCalendarWarm().catch(() => {})
registerRoutePrefetch('/notes', NotesPage.prefetch)
registerRoutePrefetch('/logs', LogsPage.prefetch)
registerRoutePrefetch('/limits', LimitsPage.prefetch)
registerRoutePrefetch('/memory', MemoryPage.prefetch)
registerRoutePrefetch('/statistics', StatisticsPage.prefetch)
registerRoutePrefetch('/auto-dispatch', AutoDispatchPage.prefetch)
registerRoutePrefetch('/hooks', HooksPage.prefetch)
registerRoutePrefetch('/work', WorkPage.prefetch)
registerRoutePrefetch('/org', OrgPage.prefetch)
registerRoutePrefetch('/settings', SettingsPage.prefetch)
registerRoutePrefetch('/skills', SkillsPage.prefetch)
registerRoutePrefetch('/more', MorePage.prefetch)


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

// The workspace: the chat route's page, which every address a tab owns renders (WorkspaceShell). Its own
// boundary, and the announcement is the chat's rather than the shell's: the pane that replaces this fallback
// carries the same wait straight on, so the reader sees one loading state instead of "loading page" and then,
// a beat later, "loading chat".
const workspace = <Suspense fallback={<RouteLoading label="Loading chat" />}><ChatPage /></Suspense>
// The same at phone width, where the app is a stack of screens.
const phoneApp = <Suspense fallback={<RouteLoading />}><PhoneApp /></Suspense>

/** A phone has no tabs: a link asking the chat page to open one leads to its screen, before anything is drawn. */
function chatRouteLoader({ request }: { request: Request }) {
  const to = isTabLayoutWidth(window.innerWidth) ? null : intentAddress(new URL(request.url).search)
  return to ? redirect(to) : null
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

// Every app route is a child of the workspace shell. The chat route has no element: the shell draws the
// workspace there. Every other keeps its page, which the router shows where the workspace does not take the
// address (WorkspaceShell); where it does, the page is drawn as a tab of the workspace.
const appRoutes: RouteObject[] = APP_ROUTES.flatMap((route): RouteObject[] => {
  if (route.id === "chat") return [{ path: route.path, element: null, loader: chatRouteLoader }]
  const element = PAGE_ROUTE_ELEMENTS[route.id]
  const loader = routeLoaders[route.id]
  return element ? [{ path: route.path, element, ...(loader ? { loader } : {}) }] : []
})

const createAppRouter = () => createBrowserRouter([
  { path: '/invite', element: <PublicShell><InvitePage /></PublicShell> },
  { path: '/reset', element: <PublicShell><ResetPage /></PublicShell> },
  {
    element: <AppShell />,
    // Outside AppShell, so it needs its own router provider for a link in it.
    errorElement: <AriaRouter><RouteFailure /></AriaRouter>,
    children: [
      {
        element: <WorkspaceShell workspace={workspace} phone={phoneApp} />,
        children: [
          ...appRoutes,
          // A bookmark of the Settings section Apps took over from.
          { path: '/settings/plugins', loader: () => redirect('/settings/apps') },
          // An address nobody owns, last and on the splat so the app's own routes are matched first.
          { path: '*', element: <Navigate to="/" replace /> },
        ],
      },
    ],
  },
])

// Not made here: making it runs the loaders of the address the page opened on, and in the native app a page can
// start again on a link's address, before the storage they write and the transport they ask through are the
// gateway's. mount() makes it once they are.
let router: ReturnType<typeof createAppRouter> | undefined
const appRouter = () => (router ??= createAppRouter())

// An app navigates from an event handler rather than from a render, so it
// reaches the router through a module-level handle. The promise is dropped
// rather than handed back: an app has no latency clock to time against the
// landing.
registerHostNavigator((path) => void appRouter().navigate(path))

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

/** The native window's own screen to show in place of the app, if any. */
function nativeGateScreen(snapshot: NativeGatewayProfilesSnapshot | undefined): ComponentType<Record<string, never>> | undefined {
  if (!nativeBridge()) return undefined
  // A switch away from this page's gateway is finished by starting the page again; until then nothing of
  // the app is shown, so nothing of the old gateway runs against the new one.
  if (profiles?.leavingPage()) return SwitchingScreen
  const nativeOrigin = snapshot?.profiles.find((profile) => profile.id === snapshot.activeId)?.origin ?? initialNativeOrigin
  return nativeGatewayBlocked(snapshot, nativeOrigin) ? PairingScreen : undefined
}

function App() {
  const snapshot = useSyncExternalStore(
    profiles?.subscribe ?? (() => () => {}),
    () => profiles?.snapshot(),
    () => undefined,
  )
  const Gate = nativeGateScreen(snapshot)
  // Where the desktop shell has no OS title bar the window controls are the page's, on every screen. The
  // pairing and switching screens have no top row to move the window by, so they get a strip; so does a narrow
  // workspace, whose phone layout leaves the top row to the controls. A wide workspace's rows are the strips.
  // These screens stand in for the app, so they need a notice surface of their own.
  if (Gate) return <><WindowDragStrip /><Gate /><Notices /><WindowControls /></>
  return (
    <>
      <AppErrorBoundary>
        <RouterProvider router={appRouter()} />
      </AppErrorBoundary>
      {/* Outside the router, so it shows over sign-in and pairing too. */}
      <OpenInAppBar router={appRouter()} />
      <WindowDragStrip narrowOnly />
      <MacosButtonsCutout />
      <WindowControls />
    </>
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

// Both run for the life of the document, so the unsubscribes are deliberately dropped.
startKeyboardInset()
restorePressAfterDrag()

const rootEl = document.getElementById('root')
if (!rootEl) throw new Error('Root element #root not found')

/** Where a link the app was opened with, or handed while running, takes the page. */
function openLink(path: string, options: { replace: boolean }): void {
  // A phone starting on a link is put on its address before the router is made, with the screens under it.
  if (!router && !isTabLayoutWidth(window.innerWidth)) return window.history.replaceState(window.history.state, '', path)
  const stage = phoneStage()
  if (stage && !options.replace) return stage.openOutside(path)
  void appRouter().navigate(path, options)
}

async function mount(): Promise<void> {
  // Before the first render: the insets the stylesheet reads from <html> must be there for the first paint.
  startWindowChrome()
  if (nativeBridge()) {
    const [bootstrap, pairing, links] = await Promise.all([
      import('./lib/native-gateway-bootstrap'),
      import('./components/auth/native-pairing-screen'),
      import('./lib/native-app-links'),
    ])
    // Before the first read of the saved workspace, so the page opens on the shell's
    // record when the WebView lost the last selection.
    await bootstrap.restoreNativeGatewayState()
    initialNativeOrigin = bootstrap.installSavedNativeGateway()
    profiles = bootstrap.nativeGatewayProfiles()
    PairingScreen = pairing.NativePairingScreen
    SwitchingScreen = pairing.NativeSwitchingScreen
    // Before the first render, so the app opens on the page a link named rather than passing through its root.
    await links.followAppLinks(openLink)
    // Synchronous up to its first await, so the first paint is already the
    // connecting state rather than a router mounted on an origin nobody proved.
    // A link to another gateway has already left this page's one.
    if (!profiles?.leavingPage()) void profiles?.verifyActive()
  }
  // Before the router is made, so that no screen under the address is seen on the way.
  if (!isTabLayoutWidth(window.innerWidth)) (await import('./routes/phone/start')).preparePhoneStart()
  appRouter()
  createRoot(rootEl!).render(<App />)
}

void mount()
