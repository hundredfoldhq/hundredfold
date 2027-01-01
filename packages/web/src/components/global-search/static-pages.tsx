import {
  MessageSquare, Users, ListChecks, Clock,
  Activity, ChartBar, Zap, Settings, Gauge, NotebookPen, Rocket, Workflow, Calendar, Layers3, Brain,
} from "@/components/ui/icon"
import type { SwitchedPages } from "@/lib/nav"
import { TODOS_TAB_HREF } from "@/lib/todos-tab-entry"

// Every top-level destination, so the command palette can reach anything the
// mobile tab bar / More overflow reaches (kept in step with lib/nav NAV_ITEMS).
// The overlay itself searches pages through the gateway now; this list is what
// the navigation suites hold the palette's reach against.
const BASE_STATIC_PAGES = [
  { id: "page-chat", label: "Chat", icon: MessageSquare, href: "/" },
  { id: "page-todos", label: "Todos", icon: ListChecks, href: TODOS_TAB_HREF },
  { id: "page-org", label: "Organization", icon: Users, href: "/org" },
  { id: "page-cron", label: "Cron", icon: Clock, href: "/cron" },
  { id: "page-limits", label: "Engines", icon: Gauge, href: "/limits" },
  { id: "page-statistics", label: "Statistics", icon: ChartBar, href: "/statistics" },
  { id: "page-auto-dispatch", label: "Auto-Dispatch", icon: Rocket, href: "/auto-dispatch" },
  { id: "page-hooks", label: "Hooks", icon: Workflow, href: "/hooks" },
  { id: "page-logs", label: "Activity", icon: Activity, href: "/logs" },
  { id: "page-skills", label: "Skills", icon: Zap, href: "/skills" },
  { id: "page-settings", label: "Settings", icon: Settings, href: "/settings" },
]

export function staticPagesFor(notesEnabled: boolean, calendarEnabled = false, switched: SwitchedPages = {}) {
  const optional = [
    ...(calendarEnabled ? [{ id: "page-calendar", label: "Calendar", icon: Calendar, href: "/calendar" }] : []),
    ...(notesEnabled ? [{ id: "page-notes", label: "Notes", icon: NotebookPen, href: "/notes" }] : []),
  ]
  const pages = [...BASE_STATIC_PAGES.slice(0, 2), ...optional, ...BASE_STATIC_PAGES.slice(2)]
  const after = (id: string, page: (typeof pages)[number]) => pages.splice(pages.findIndex((listed) => listed.id === id) + 1, 0, page)
  if (switched.memory) after("page-limits", { id: "page-memory", label: "Memory", icon: Brain, href: "/memory" })
  if (switched.work) after("page-auto-dispatch", { id: "page-work", label: "Work", icon: Layers3, href: "/work" })
  return pages
}

export const STATIC_PAGES = staticPagesFor(false)

/** Where a palette result goes: the gateway lists the Todos page at its old address, which would reset the
 *  tab to the default board on the way, so it goes straight to the tab; every other result is its own address. */
export function searchDestination(href: string): string {
  return href === "/todos" ? TODOS_TAB_HREF : href
}

/** Opens a palette result. Inside the chat page the Todos tab opens in place, since a navigation to its route
 *  would add a history entry that changes nothing; every other result is navigated to. */
export function openSearchResult(href: string, { openTodosTab, navigate }: { openTodosTab: (() => void) | null; navigate: (to: string) => void }): void {
  const destination = searchDestination(href)
  if (destination === TODOS_TAB_HREF && openTodosTab) openTodosTab()
  else navigate(destination)
}
