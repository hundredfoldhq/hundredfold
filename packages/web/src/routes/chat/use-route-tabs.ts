import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { Location, NavigateFunction } from 'react-router-dom'
import { parseCustomAppTabId } from '@/apps/app-tabs'
import { parseSelectedSession, sessionPath } from '@/components/chat/chat-route-helpers'
import { tabKindOf, tabPath } from '@/components/shell/tabs/registry'
import { isChatPath, routeTabFor, type RouteTabMatch } from '@/components/shell/tabs/route-location'
import { routeAppTab } from './layout/app-tab-instances'
import { groupOfSession, type SplitLayout } from './layout/split-layout'
import { focusedTab, openRouteTab, routeChatForTab, sameRouteTab, type RouteTab } from './layout/route-tab'
import type { useSplitWorkingSet } from './layout/use-split-working-set'

type SplitWorkingSet = ReturnType<typeof useSplitWorkingSet>

/** The page's chat: the address's on the chat route, else the one the page kept (see useRouteTabs). */
export function useRouteSelection(location: Location) {
  const onChatRoute = isChatPath(location.pathname)
  const urlChat = useMemo(() => (onChatRoute ? parseSelectedSession(location.search) : null), [location.search, onChatRoute])
  const [keptChat, setKeptChat] = useState<string | null>(null)
  useEffect(() => {
    if (onChatRoute) setKeptChat(urlChat)
  }, [onChatRoute, urlChat])
  return { onChatRoute, selectedId: onChatRoute ? urlChat : keptChat, keptChat, setKeptChat }
}

/**
 * The workspace's address and its tabs, kept as one (plan D6, D7).
 *
 * - **The chat the page keeps.** On the chat route the address names it (`/?session=`). On any other address the
 *   page keeps the chat it had (or, arriving there, the chat the address's tab covers), so the chat panes stay as
 *   they were while a page is in front: `selectedId` is that chat.
 * - **Address to tab** (the route-to-intent step): an address a tab owns opens or focuses that tab, in the focused
 *   pane, with the state the address carries, and nothing else in the layout moves. Every way of reaching an
 *   address goes through it: the rail, a link anywhere (router links, React Aria links, an app's navigate), the
 *   palette, a deep link, Back and Forward (which re-open a tab closed since).
 * - **Tab to address:** when focus moves to another tab, the address follows it: its own path, or for a tab with
 *   none (a new chat, a file, a sub-agent, a sub-board) the chat route on the page's chat. An operator's move
 *   pushes a history entry; a move because the focused tab closed replaces it. A chat focused on the chat route
 *   is left to the page's own selection, which owns that address.
 *
 * All of it runs at every width: a phone's one pane draws the focused tab, so its address is that tab's as on the
 * desktop (plan D12). The one difference is the phone's chat list, which stands in front of the pane: while it is
 * shown the bare chat route is the list's own address, and is not moved to the tab behind it.
 */
interface RouteTabsArgs {
  location: Location
  navigate: NavigateFunction
  workingSet: SplitWorkingSet
  /** The phone's chat list is in front of the pane. */
  listShown: boolean
  /** The page's own chat navigation in flight (page.tsx): the address is stale until it lands. */
  pendingNavRef: MutableRefObject<string | null | undefined>
  /** The chat the page keeps while another address is in front (useRouteSelection). */
  keptChat: string | null
  setKeptChat: (chat: string | null) => void
}

/** A value kept current in a ref, for an effect that reads it without re-running when it changes. */
function useLatest<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value)
  ref.current = value
  return ref
}

/** One spelling of a tab and its state, for an effect's dependencies. */
function tabKey(tab: RouteTab | null): string | null {
  return tab ? `${tab.tabId}\n${JSON.stringify(tab.state ?? null)}` : null
}

export function useRouteTabs(args: RouteTabsArgs) {
  const { location, workingSet, listShown } = args
  const routeTab = useMemo(
    () => routeTabFor({ pathname: location.pathname, search: location.search }),
    [location.pathname, location.search],
  )
  const ready = workingSet.hydrated
  useAddressToTab(args, routeTab, ready)
  useChatAddressInFront(args, ready)
  useTabToAddress(args, routeTab, ready, listShown)
  return { routeTab }
}

/** Address to tab. Keyed on the address and its history entry: a tab the operator closes while its address is still
 *  the window's is not opened again until a new entry names it (Back, a link). */
function useAddressToTab({ location, navigate, workingSet, keptChat, setKeptChat }: RouteTabsArgs, routeTab: RouteTabMatch | null, ready: boolean) {
  const { openRoute, adoptRouteChat } = workingSet
  const latest = useLatest({ routeTab, layout: workingSet.split.layout, keptChat, location })
  const routeKey = tabKey(routeTab)
  // Every entry is an arrival, the same address included: a link to the board's own address, taken while the window
  // still draws it over a chat chosen a moment ago (location updates are transitions, a commit behind the layout's),
  // replaces that chat's entry with a new one for the board, and must bring the board in front.
  const entryKey = location.key
  // The address entry this last ran on. Only arriving on an entry (a new one, or an earlier one by Back) opens its
  // tab: the effect also runs when the page's handlers change, and the address the window still shows while a
  // close's own move is in flight must not re-open the tab that was just closed.
  const handled = useRef<string | null>(null)
  // The app tab each history entry opened, so Back returns to that one of an app's tabs.
  const appTabs = useRef(new Map<string, string>())
  useEffect(() => {
    const { routeTab: named, layout, keptChat: kept, location: at } = latest.current
    if (!ready) return
    const entry = `${routeKey}\n${entryKey}`
    if (handled.current === entry) return
    handled.current = entry
    if (!named) return
    const tab = routeAppTab(layout, named, appTabs.current.get(entryKey))
    if (parseCustomAppTabId(tab.tabId)) appTabs.current.set(entryKey, tab.tabId)
    openRoute(tab)
    const chat = routeChatForTab(openRouteTab(layout, tab), tab.tabId, kept)
    if (chat !== kept) {
      adoptRouteChat(chat)
      setKeptChat(chat)
    }
    // An address that says the same as the tab's own in other words (a legacy path) is put in the tab's words.
    const canonical = tabPath(tab.tabId, tab.state)
    if (canonical && canonical !== `${at.pathname}${at.search}`) void navigate(canonical, { replace: true, state: at.state })
  }, [adoptRouteChat, entryKey, latest, navigate, openRoute, ready, routeKey, setKeptChat])
}

