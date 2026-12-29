import { customAppTabId, parseCustomAppTabId } from '@/apps/app-tabs'
import { tabPath } from '@/components/shell/tabs/registry'
import { focusedGroup, groupsOf, type SplitLayout } from './split-layout'
import type { RouteTab } from './route-tab'

/*
 * An app may have several tabs open, and its address (`/apps/<id>/...`) names the app, not a tab. These pick the tab
 * an address, or the app's rail item, means.
 */

const isTabOf = (tabId: string, appId: string): boolean => parseCustomAppTabId(tabId)?.appId === appId

const tabsOf = (layout: SplitLayout, appId: string): string[] =>
  groupsOf(layout).flatMap((group) => group.tabs).filter((tabId) => isTabOf(tabId, appId))

/** Of some tabs, the one the operator was at last, else the first; null for none. */
const lastUsed = (layout: SplitLayout, tabs: string[]): string | null =>
  layout.focusHistory.findLast((tabId) => tabs.includes(tabId)) ?? tabs[0] ?? null

/** The app's tab the operator is at, else was at last; null while none is open. */
export function appTabFor(layout: SplitLayout, appId: string): string | null {
  const front = focusedGroup(layout)?.activeTab
  if (front && isTabOf(front, appId)) return front
  return lastUsed(layout, tabsOf(layout, appId))
}

/**
 * The tab an app's address means, with the state the address gives it; any other tab is itself. In order: the one this
 * history entry opened before (`opened`, which Back returns to even if it was closed since), the app's tab in front,
 * a tab already at that address (the last used of several), the one the operator was at last, and with none open the
 * app's first.
 */
export function routeAppTab(layout: SplitLayout, tab: RouteTab, opened?: string): RouteTab {
  const app = parseCustomAppTabId(tab.tabId)
  if (!app) return tab
  const to = (tabId: string): RouteTab => ({ tabId, state: tab.state })
  if (opened && isTabOf(opened, app.appId)) return to(opened)
  const front = focusedGroup(layout)?.activeTab
  if (front && isTabOf(front, app.appId)) return to(front)
  const path = tabPath(tab.tabId, tab.state)
  const there = lastUsed(layout, tabsOf(layout, app.appId).filter((tabId) => tabPath(tabId, layout.tabState[tabId]) === path))
  return to(there ?? appTabFor(layout, app.appId) ?? customAppTabId(app.appId))
}
