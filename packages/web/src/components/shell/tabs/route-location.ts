import { contributedRouteFor, type RouteContributionData } from '@/routes/contributed-route'
import { contributions as registry } from '@/contrib/registry'
import { AREAS, type ResolvedContribution } from '@/contrib/types'
import { RESERVED_SEGMENTS } from '../page-routes'
import { appTabId, parseAppTabId, setContributionPages, type AppTabState, type ContributionPages } from './app-tabs'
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

/** A plugin page's tab state: the values its path captured, and the query it was opened with. */
function contribState(params: Record<string, string>, search: string): AppTabState | undefined {
  const state: AppTabState = {}
  if (Object.keys(params).length) state.params = params
  if (search) state.search = search
  return Object.keys(state).length ? state : undefined
}

/**
 * The tab an address other than the chat route names, with its state: a page, a Todo, the Todos board, a file
 * in the viewer, or a plugin's page. Null for an address no tab owns (a redirect, the phone's More sheet, a
 * path nobody claims), which the router renders as a page of its own.
 */
export function routeTabFor(location: TabLocation, contributed: readonly ResolvedContribution[]): RouteTabMatch | null {
  if (isChatPath(location.pathname)) return null
  const tab = tabForLocation(location)
  if (tab) return tab
  const match = contributedRouteFor(location.pathname, contributed, RESERVED_SEGMENTS)
  if (!match) return null
  return { tabId: appTabId({ page: 'contrib', contributionId: match.contribution.id }), state: contribState(match.params, location.search) }
}

function contributedPath(contribution: ResolvedContribution | undefined): string | null {
  const path = (contribution?.data as Partial<RouteContributionData> | undefined)?.path
  return typeof path === 'string' ? path : null
}

/** A plugin page's path with the values its tab holds put back in; null when one it names is missing. */
export function fillContributedPath(path: string, state: AppTabState | undefined): string | null {
  const params = (typeof state?.params === 'object' && state.params !== null ? state.params : {}) as Record<string, unknown>
  let missing = false
  const filled = path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_whole, name: string) => {
    const value = params[name]
    if (typeof value !== 'string' || !value) { missing = true; return '' }
    return encodeURIComponent(value)
  })
  if (missing) return null
  const search = typeof state?.search === 'string' && state.search.startsWith('?') ? state.search : ''
  return `${filled}${search}`
}

/** The name a plugin page's tab carries: the label its rail entry gives the same address, else its first segment. */
function contributedTitle(path: string): string {
  const head = `/${path.replace(/^\//, '').split('/')[0] ?? ''}`
  const nav = registry.getArea(AREAS.sidebarNav).find((entry) => (entry.data as { href?: unknown } | undefined)?.href === head)
  const label = (nav?.data as { label?: unknown } | undefined)?.label
  if (typeof label === 'string' && label) return label
  const word = head.slice(1).replace(/[-_]+/g, ' ')
  return word ? word[0]!.toUpperCase() + word.slice(1) : 'Plugin'
}

/** The registry's view of the plugin pages the app has loaded (app-tabs.ts `ContributionPages`). */
export function contributionPagesFor(contributed: readonly ResolvedContribution[]): ContributionPages {
  const pathOf = (contributionId: string) => contributedPath(contributed.find((entry) => entry.id === contributionId))
  return {
    title: (contributionId) => {
      const path = pathOf(contributionId)
      return path ? contributedTitle(path) : null
    },
    toPath: (contributionId, state) => {
      const path = pathOf(contributionId)
      return path ? fillContributedPath(path, state) : null
    },
  }
}

/** Hands the registry the plugin pages loaded now, so their tabs have titles and addresses. */
export function registerContributionPages(contributed: readonly ResolvedContribution[]): void {
  setContributionPages(contributionPagesFor(contributed))
}

/** What the gateway lists of one installed plugin: its id and whether it runs. */
export interface InstalledPlugin {
  id: string
  status: string
}

/**
 * The plugin page tabs among `tabIds` whose plugin is gone: a plugin that is gone drops its tab (spec edge
 * cases). Gone needs evidence. The gateway's plugin list must have been read (`installed`; undefined while it
 * has not, as when the gateway is unreachable), and must not name the page's plugin, or name it disabled. A page
 * that is only not contributed right now (its plugin still loading, hidden by its own condition, or failing to
 * compile while installed) keeps its tab. A contribution's id is `<pluginId>:<local id>` (plugin-context.ts).
 */
export function goneContributionTabs(
  tabIds: readonly string[],
  contributed: readonly ResolvedContribution[],
  installed: readonly InstalledPlugin[] | undefined,
): string[] {
  if (!installed) return []
  return tabIds.filter((tabId) => {
    const ref = parseAppTabId(tabId)
    if (ref?.page !== 'contrib') return false
    if (contributedPath(contributed.find((entry) => entry.id === ref.contributionId)) !== null) return false
    const pluginId = ref.contributionId.split(':')[0]
    const plugin = installed.find((row) => row.id === pluginId)
    return !plugin || plugin.status === 'disabled'
  })
}