/** The chat route, arrived at while a tab with an address of its own is in front (Back to a chat, a link to one):
 *  the address names the chat, so the chat comes in front. A tab with no address (a file over its chat) stays, as
 *  the chat's address is its address too. Not while the phone's list is in front of the pane: the page there
 *  settles on a chat by itself (the newest, once the list loads) and names it in the address, and that is no
 *  request to move the pane behind the list; the reader's own way to a chat shows it (and takes the list away). */
function useChatAddressInFront({ location, workingSet, listShown }: RouteTabsArgs, ready: boolean) {
  const { show } = workingSet.split
  const latest = useLatest({ layout: workingSet.split.layout, listShown })
  const addressChat = isChatPath(location.pathname) ? parseSelectedSession(location.search) : null
  useEffect(() => {
    if (!ready || !addressChat) return
    const { layout, listShown: listInFront } = latest.current
    if (listInFront) return
    const front = focusedTab(layout)
    if (!front || front.tabId === addressChat || tabKindOf(front.tabId) === 'session' || !tabPath(front.tabId, front.state)) return
    if (groupOfSession(layout, addressChat)) show(addressChat)
  }, [addressChat, latest, location.key, ready, show])
}

/** Tab to address. */
function useTabToAddress({ location, navigate, workingSet, pendingNavRef, keptChat }: RouteTabsArgs, routeTab: RouteTabMatch | null, ready: boolean, listShown: boolean) {
  const focused = focusedTab(workingSet.split.layout)
  const address = `${location.pathname}${location.search}`
  const latest = useLatest({ focused, routeTab, layout: workingSet.split.layout, keptChat, search: location.search })
  const lastRef = useRef<Moment | null>(null)
  const focusedKey = tabKey(focused)
  useEffect(() => {
    const now = latest.current
    const moment: Moment = { focused: now.focused, address, ready }
    const last = lastRef.current
    lastRef.current = moment
    const move = addressMove({ ...now, last, moment, onChatRoute: isChatPath(location.pathname), pending: pendingNavRef.current, listShown })
    if (move) void navigate(move.to, { replace: move.replace })
  }, [address, focusedKey, latest, listShown, location.pathname, navigate, pendingNavRef, ready])
}

/** The focused tab and the address at one run of useTabToAddress. */
interface Moment {
  focused: RouteTab | null
  address: string
  ready: boolean
}

interface MoveInput {
  last: Moment | null
  moment: Moment
  routeTab: RouteTabMatch | null
  layout: SplitLayout
  keptChat: string | null
  search: string
  onChatRoute: boolean
  pending: string | null | undefined
  /** The phone's chat list is in front: the bare chat route is its address. */
  listShown?: boolean
}

type Move = { to: string; replace: boolean } | null

/** Where useTabToAddress takes the window, if anywhere. */
export function addressMove(input: MoveInput): Move {
  if (!input.moment.ready || !input.moment.focused) return null
  return bareRouteMove(input) ?? focusMove(input)
}

/** The bare chat route names no chat, so with a tab that has an address of its own in front (the last chat closed
 *  beside the board, a layout restored on a page tab) the address is that tab's. Not while a chat's navigation is
 *  in flight (the address is about to name it), nor over a link the page has yet to take (`?open=`, `?employee=`). */
function bareRouteMove({ moment, search, onChatRoute, pending, listShown }: MoveInput): Move {
  const focused = moment.focused!
  if (!onChatRoute || search || listShown || typeof pending === 'string' || tabKindOf(focused.tabId) === 'session') return null
  const own = tabPath(focused.tabId, focused.state)
  return own ? { to: own, replace: true } : null
}

/** Focus moved, the address did not: the address follows. The run the layout first loads on is where it starts
 *  from, not a move (the address opens its tab next); when the address moved, the tabs follow it instead. */
function focusMove({ last, moment, routeTab, layout, keptChat, onChatRoute, pending }: MoveInput): Move {
  const { focused, address } = moment
  if (!last?.ready || last.address !== address || sameRouteTab(last.focused, focused)) return null
  if (pending !== undefined || sameRouteTab(focused, routeTab)) return null
  const to = addressFor(focused!, layout, onChatRoute, keptChat)
  if (to === null || to === address) return null
  // A move because the tab in front closed replaces the entry; any other is the operator's, and pushes one.
  return { to, replace: !last.focused || !groupOfSession(layout, last.focused.tabId) }
}

/** Where the window goes when `focused` comes in front; null to leave it where it is. */
function addressFor(focused: RouteTab, layout: SplitLayout, onChatRoute: boolean, routeChat: string | null): string | null {
  if (tabKindOf(focused.tabId) === 'session') return onChatRoute ? null : sessionPath(focused.tabId)
  const path = tabPath(focused.tabId, focused.state)
  if (path) return path
  if (onChatRoute) return null
  const chat = routeChat && groupOfSession(layout, routeChat) ? routeChat : null
  return chat ? sessionPath(chat) : '/'
}
