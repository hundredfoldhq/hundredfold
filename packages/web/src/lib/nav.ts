import {
  MessageSquare,
  Users,
  Clock,
  ListChecks,
  Activity,
  Gauge,
  ChartBar,
  Rocket,
  Workflow,
  Zap,
  Settings,
  MoreHorizontal,
  NotebookPen,
  Calendar,
  Puzzle,
  SquareTerminal,
  lookupIcon,
  type IconComponent,
  type IconName,
} from "@/components/ui/icon"
import { contributions } from "@/contrib/registry"
import { AREAS } from "@/contrib/types"
import { CHATS_LIST_STATE, CONSOLES_LIST_STATE } from "@/components/consoles/use-phone-consoles"
import { listedItems, mergeOrder, type NavigationOrder } from "./nav-order"
import { TODOS_TAB_HREF } from "./todos-tab-entry"

export interface NavItem {
  /** The item's stable name, as the `navigation:` lists in config.yaml spell it. */
  id: string
  href: string
  label: string
  icon: IconComponent
  /** Where the link goes when that is not `href` itself: the Todos item opens a tab of the chat route. */
  to?: string
  /** History state the link carries: what tells Consoles from Chat at the same address. */
  state?: unknown
  /** Set on an app's item (id `app:<id>`): the rail makes it a section when it has a panel, else a page's link. */
  app?: { id: string; hasPanel: boolean; hasPage: boolean }
}

/**
 * What a `sidebar.nav` contribution declares.
 *
 * `icon` takes a component from the app's own code, or a name out of the SDK's
 * curated set — which is how a disk plugin supplies one, since the loader's
 * import allowlist is the SDK, React and the JSX runtime and no icon library.
 * A row with neither, or with a name the set does not carry, gets the fallback
 * glyph rather than a hole in the rail.
 */
export interface NavContributionData {
  href: string
  label: string
  icon?: IconComponent | IconName
}

const CONTRIBUTED_ID = "plugin:"

/** A plugin's row. It has no stable name for a `navigation:` list, so it follows the listed items. */
export function isContributed(item: NavItem): boolean {
  return item.id.startsWith(CONTRIBUTED_ID)
}

function contributedNavItems(): NavItem[] {
  return contributions.getArea(AREAS.sidebarNav).flatMap((contribution) => {
    const data = contribution.data as Partial<NavContributionData> | undefined
    if (typeof data?.href !== "string" || !data.href.startsWith("/")) return []
    if (typeof data.label !== "string" || !data.label) return []
    const icon = typeof data.icon === "string" ? lookupIcon(data.icon) : data.icon
    return [{ id: `${CONTRIBUTED_ID}${data.href}`, href: data.href, label: data.label, icon: icon ?? Puzzle }]
  })
}

const BASE_NAV_ITEMS: NavItem[] = [
  { id: "chat", href: "/", label: "Chat", icon: MessageSquare, state: CHATS_LIST_STATE },
  { id: "todos", href: "/todos", label: "Todos", icon: ListChecks, to: TODOS_TAB_HREF },
  { id: "org", href: "/org", label: "Organization", icon: Users },
  { id: "cron", href: "/cron", label: "Cron", icon: Clock },
  { id: "limits", href: "/limits", label: "Engines", icon: Gauge },
  { id: "statistics", href: "/statistics", label: "Statistics", icon: ChartBar },
  { id: "auto-dispatch", href: "/auto-dispatch", label: "Auto-Dispatch", icon: Rocket },
  { id: "hooks", href: "/hooks", label: "Hooks", icon: Workflow },
  { id: "logs", href: "/logs", label: "Activity", icon: Activity },
  { id: "skills", href: "/skills", label: "Skills", icon: Zap },
  { id: "settings", href: "/settings", label: "Settings", icon: Settings },
]

const NOTES_NAV_ITEM: NavItem = { id: "notes", href: "/notes", label: "Notes", icon: NotebookPen }

/** The phone bar draws this as a link. The desktop rail does not: there the calendar is a section (pill-nav.tsx). */
export const CALENDAR_NAV_ITEM: NavItem = { id: "calendar", href: "/calendar", label: "Calendar", icon: Calendar }

/** The workspace's consoles list: no page of its own, so its link goes to the workspace asking for it. The desktop
 *  rail draws it as a section (pill-nav.tsx). */
export const CONSOLES_NAV_ITEM: NavItem = { id: "consoles", href: "/", label: "Consoles", icon: SquareTerminal, state: CONSOLES_LIST_STATE }

