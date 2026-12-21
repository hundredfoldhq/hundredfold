import { useCallback, useRef, type TouchEvent } from "react"
import { Button } from "@/components/ui/button"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { ChevronRight, Sun, Moon, Palette, type IconComponent } from "@/components/ui/icon"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { useTheme } from "@/routes/providers"
import { THEMES, type ThemeId } from "@/lib/themes"
import { isContributed, type NavItem } from "@/lib/nav"
import { useNavigation } from "@/lib/use-navigation"
import { cn } from "@/lib/utils"
import { useFeatures } from "@/hooks/use-features"
import { WorkspacesGroup } from "./workspaces-group"
// GRS-022, plan D12: the phone's "More" overflow. The 4th bottom-tab slot opens
// this grouped iOS-Settings-style sheet holding every destination that isn't on
// the bar, in the operator's order. Its address is /more (deep-linkable); it is drawn over the tab in
// front (components/shell/workspace-shell.tsx), never in its place, and a row
// opens or focuses its destination's tab. The mobile tab bar keeps its More icon
// lit while any of these children is open. Desktop reaches all of these from the
// NavRibbon rail.

// Every row leads with its glyph on a neutral tile, as the consoles list and the
// chat list draw theirs: colour stays for selection and state.
const ROW_TILE = "flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--fill-primary)] text-[var(--text-secondary)]"


function RowIcon({ Icon }: { Icon: IconComponent }) {
  return (
    <span className={ROW_TILE}>
      <Icon size={17} className="shrink-0" aria-hidden />
    </span>
  )
}

function LinkRow({ item, first }: { item: NavItem; first: boolean }) {
  const Icon = item.icon
  return (
    // In place of the sheet's own entry: the sheet closes as the tab opens, and Back does not reopen it.
    <Link
      to={item.href}
      state={item.state}
      replace
      className={cn(
        "flex min-h-[52px] flex-wrap items-center gap-3 py-1.5 px-3.5 text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-secondary)] active:bg-[var(--fill-secondary)] focus-visible:outline-offset-[-2px]",
        !first && "border-t border-[var(--separator)]",
      )}
    >
      <RowIcon Icon={Icon} />
      <span className="flex-1 text-[length:var(--text-body)] font-[var(--weight-medium)] tracking-[-0.01em]">
        {item.label}
      </span>
      <ChevronRight size={18} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden />
    </Link>
  )
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary">
      {children}
    </div>
  )
}

function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-2.5 pb-2 pt-4 text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">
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
function AppearanceRow({ first }: { first: boolean }) {
  const { theme, setTheme } = useTheme()
  return (
    <div className={cn("flex min-h-[52px] flex-wrap items-center gap-3 py-1.5 px-3.5", !first && "border-t border-[var(--separator)]")}>
      <span className={ROW_TILE}>
        <ThemeIcon theme={theme} />
      </span>
      <span className="flex-1 text-[length:var(--text-body)] font-[var(--weight-medium)] tracking-[-0.01em] text-[var(--text-primary)]">
        Appearance
      </span>
      <div className="flex items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--fill-tertiary)] p-0.5" role="group" aria-label="Appearance">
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
  // boot has to reach it.
  const { moreItems } = useNavigation(features?.notesEnabled === true, features?.calendarEnabled === true)
  // Settings sits with Appearance in the App group while it is last; ordered anywhere else, it stays where it was put.
  // A plugin's row, which trails any list, does not count.
  const last = moreItems.filter((item) => !isContributed(item)).at(-1)
  const settings = last?.id === "settings" ? last : null
  const links = moreItems.filter((item) => item !== settings)
  const close = useCloseSheet()
  const swipe = useSwipeDown(close)

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      {/* Plan D19: the box keeps its handle and title still and clips; the body scrolls. The 85dvh cap is the placement's. */}
      <DialogContent placement="sheet-bottom" className="gap-0 overflow-hidden px-0" data-more-sheet>
        <div data-more-sheet-swipe onTouchStart={swipe.onTouchStart} onTouchEnd={swipe.onTouchEnd} className="min-h-12 shrink-0 px-4 pb-2">
          <DialogTitle className="text-[length:var(--text-headline)]">More</DialogTitle>
        </div>
        <div data-more-sheet-body className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-2">
          {links.length > 0 && (
            <Card>
              {links.map((item, index) => (
                <LinkRow key={item.id} item={item} first={index === 0} />
              ))}
            </Card>
          )}

          <GroupLabel>App</GroupLabel>
          <Card>
            {settings && <LinkRow item={settings} first />}
            <AppearanceRow first={!settings} />
          </Card>

          <WorkspacesGroup />
        </div>
      </DialogContent>
    </Dialog>
  )
}
