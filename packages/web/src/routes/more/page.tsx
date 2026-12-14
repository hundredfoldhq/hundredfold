import { useCallback, useRef, type TouchEvent } from "react"
import { Button } from "@/components/ui/button"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { ChevronRight, Sun, Moon, Palette, SquareTerminal, type IconComponent } from "@/components/ui/icon"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { useTheme } from "@/routes/providers"
import { THEMES, type ThemeId } from "@/lib/themes"
import type { NavItem } from "@/lib/nav"
import { useNavigation } from "@/lib/use-navigation"
import { cn } from "@/lib/utils"
import { useFeatures } from "@/hooks/use-features"
import { WorkspacesGroup } from "./workspaces-group"
import { CONSOLES_LIST_STATE } from "@/components/consoles/use-phone-consoles"
// GRS-022, plan D12: the phone's "More" overflow. The 4th bottom-tab slot opens
// this grouped iOS-Settings-style sheet holding every destination that isn't a
// primary tab. Its address is /more (deep-linkable); it is drawn over the tab in
// front (components/shell/workspace-shell.tsx), never in its place, and a row
// opens or focuses its destination's tab. The mobile tab bar keeps its More icon
// lit while any of these children is open. Desktop reaches all of these from the
// NavRibbon rail.

// Per-row icon tint — a filled rounded square (iOS Settings vibe). Theme-aware
// via the shared system tokens; the accent square uses the on-accent contrast
// token for its glyph, the colored squares use white.
const TINT: Record<string, { bg: string; fg: string }> = {
  "/org": { bg: "var(--system-blue)", fg: "#fff" },
  "/cron": { bg: "var(--system-orange)", fg: "#fff" },
  "/skills": { bg: "var(--accent)", fg: "var(--accent-contrast)" },
  "/logs": { bg: "var(--system-green)", fg: "#fff" },
  "/limits": { bg: "var(--system-blue)", fg: "#fff" },
  "/auto-dispatch": { bg: "var(--system-orange)", fg: "#fff" },
  "/hooks": { bg: "var(--system-purple)", fg: "#fff" },
  "/settings": { bg: "var(--text-tertiary)", fg: "var(--bg-secondary)" },
  consoles: { bg: "var(--system-indigo)", fg: "#fff" },
}

/** The workspace's consoles list (plan D10): no route of its own, so the row goes to the workspace asking for it. */
const CONSOLES_ROW = { href: "/", label: "Consoles", icon: SquareTerminal, tint: "consoles", state: CONSOLES_LIST_STATE }

type RowItem = Pick<NavItem, "href" | "label" | "icon"> & { tint?: string; state?: unknown }

function RowIcon({ Icon, tintKey }: { Icon: IconComponent; tintKey: string }) {
  const tint = TINT[tintKey] ?? { bg: "var(--text-tertiary)", fg: "#fff" }
  return (
    <span
      className="flex size-[29px] shrink-0 items-center justify-center rounded-[8px]"
      style={{ background: tint.bg, color: tint.fg }}
    >
      <Icon size={17} className="shrink-0" aria-hidden />
    </span>
  )
}

function LinkRow({ item, first }: { item: RowItem; first: boolean }) {
  const Icon = item.icon
  return (
    // In place of the sheet's own entry: the sheet closes as the tab opens, and Back does not reopen it.
    <Link
      to={item.href}
      state={item.state}
      replace
      className={cn(
        "flex min-h-[52px] flex-wrap items-center gap-3 py-1.5 px-3.5 text-[var(--text-primary)] transition-colors active:bg-[var(--fill-secondary)]",
        !first && "border-t-[0.5px] border-[var(--separator)]",
      )}
    >
      <RowIcon Icon={Icon} tintKey={item.tint ?? item.href} />
      <span className="flex-1 text-[length:var(--text-body)] font-[var(--weight-medium)] tracking-[-0.01em]">
        {item.label}
      </span>
      <ChevronRight size={18} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden />
    </Link>
  )
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="glass-card overflow-hidden rounded-[var(--radius-lg)]">
      {children}
    </div>
  )
}

function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-2.5 pb-[7px] pt-4 text-[length:var(--text-caption1)] font-[var(--weight-bold)] uppercase tracking-[0.4px] text-[var(--text-quaternary)]">
      {children}
    </div>
  )
}