// GRS-022 — the mobile bottom tab bar is the SOLE mobile nav (the top-left
// hamburger is gone). HIG caps a tab bar at ~4–5 self-explanatory items, so we
// carry the 4 primary destinations and hand everything else to a "More" tab that
// opens the grouped overflow screen (/more). Chat + Todos are the
// day-to-day phone surfaces; Organization/Cron/Skills/Activity/
// Engines/Statistics/Settings live one tap deep under More. The bar is icon-only (see
// mobile-tab-bar.tsx).

// The "More" tab is not a NAV_ITEMS destination — it's the overflow entry point.
export const MORE_NAV_ITEM: NavItem = { id: "more", href: "/more", label: "More", icon: MoreHorizontal }

/** The places on the phone's bottom bar before More, which is always the last. */
export const BOTTOM_BAR_PLACES = 4

export interface Navigation {
  /** Every page, in the default order. */
  items: NavItem[]
  /** The desktop rail: every page and section. */
  sidebarItems: NavItem[]
  /** What the operator pinned to the phone's bottom bar. Past `BOTTOM_BAR_PLACES`, it shows on More. */
  pinnedItems: NavItem[]
  /** The phone's bottom bar. */
  mobileItems: NavItem[]
  /** The phone's More screen: everything not on the bar. */
  moreItems: NavItem[]
  /** The pages among `moreItems`, which the bar's More tab stands for. */
  overflowItems: NavItem[]
  overflowHrefs: string[]
}

/** The bar with no list of the operator's: Chat, Todos, then the calendar when it is on, else Notes when that is. */
function defaultBottomBar(notesEnabled: boolean, calendarEnabled: boolean): string[] {
  const third = calendarEnabled ? CALENDAR_NAV_ITEM.id : notesEnabled ? NOTES_NAV_ITEM.id : null
  return ["chat", "todos", ...(third ? [third] : [])]
}

/** The rail with no list: Consoles and then Calendar follow Chat, ahead of the other pages. */
function defaultRail(items: NavItem[]): NavItem[] {
  const [chat, ...pages] = items
  const calendar = pages.filter((item) => item.id === CALENDAR_NAV_ITEM.id)
  return [chat, CONSOLES_NAV_ITEM, ...calendar, ...pages.filter((item) => !calendar.includes(item))]
}

/** More with no list: Consoles first, Settings last. */
function defaultMore(items: NavItem[]): NavItem[] {
  const settings = items.filter((item) => item.id === "settings")
  return [CONSOLES_NAV_ITEM, ...items.filter((item) => !settings.includes(item)), ...settings]
}

export function navigationFor(notesEnabled: boolean, calendarEnabled = false, order: NavigationOrder = {}, apps: readonly NavItem[] = []): Navigation {
  const optional = [
    ...(calendarEnabled ? [CALENDAR_NAV_ITEM] : []),
    ...(notesEnabled ? [NOTES_NAV_ITEM] : []),
  ]
  const base = [...BASE_NAV_ITEMS.slice(0, 2), ...optional, ...BASE_NAV_ITEMS.slice(2)]
  // Apps follow the built-in destinations in their default order (the operator's lists place them, never the app);
  // contributed rows go last. The rail's order is the operator's mental model of their company, and a plugin does not
  // get to insert itself into the middle of it.
  const items = [...base, ...apps, ...contributedNavItems()]
  const pinnedItems = listedItems([...items, CONSOLES_NAV_ITEM], order.bottomBar ?? defaultBottomBar(notesEnabled, calendarEnabled))
  const onBar = pinnedItems.slice(0, BOTTOM_BAR_PLACES)
  const moreItems = mergeOrder(defaultMore(items).filter((item) => !onBar.includes(item)), order.more)
  const overflowItems = moreItems.filter((item) => item !== CONSOLES_NAV_ITEM)
  return {
    items,
    sidebarItems: mergeOrder(defaultRail(items), order.sidebar),
    pinnedItems,
    mobileItems: [...onBar, MORE_NAV_ITEM],
    moreItems,
    overflowItems,
    overflowHrefs: overflowItems.map((item) => item.href),
  }
}

// Safe defaults keep a newly installed or temporarily disabled feature out of
// every static consumer before the runtime feature query completes.
export const NAV_ITEMS = navigationFor(false).items
export const MOBILE_TAB_ITEMS = navigationFor(false).mobileItems

// Destinations that live INSIDE the More overflow screen (everything not a
// primary tab). Derived from NAV_ITEMS so the overflow order always mirrors
// the shared nav order — no second hardcoded list. These are the core-only
// defaults; a surface that must also show contributed rows (the More screen,
// the mobile tab bar) reads the live list through `useNavigation` instead.
export const OVERFLOW_ITEMS = navigationFor(false).overflowItems
export const OVERFLOW_HREFS = navigationFor(false).overflowHrefs
