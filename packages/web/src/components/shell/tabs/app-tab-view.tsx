import { useContext, useMemo, useRef } from 'react'
import {
  createPath,
  NavigationType,
  Route,
  Routes,
  UNSAFE_LocationContext,
  UNSAFE_NavigationContext,
  UNSAFE_RouteContext,
  useNavigationType,
  type Location,
} from 'react-router-dom'
import { APP_ROUTES, type AppRouteId } from '@/lib/app-routes'
import { usePhoneScreen } from '@/components/phone-stack/phone-screen'
import { InTab } from '../in-tab'
import { PAGE_ROUTE_ELEMENTS } from '../page-routes'
import { tabPath } from './registry'
import { routeTabFor } from './route-location'
import { TabHostContext, useTabState, type TabHost } from './tab-state'

/** The page routes a page tab can show: every app page (app-tabs.ts), at the addresses the router serves it. */
const TAB_ROUTE_IDS: readonly AppRouteId[] = [
  'cron-list', 'cron-detail', 'notes-list', 'notes', 'logs', 'limits', 'memory', 'statistics', 'auto-dispatch', 'work', 'hooks', 'org',
  'settings-section', 'settings', 'skills-list', 'skill-detail',
]

const TAB_ROUTES = APP_ROUTES.filter((route) => TAB_ROUTE_IDS.includes(route.id))

// The page's routes match from the top, not below the workspace's own route: a tab is a page of its own.
const TOP_ROUTE_CONTEXT = { outlet: null, matches: [], isDataRoute: false }

/** The address a tab shows, as a location of its own. */
function tabLocation(path: string, tabId: string): Location {
  const url = new URL(path, 'http://tab.invalid')
  return { pathname: url.pathname, search: url.search, hash: '', state: null, key: tabId }
}

type NavigationContextValue = React.ContextType<typeof UNSAFE_NavigationContext>
type Navigator = NavigationContextValue['navigator']

/**
 * The navigator a tab's page navigates with, for a tab that sits behind another (while it is in front, everything
 * goes to the window as before):
 * - A `replace` to an address of its own tab (a page settling its own address, as Notes does when it picks a note)
 *   sets the tab's state instead: the window's address is the tab in front's (plan D7), and a pane behind must not
 *   pull it away.
 * - A `push` to an address of its own tab is the operator's click in that pane. The pane comes in front on the same
 *   click (its frame focuses as the click bubbles) and the window then follows the tab in front, so the tab is set
 *   to where the click went before the window moves: else that follow takes the window back to where the tab was,
 *   and the click is lost.
 * - Anything else (a link to another page) goes to the window, which the workspace turns into that page's tab.
 */
function useTabNavigation(tabId: string, focused: boolean, host: TabHost | null): NavigationContextValue {
  const navigation = useContext(UNSAFE_NavigationContext)
  const latest = useRef({ focused, host })
  latest.current = { focused, host }
  return useMemo(() => {
    const windowNavigator = navigation.navigator
    /** The state the address gives this tab, when it is an address of this tab and the tab sits behind. */
    const ownStateBehind = (to: Parameters<Navigator['push']>[0]) => {
      const { focused: inFront, host: workspace } = latest.current
      const path = typeof to === 'string' ? to : createPath(to)
      if (inFront || !workspace || !path.startsWith('/')) return null
      const url = new URL(path, 'http://tab.invalid')
      const match = routeTabFor({ pathname: url.pathname, search: url.search })
      return match?.tabId === tabId ? { workspace, state: match.state } : null
    }
    const replace: Navigator['replace'] = (to, state, options) => {
      const own = ownStateBehind(to)
      if (own) own.workspace.setTabState(tabId, own.state)
      else windowNavigator.replace(to, state, options)
    }
    const push: Navigator['push'] = (to, state, options) => {
      const own = ownStateBehind(to)
      if (own) own.workspace.setTabState(tabId, own.state)
      windowNavigator.push(to, state, options)
    }
    return {
      ...navigation,
      navigator: Object.create(windowNavigator, { replace: { value: replace }, push: { value: push } }) as Navigator,
    }
  }, [navigation, tabId])
}

const pageRoutes = TAB_ROUTES.map((route) => <Route key={route.id} path={route.path} element={PAGE_ROUTE_ELEMENTS[route.id]} />)

/**
 * A page tab's view. On a phone a page is a screen, which already renders against its own address and navigates with
 * its own navigator, so the page's routes are drawn as they are.
 */
export default function AppTabView({ tabId }: { tabId: string }) {
  const screen = usePhoneScreen()
  return screen ? <InTab><Routes>{pageRoutes}</Routes></InTab> : <PageTab tabId={tabId} />
}

/**
 * A page drawn as a tab (plan D5, D9). The page is the one its own address shows, rendered against the tab's
 * address rather than the window's: its params, its query and its links are the tab's, so a page in a pane
 * behind keeps showing what it showed, and a link inside it moves the window to the address it names (which
 * the workspace turns back into this tab, in its new state). Inside the tab the page draws no frame (in-tab.tsx).
 */
function PageTab({ tabId }: { tabId: string }) {
  const host = useContext(TabHostContext)
  const focused = !host || host.focusedTabId === tabId
  // How the page was reached: the window's own navigation while its tab is in front (a rail click is a push, a
  // reload or Back a pop), a restore while it sits behind (`<Routes location>` alone would always say pop).
  const windowNavigationType = useNavigationType()
  const navigationType = focused ? windowNavigationType : NavigationType.Pop
  const tabNavigation = useTabNavigation(tabId, focused, host)
  const state = useTabState(tabId)
  const path = tabPath(tabId, state)
  const location = useMemo(() => (path ? tabLocation(path, tabId) : null), [path, tabId])
  const locationContext = useMemo(() => (location ? { location, navigationType } : null), [location, navigationType])
  if (!locationContext) {
    return (
      <div role="status" className="flex flex-1 items-center justify-center p-8 text-center text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
        This page is no longer available.
      </div>
    )
  }
  return (
    <InTab>
      <UNSAFE_NavigationContext.Provider value={tabNavigation}>
        <UNSAFE_LocationContext.Provider value={locationContext}>
          <UNSAFE_RouteContext.Provider value={TOP_ROUTE_CONTEXT}>
            <Routes>
              {pageRoutes}
            </Routes>
          </UNSAFE_RouteContext.Provider>
        </UNSAFE_LocationContext.Provider>
      </UNSAFE_NavigationContext.Provider>
    </InTab>
  )
}
