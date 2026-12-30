import { lazy, Suspense } from "react"
import { useInRouterContext, useLocation, useNavigate } from "react-router-dom"
import { useOpenTodosTab } from "@/components/chat/file-open-context"
import { useFeatures } from "@/hooks/use-features"
import { openSearchResult } from "@/components/global-search/static-pages"
import { LoadBoundary } from "@/components/ui/lazy-overlay"
import { closeShortcutOverlay, toggleShortcutOverlay, useShortcutOverlayOpen } from "@/lib/shortcut-overlay-store"
import { useAvailableCommands, useRegisterCommands } from "@/lib/commands"
import { useShellSection } from "@/components/shell/shell-section"
import { useSearchOverlay } from "./search-overlay-context"

// The card is its own chunk: it is read only when asked for.
const ShortcutOverlay = lazy(() => import("@/components/chat/shortcut-overlay").then(m => ({ default: m.ShortcutOverlay })))

/**
 * The commands that belong to the app shell, not to a page: the palette's two doors, the shortcut card,
 * reload, and the two places any page can send you (Settings, Todos). Page-owned commands are registered by
 * their page; the registration mounted last wins an id, so a page may refine one of these.
 */
export function AppCommands() {
  // Unit-rendered shells have no router: they get the commands that need none.
  const routed = useInRouterContext()
  return (
    <>
      <ShellCommands />
      {routed && <RoutedCommands />}
    </>
  )
}

function ShellCommands() {
  const { isOpen, openSearch, closeSearch } = useSearchOverlay()
  const overlayOpen = useShortcutOverlayOpen()
  const commands = useAvailableCommands()
  useRegisterCommands({
    'show-commands': { run: () => openSearch({ mode: "commands" }) },
    // Quick open toggles, as the old Mod+K did: the key that opened the palette closes it.
    'quick-open': { run: () => { if (isOpen) closeSearch(); else openSearch({ mode: "quick" }) } },
    'keyboard-shortcuts': { run: toggleShortcutOverlay },
    'close-overlay': { run: closeShortcutOverlay, enabled: overlayOpen },
    'reload-window': { run: () => window.location.reload() },
  })
  if (!overlayOpen) return null
  return (
    <LoadBoundary what="The keyboard shortcuts card" onFailed={closeShortcutOverlay}>
      <Suspense fallback={null}><ShortcutOverlay commands={commands} onClose={closeShortcutOverlay} /></Suspense>
    </LoadBoundary>
  )
}

const STATISTICS_PATH = "/statistics"

/** Where a Statistics command goes: the page as it stands at `address` (its open tab's, or the plain path), with that range
 *  (the default, 30 days, is left out). Only the range changes: the bucket, filters, split and legend are kept. */
function statisticsAddress(address: string, range: "7d" | "30d" | "90d" | null): string {
  const params = new URLSearchParams(address.split("?")[1] ?? "")
  if (range) {
    params.delete("from")
    params.delete("to")
    if (range === "30d") params.delete("range")
    else params.set("range", range)
  }
  const query = params.toString()
  return query ? `${STATISTICS_PATH}?${query}` : STATISTICS_PATH
}

function RoutedCommands() {
  const navigate = useNavigate()
  const location = useLocation()
  const openTodosTab = useOpenTodosTab()
  const shell = useShellSection()
  const memory = useFeatures().data?.memoryEnabled === true
  const openStatistics = (range: "7d" | "30d" | "90d" | null) => {
    const here = location.pathname === STATISTICS_PATH
    void navigate(statisticsAddress(here ? location.pathname + location.search : (shell?.addressOf(STATISTICS_PATH) ?? STATISTICS_PATH), range))
  }
  useRegisterCommands({
    'open-settings': { run: () => openSearchResult("/settings", { openTodosTab, navigate }) },
    // In the chat page the Todos tab opens in place; elsewhere it is the page.
    'open-todos': { run: () => openSearchResult("/todos", { openTodosTab, navigate }) },
    'open-statistics': { run: () => openStatistics(null) },
    'statistics-7d': { run: () => openStatistics("7d") },
    'statistics-30d': { run: () => openStatistics("30d") },
    'statistics-90d': { run: () => openStatistics("90d") },
    // Only where memory is on: the page is not there otherwise.
    ...(memory ? { 'open-memory': { run: () => openSearchResult("/memory", { openTodosTab, navigate }) } } : {}),
  })
  return null
}
