import { tabForLocation, type TabLocation } from './registry'

/** What an address opens in the workspace: a tab and the state the address gives it. */
export interface RouteTabMatch {
  tabId: string
  state?: unknown
}

/** The chat route: the workspace's own address, which names a chat (`/?session=`) or none. */
export function isChatPath(pathname: string): boolean {
  return pathname === '/'
}

/**
 * The tab an address other than the chat route names, with its state: a page, a Todo, the Todos board or a file in
 * the viewer. Null for an address no tab owns (a redirect, the phone's More sheet, a path nobody claims), which the
 * router renders as a page of its own.
 */
export function routeTabFor(location: TabLocation): RouteTabMatch | null {
  return isChatPath(location.pathname) ? null : tabForLocation(location)
}
