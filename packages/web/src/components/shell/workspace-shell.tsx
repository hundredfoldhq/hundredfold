import { useMemo, type ReactNode } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { AREAS } from '@/contrib/types'
import { useContributions } from '@/contrib/use-contributions'
import { MORE_NAV_ITEM } from '@/lib/nav'
import { isChatPath, registerContributionPages, routeTabFor } from './tabs/route-location'

/**
 * The operator's authenticated shell (plan D6, D12). Every address a tab owns renders the one workspace, at every
 * width, which stays mounted as the address moves: the address becomes an open-or-focus of its tab there (the
 * route-to-intent step, routes/chat/use-route-tabs.ts), so moving between sections never swaps or resets the open
 * tabs. A phone's workspace is one pane drawing the focused tab, with a strip of every tab.
 *
 * The router renders a page at its own address only where the workspace does not take it: an address no tab owns (a
 * redirect, a path nobody claims). The More sheet (`/more`) is the router's too, but it is drawn over the workspace,
 * never in its place: the tab in front stays there under it. A board member never reaches this: their app is their
 * own (D17).
 */
export function WorkspaceShell({ workspace }: { workspace: ReactNode }) {
  const location = useLocation()
  const contributed = useContributions(AREAS.routes)
  // Before anything below reads a plugin page's title or address from the registry.
  useMemo(() => registerContributionPages(contributed), [contributed])
  const overWorkspace = location.pathname === MORE_NAV_ITEM.href
  const inWorkspace = overWorkspace || isChatPath(location.pathname) || routeTabFor(location, contributed) !== null
  // One shape for every address the workspace takes, so moving to the sheet and back never remounts it.
  return inWorkspace ? <>{workspace}{overWorkspace ? <Outlet /> : null}</> : <Outlet />
}
