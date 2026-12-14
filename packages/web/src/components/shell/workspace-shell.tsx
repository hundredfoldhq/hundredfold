import { useMemo, type ReactNode } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { AREAS } from '@/contrib/types'
import { useContributions } from '@/contrib/use-contributions'
import { useCanHoldTab } from '@/lib/tab-layout-width'
import { isChatPath, registerContributionPages, routeTabFor } from './tabs/route-location'

/**
 * The operator's authenticated shell (plan D6). Every address a tab owns renders the one workspace, which stays
 * mounted as the address moves: the address becomes an open-or-focus of its tab there (the route-to-intent step,
 * routes/chat/use-route-tabs.ts), so moving between sections never swaps or resets the open tabs.
 *
 * The router renders a page at its own address only where the workspace does not take it: an address no tab
 * owns (a redirect, the More sheet, a path nobody claims), and on a phone, whose workspace shows chats alone
 * until its own strip holds every kind. A board member never reaches this: their app is their own (D17).
 */
export function WorkspaceShell({ workspace }: { workspace: ReactNode }) {
  const location = useLocation()
  const tabbed = useCanHoldTab()
  const contributed = useContributions(AREAS.routes)
  // Before anything below reads a plugin page's title or address from the registry.
  useMemo(() => registerContributionPages(contributed), [contributed])
  const inWorkspace = isChatPath(location.pathname) || (tabbed && routeTabFor(location, contributed) !== null)
  return inWorkspace ? workspace : <Outlet />
}
