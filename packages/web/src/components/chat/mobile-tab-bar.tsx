import { pageTransitions } from "@/lib/page-transitions"
import { Link, useLocation } from "react-router-dom"
import { isNavItemActive, isNavLinkActive, openTabFromLink, useNavSurface, useShowChatFromLink, type NavSurface } from "@/components/nav-surface"
import { useOpenTodosTab } from "@/components/chat/file-open-context"
import { CALENDAR_NAV_ITEM, MORE_NAV_ITEM } from "@/lib/nav"
import { useNavigation } from "@/lib/use-navigation"
import { cn } from "@/lib/utils"
import { useFeatures } from "@/hooks/use-features"
import { useCalendarWarmAfterLoad } from "@/hooks/use-calendar-warm"

// ---------------------------------------------------------------------------
// MobileTabBar — GRS-022. The SOLE mobile nav: an icon-only bottom tab bar
// carrying the primary destinations (Chat · Todos · Calendar or Notes · More). Mobile only
// (lg:hidden); the parent decides when to mount it. A solid panel bar (the
// surface) with a separator along its top edge.
//
// Icons-only (HIG icons-over-labels): the glyphs are self-explanatory, so the
// bar carries no text. The "you are here" cue is the active tab in the accent's
// soft foreground (the sanctioned exception to the desktop rail's "never
// --accent" rule, scoped to THIS component only). Every tab keeps an aria-label
// (no visible text ≠ no accessible name) and a ≥49px tap target so a label-free
// bar stays fully accessible and thumb-friendly.
//
// The More tab stays lit while the operator is on any of its overflow children
// (Org/Cron/Skills/Activity/Engines/Statistics/Settings), and while the chat route shows a
// More destination of its own (the consoles list), so the bar always shows
// where you are.
// ---------------------------------------------------------------------------

/** What the chat route shows at "/" that belongs to another tab: the consoles list is a More destination. */
export type MobileTabBarShowing = "consoles"

function isTabActive(href: string, pathname: string, overflowHrefs: string[], surface: NavSurface | null, showing: MobileTabBarShowing | undefined): boolean {
  if (showing === "consoles") return href === MORE_NAV_ITEM.href
  if (href === MORE_NAV_ITEM.href) {
    return (
      pathname === MORE_NAV_ITEM.href ||
      overflowHrefs.some((h) => isNavItemActive(h, pathname))
    )
  }
  return isNavLinkActive(href, pathname, surface)
}

/** `showing` names a More destination the chat route draws at its own address (the consoles list), which the path
 *  cannot tell apart from the chat list. */
export function MobileTabBar({ showing }: { showing?: MobileTabBarShowing } = {}) {
  const pathname = useLocation().pathname
  const surface = useNavSurface()
  const openTodosTab = useOpenTodosTab()
  const showChatFromLink = useShowChatFromLink()
  const { data: features } = useFeatures()
  const navigation = useNavigation(features?.notesEnabled === true, features?.calendarEnabled === true)
  useCalendarWarmAfterLoad(navigation.mobileItems.some((item) => item.href === CALENDAR_NAV_ITEM.href))

  return (
    <nav
      aria-label="Primary"
      className={cn(
        // To the card's edges in the desktop app's narrow window, to the screen's everywhere else (window-chrome.css).
        "fixed inset-x-[var(--window-card-inset)] bottom-[var(--window-card-inset)] z-40 rounded-b-[var(--window-card-radius)] lg:hidden",
        "flex items-stretch",
        // Named so a route change snapshots the bar on its own rather than
        // cross-fading the one surface that is on both sides of every tap.
        "[view-transition-name:hundredfold-tab-bar]",
        "border-t border-[var(--separator)] bg-surface",
        "py-1.5 pb-[max(var(--safe-bottom),6px)]",
      )}
    >
      {navigation.mobileItems.map((item) => {
        const isActive = isTabActive(item.href, pathname, navigation.overflowHrefs, surface, showing)
        const Icon = item.icon
        return (
          <Link
            key={item.href}
            to={item.to ?? item.href}
            viewTransition={pageTransitions()}
            aria-label={item.label}
            aria-current={isActive ? "page" : undefined}
            onClick={(event) => {
              if (item.href === "/todos") openTabFromLink(event, openTodosTab)
              if (item.href === "/") showChatFromLink(event)
              // HIG tab re-tap: tapping the already-active Chat tab scrolls the
              // chat list back to the top (the route is unchanged, so the Link is
              // otherwise a no-op). GRS-023.
              if (isActive && item.href === "/") {
                document
                  .querySelector<HTMLElement>("[data-chat-list-scroll]")
                  ?.scrollTo({ top: 0, behavior: "smooth" })
              }
            }}
            className={cn(
              // min-w-0 so flex-1 can shrink past the tap pill's own 3.5rem: at a
              // large browser text size four rem-wide pills outrun a phone
              // viewport and the last tab lands off-screen.
              "min-h-[49px] min-w-0 flex-1 flex items-center justify-center",
              "transition-colors",
              isActive
                ? "text-[var(--accent-soft-foreground)]"
                : "text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]",
            )}
          >
            <span className="flex h-9 w-14 max-w-full items-center justify-center rounded-full">
              <Icon size={25} className="shrink-0" />
            </span>
          </Link>
        )
      })}
    </nav>
  )
}
