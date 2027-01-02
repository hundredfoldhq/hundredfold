import type { ReactNode } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { MORE_NAV_ITEM } from '@/lib/nav'
import { useCanHoldTab } from '@/lib/tab-layout-width'
import { isChatPath, routeTabFor } from './tabs/route-location'

/**
 * The operator's authenticated shell (plan D6, D12), forked by width (specs/025-phone-screens/design.md, D2).
 *
 * At desktop width every address a tab owns renders the one workspace, which stays mounted as the address moves: the
 * address becomes an open-or-focus of its tab there (the route-to-intent step, routes/chat/use-route-tabs.ts), so
 * moving between sections never swaps or resets the open tabs. The router renders a page at its own address only
 * where the workspace does not take it: an address no tab owns (a redirect, a path nobody claims).
 *
 * At phone width every address is a screen of the phone app's stack.
 *
 * The More sheet (`/more`) is the router's at both widths, drawn over whichever is up and never in its place. A board
 * member never reaches this: their app is their own (D17).
 */
export function WorkspaceShell({ workspace, phone }: { workspace: ReactNode; phone: ReactNode }) {
  const location = useLocation()
  const wide = useCanHoldTab()
  const overWorkspace = location.pathname === MORE_NAV_ITEM.href
  const inWorkspace = !wide || overWorkspace || isChatPath(location.pathname) || routeTabFor(location) !== null
  // One shape for every address the workspace takes, so moving to the sheet and back never remounts it.
  return inWorkspace ? <>{wide ? workspace : phone}{overWorkspace ? <Outlet /> : null}</> : <Outlet />
}
