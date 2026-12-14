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
import { AREAS } from '@/contrib/types'
import { useContributions } from '@/contrib/use-contributions'
import { ContributedRoute } from '@/routes/contributed-route'
import { APP_ROUTES, type AppRouteId } from '@/lib/app-routes'
import { InTab } from '../in-tab'
import { PAGE_ROUTE_ELEMENTS, RESERVED_SEGMENTS } from '../page-routes'
import { tabPath } from './registry'
import { routeTabFor } from './route-location'
import { TabHostContext, useTabState, type TabHost } from './tab-state'

/** The page routes a page tab can show: every app page (app-tabs.ts), at the addresses the router serves it. */
const TAB_ROUTE_IDS: readonly AppRouteId[] = [
  'cron-list', 'cron-detail', 'notes-list', 'notes', 'logs', 'limits', 'auto-dispatch', 'hooks', 'org',
  'settings-plugins', 'settings-section', 'settings', 'skills-list', 'skill-detail',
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
 * The navigator a tab's page navigates with. A page settling its own address (a `replace` to an address of its
 * own tab, as Notes does when it picks a note) while its tab sits behind another sets the tab's state instead:
 * the window's address is the tab in front's (plan D7), and a pane behind must not pull it away. Anything else,
 * and everything while the tab is in front, goes to the window as before. Only `replace` is taken: a page that
 * pushed from an effect while behind would still move the window (none does; a push is an operator's click).
 */
function useTabNavigation(tabId: string, focused: boolean, host: TabHost | null): NavigationContextValue {
  const navigation = useContext(UNSAFE_NavigationContext)
  const contributed = useContributions(AREAS.routes)
  const latest = useRef({ focused, host, contributed })
  latest.current = { focused, host, contributed }
  return useMemo(() => {
    const windowNavigator = navigation.navigator
    const replace: Navigator['replace'] = (to, state, options) => {
      const { focused: inFront, host: workspace, contributed: pages } = latest.current
      const path = typeof to === 'string' ? to : createPath(to)
      if (!inFront && workspace && path.startsWith('/')) {
        const url = new URL(path, 'http://tab.invalid')
        const match = routeTabFor({ pathname: url.pathname, search: url.search }, pages)
        if (match?.tabId === tabId) {
          workspace.setTabState(tabId, match.state)
          return
        }
      }
      windowNavigator.replace(to, state, options)
    }
    return { ...navigation, navigator: Object.create(windowNavigator, { replace: { value: replace } }) as Navigator }
  }, [navigation, tabId])
}

/**
 * A page drawn as a tab (plan D5, D9). The page is the one its own address shows, rendered against the tab's
 * address rather than the window's: its params, its query and its links are the tab's, so a page in a pane
 * behind keeps showing what it showed, and a link inside it moves the window to the address it names (which
 * the workspace turns back into this tab, in its new state). Inside the tab the page draws no frame (in-tab.tsx).
 */
export default function AppTabView({ tabId }: { tabId: string }) {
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
              {TAB_ROUTES.map((route) => <Route key={route.id} path={route.path} element={PAGE_ROUTE_ELEMENTS[route.id]} />)}
              <Route path="*" element={<ContributedRoute reserved={RESERVED_SEGMENTS} />} />
            </Routes>
          </UNSAFE_RouteContext.Provider>
        </UNSAFE_LocationContext.Provider>
      </UNSAFE_NavigationContext.Provider>
    </InTab>
  )
}
