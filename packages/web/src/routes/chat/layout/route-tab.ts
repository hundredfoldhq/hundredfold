import { tabKindOf, tabPath } from '@/components/shell/tabs/registry'
import { focusedGroup, groupOfSession, openDocTab, openNoteTab, openStandaloneTab, paneSessionForTab, showTab, workingSetFromLayout, type SplitLayout } from './split-layout'

/**
 * A tab as an address names it: its id, and the inner state the address carries (a Settings section, a cron
 * job, a board). What the shell opens or focuses when the URL moves, and what it puts back in the URL when
 * focus moves (plan D7).
 */
export interface RouteTab {
  tabId: string
  state?: unknown
}

function hasState(state: unknown): state is Record<string, unknown> {
  return typeof state === 'object' && state !== null && Object.keys(state).length > 0
}

/** One spelling of a state, for comparing two: key order does not change what a state says. */
function stateKey(state: unknown): string {
  if (!hasState(state)) return ''
  return JSON.stringify(Object.keys(state).sort().map((key) => [key, state[key]]))
}

/** The layout with `tabId`'s state set: an empty one is dropped, and an unchanged one returns the same layout. */
export function withTabState(layout: SplitLayout, tabId: string, state: unknown): SplitLayout {
  if (stateKey(layout.tabState[tabId]) === stateKey(state)) return layout
  const tabState = { ...layout.tabState }
  if (hasState(state)) tabState[tabId] = state
  else delete tabState[tabId]
  return { ...layout, tabState }
}

/**
 * The tab an address names, opened or focused: shown where it is open, else opened in the focused pane (over
 * its chat, as a document opens; a note as its pane's note preview), else, with no pane at all, in a pane of its own. Its state is what the address
 * says; an open tab the address names as it already is (a reload, a link to where it is) keeps the state it holds
 * beyond its address, such as a panel open inside it. Nothing else in the layout moves (plan D6, D9).
 */
export function openRouteTab(layout: SplitLayout, tab: RouteTab): SplitLayout {
  const wasOpen = groupOfSession(layout, tab.tabId) !== null
  const open = tabKindOf(tab.tabId) === 'note' ? openNoteTab(layout, tab.tabId) : openDocTab(layout, null, tab.tabId)
  const placed = wasOpen ? showTab(layout, tab.tabId) : open
  const opened = groupOfSession(placed, tab.tabId) ? placed : openStandaloneTab(layout, tab.tabId)
  const held = layout.tabState[tab.tabId]
  const asItIs = wasOpen && held !== undefined && tabPath(tab.tabId, held) !== null && tabPath(tab.tabId, held) === tabPath(tab.tabId, tab.state)
  return asItIs ? opened : withTabState(opened, tab.tabId, tab.state)
}

/** The tab the focused pane shows, with its state; null for an empty layout. */
export function focusedTab(layout: SplitLayout): RouteTab | null {
  const group = focusedGroup(layout)
  return group ? { tabId: group.activeTab, state: layout.tabState[group.activeTab] } : null
}

/** Whether two tabs are the same tab in the same state. */
export function sameRouteTab(a: RouteTab | null, b: RouteTab | null): boolean {
  if (!a || !b) return a === b
  return a.tabId === b.tabId && stateKey(a.state) === stateKey(b.state)
}

/**
 * The chat the page keeps as its own while a page tab is in front: the chat the tab covers; else the one it
 * already had, while the layout still holds it; else the chat of the focused pane, or the last chat of the
 * layout. Null for a layout with no chat. The page must name a chat of the layout whenever there is one, or it
 * draws a composer of its own beside the panes.
 */
export function routeChatForTab(layout: SplitLayout, tabId: string, current: string | null): string | null {
  const covered = paneSessionForTab(layout, tabId)
  if (covered) return covered
  if (current && groupOfSession(layout, current)) return current
  const { focusedId, sessionIds } = workingSetFromLayout(layout)
  return focusedId ?? sessionIds.at(-1) ?? null
}
