import { useMemo } from 'react'
import { Route, Routes, UNSAFE_RouteContext, type Location } from 'react-router-dom'
import { ContributedRoute } from '@/routes/contributed-route'
import { APP_ROUTES, type AppRouteId } from '@/lib/app-routes'
import { InTab } from '../in-tab'
import { PAGE_ROUTE_ELEMENTS, RESERVED_SEGMENTS } from '../page-routes'
import { tabPath } from './registry'
import { useTabState } from './tab-state'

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

/**
 * A page drawn as a tab (plan D5, D9). The page is the one its own address shows, rendered against the tab's
 * address rather than the window's: its params, its query and its links are the tab's, so a page in a pane
 * behind keeps showing what it showed, and a link inside it moves the window to the address it names (which
 * the workspace turns back into this tab, in its new state). Inside the tab the page draws no frame (in-tab.tsx).
 */
export default function AppTabView({ tabId }: { tabId: string }) {
  const state = useTabState(tabId)
  const path = tabPath(tabId, state)
  const location = useMemo(() => (path ? tabLocation(path, tabId) : null), [path, tabId])
  if (!location) {
    return (
      <div role="status" className="flex flex-1 items-center justify-center p-8 text-center text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
        This page is no longer available.
      </div>
    )
  }
  return (
    <InTab>
      <UNSAFE_RouteContext.Provider value={TOP_ROUTE_CONTEXT}>
        <Routes location={location}>
          {TAB_ROUTES.map((route) => <Route key={route.id} path={route.path} element={PAGE_ROUTE_ELEMENTS[route.id]} />)}
          <Route path="*" element={<ContributedRoute reserved={RESERVED_SEGMENTS} />} />
        </Routes>
      </UNSAFE_RouteContext.Provider>
    </InTab>
  )
}