function ThemeIcon({ theme }: { theme: ThemeId }) {
  if (theme === "light") return <Sun size={17} aria-hidden />
  if (theme === "dark") return <Moon size={17} aria-hidden />
  return <Palette size={17} aria-hidden />
}

/** Appearance row — an inline Light/Dark/System segmented control wired to the
 *  live theme. Re-homes the theme cycle that used to live in the nav footer. */
function AppearanceRow() {
  const { theme, setTheme } = useTheme()
  return (
    <div className="flex min-h-[52px] flex-wrap items-center gap-3 py-1.5 border-t-[0.5px] border-[var(--separator)] px-3.5">
      <span
        className="flex size-[29px] shrink-0 items-center justify-center rounded-[8px]"
        style={{ background: "var(--text-tertiary)", color: "var(--bg-secondary)" }}
      >
        <ThemeIcon theme={theme} />
      </span>
      <span className="flex-1 text-[length:var(--text-body)] font-[var(--weight-medium)] tracking-[-0.01em] text-[var(--text-primary)]">
        Appearance
      </span>
      <div className="flex items-center gap-0.5 rounded-full bg-[var(--fill-tertiary)] p-0.5 shadow-[inset_0_0_0_1px_var(--glass-edge)]" role="group" aria-label="Appearance">
        {THEMES.map((t) => (
          <Button
            key={t.id}
            variant="ghost"
            size="sm"
            onClick={() => setTheme(t.id)}
            aria-pressed={theme === t.id}
            className="segment min-h-[40px] md:min-h-0 px-3 font-[var(--weight-semibold)]"
          >
            {t.label}
          </Button>
        ))}
      </div>
    </div>
  )
}

/** How far down a swipe from the sheet's top has to travel to close it, in px. */
const SWIPE_CLOSE_DISTANCE = 60

/** A downward swipe from the sheet's top closes it, as a phone's sheets do. */
function useSwipeDown(onClose: () => void) {
  const start = useRef<number | null>(null)
  return {
    onTouchStart: (event: TouchEvent) => { start.current = event.touches[0]?.clientY ?? null },
    onTouchEnd: (event: TouchEvent) => {
      const from = start.current
      start.current = null
      const to = event.changedTouches[0]?.clientY
      if (from !== null && to !== undefined && to - from >= SWIPE_CLOSE_DISTANCE) onClose()
    },
  }
}

/**
 * Closing the sheet goes back to the address it was opened over, the tab in front's: the entry behind it, or, for a
 * sheet opened straight from a link (nothing of the app behind it), the workspace's own address, which the
 * workspace moves on to the tab in front.
 */
function useCloseSheet() {
  const navigate = useNavigate()
  const location = useLocation()
  const openedFromLink = location.key === "default"
  return useCallback(() => {
    if (openedFromLink) void navigate("/", { replace: true })
    else void navigate(-1)
  }, [navigate, openedFromLink])
}

export default function MorePage() {
  const { data: features } = useFeatures()
  // Subscribed, not a module-time snapshot: this list is the phone's only route
  // to an overflow destination, so a sidebar.nav row from a plugin enabled after
  // boot has to reach it. Settings is held out for the App group below.
  const navigation = useNavigation(features?.notesEnabled === true)
  const overflowLinks = navigation.overflowItems.filter((item) => item.href !== "/settings")
  const settings = navigation.items.find((item) => item.href === "/settings")!
  const close = useCloseSheet()
  const swipe = useSwipeDown(close)

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      {/* Plan D19: the box keeps its handle and title still and clips; the body scrolls. The 85dvh cap is the placement's. */}
      <DialogContent placement="sheet-bottom" className="gap-0 overflow-hidden px-0" data-more-sheet>
        <div data-more-sheet-swipe onTouchStart={swipe.onTouchStart} onTouchEnd={swipe.onTouchEnd} className="shrink-0 px-4 pb-2">
          <DialogTitle className="text-[length:var(--text-headline)]">More</DialogTitle>
        </div>
        <div data-more-sheet-body className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-2">
          <Card>
            <LinkRow item={CONSOLES_ROW} first />
            {overflowLinks.map((item) => (
              <LinkRow key={item.href} item={item} first={false} />
            ))}
          </Card>

          <GroupLabel>App</GroupLabel>
          <Card>
            <LinkRow item={settings} first />
            <AppearanceRow />
          </Card>

          <WorkspacesGroup />
        </div>
      </DialogContent>
    </Dialog>
  )
}
