import { pageTransitions } from "@/lib/page-transitions"
import { type ComponentType, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect } from "react"
import { Link, useLocation } from "react-router-dom"
import { Calendar, PanelLeft, Search, SquareTerminal } from "@/components/ui/icon"
import { useSettings } from "@/routes/settings-provider"
import { useNavigation } from "@/lib/use-navigation"
import { isNavLinkActive, openTabFromLink, useNavSurface, useShowChatFromLink } from "@/components/nav-surface"
import { useOpenTodosTab } from "@/components/chat/file-open-context"
import { cn } from "@/lib/utils"
import { useNavigationFeatures } from "@/hooks/use-navigation-features"
import { useCalendarWarmAfterLoad, warmCalendar } from "@/hooks/use-calendar-warm"
import { prefetchRoute } from "@/lib/route-prefetch"
import { currentWindowChromeKind, dragRegionProps } from "@/components/shell/window-chrome/window-chrome"
import { PRODUCT_NAME } from "@/lib/brand"
import { commandKeyLabel } from "@/lib/commands"
import { CHATS_SEARCH_SCOPE, useSearchOverlay } from "@/components/search-overlay-context"
import { PortalMark } from "@/components/brand-mark"
import { activateRailSection, CALENDAR_SECTION, CHATS_SECTION, CONSOLES_SECTION, NOTES_SECTION, isAppSection, useShellSection, type ShellSection } from "@/components/shell/shell-section"
import { CALENDAR_NAV_ITEM, CONSOLES_NAV_ITEM, NOTES_NAV_ITEM, switchedPages, type NavItem } from "@/lib/nav"
import { customAppDragId, matchCustomAppPath } from "@/apps/app-tabs"
import { routeTabFor } from "@/components/shell/tabs/route-location"
import { NotesSidebar } from "@/routes/notes/chunks"
import { CALENDAR_TAB_ID, NEW_CHAT_DRAG_TAB_ID } from "@/routes/chat/layout/core-tab-ids"
import { openTabDragProps } from "@/routes/chat/layout/pane-tab-dnd"

// ---------------------------------------------------------------------------
// Pill primitives
// ---------------------------------------------------------------------------
// A pill floats over the content beneath it (the chat's top scrim and thread),
// so it is drawn as an overlay: the solid overlay surface and its shadow, full
// radius, flipping with the theme.
const PILL_MATERIAL = "bg-overlay shadow-overlay"

// The cross-page pill system and the chat header pills share this primitive; the
// nav popover reuses the EXACT same material, only the radius differs.
export const PILL_CLASS = `pointer-events-auto inline-flex items-center gap-0.5 rounded-full p-1 ${PILL_MATERIAL}`

export function PillButton({
  onClick,
  title,
  ariaLabel,
  ariaExpanded,
  className,
  children,
}: {
  onClick?: () => void
  title?: string
  ariaLabel?: string
  ariaExpanded?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded}
      className={cn(
        // Mobile controls keep a 44px target; desktop retains its compact chrome.
        "inline-flex size-11 lg:size-8 shrink-0 items-center justify-center rounded-full transition-colors",
        "text-[var(--text-secondary)]",
        "hover:bg-[var(--fill-secondary)] hover:text-foreground",
        className,
      )}
    >
      {children}
    </button>
  )
}

// ---------------------------------------------------------------------------
// Nav primitives — shared by the popover (non-chat pages) AND the chat route's
// in-surface list⇄nav swap, so the nav links read identically everywhere.
// ---------------------------------------------------------------------------

export { isNavItemActive } from "@/components/nav-surface"

// ---------------------------------------------------------------------------
// NavRibbon — the chat route's permanent slim icon rail (~56px). Always mounted
// (desktop only). Icons-only at rest; the rail NEVER widens, so the chat list is
// never covered. Hovering/focusing a single icon springs ONLY that icon's label
// out as a small overlay pill to its right — a per-key "piano" reveal — while the
// icon itself lifts a touch (Dock-style). The top slot shows the Hundredfold logo at
// rest and cross-fades to the sidebar toggle on hover (ChatGPT-style). Active
// item = the neutral --fill-primary, NEVER --accent.
// ---------------------------------------------------------------------------

// The floating label that springs out beside a hovered/focused icon. It is the
// rail's tooltip, drawn with no script at all (the rail is in the always-loaded
// shell, where a positioned React Aria tooltip would not fit the initial
// budget): CSS hover and focus-within show it, `.rail-reveal` (globals.css)
// draws it as an overlay, and Escape hides it (see `useDismissLabelOnEscape`).
// The icon carries the real aria-label, so the pill is decorative (aria-hidden).
// Under reduced motion it fades only (no slide).
const RIBBON_LABEL_PILL =
  "rail-reveal whitespace-nowrap rounded-full " +
  "px-2.5 py-1 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)] " +
  "opacity-0 transition-[opacity,transform] duration-150 [transition-timing-function:var(--ease-snappy)] " +
  "motion-safe:-translate-x-1.5 group-hover/row:opacity-100 group-hover/row:translate-x-0 " +
  "group-focus-within/row:opacity-100 group-focus-within/row:translate-x-0 motion-reduce:transition-opacity"

/** A label that covers what the reader is looking at has to be dismissible
 *  without moving the pointer or the focus, so Escape hides the label of the
 *  row under the pointer or holding focus, and it comes back the next time the
 *  pointer or focus enters a row (so a row focused after its pointer-dismissed
 *  label shows its label again). Done on the element, not in state: nothing
 *  re-renders for it. */
function useDismissLabelOnEscape() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      for (const row of document.querySelectorAll<HTMLElement>("[data-rail-row]:is(:hover, :focus-within)")) {
        row.dataset.labelDismissed = ""
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [])
}

const restoreLabel = (event: { currentTarget: HTMLElement }) => {
  delete event.currentTarget.dataset.labelDismissed
}

/** What a row's press opens is fetched ahead: what the row says, or its route. */
function warmRow(href: string | undefined, warm: (() => void) | undefined): void {
  if (warm) warm()
  else if (href) prefetchRoute(href)
}

/** One ribbon entry — a fixed 44px icon square. It never resizes; the label is a
 *  floating pill that escapes to the right on hover/focus (the piano reveal), and
 *  the icon lifts/scales a touch like a pressed Dock key. */
function RibbonRow({
  Icon,
  label,
  hint,
  isActive,
  href,
  warm,
  to = href,
  state,
  onClick,
  dragTab,
}: {
  Icon: ComponentType<{ size?: number | string; className?: string }>
  label: string
  /** Shown after the label in the floating pill: the key that does the same thing. */
  hint?: string
  isActive?: boolean
  /** The route the row stands for. */
  href?: string
  /** Fetches ahead what a press opens, when the pointer or focus reaches the row: its route, unless the row says otherwise. */
  warm?: () => void
  /** Where the link goes, when that is not the route itself (the Todos tab opens through the chat route). */
  to?: string
  /** History state the link carries (the Consoles item asks the workspace for its section this way). */
  state?: unknown
  // Receives the click event so a link row can preventDefault a no-op
  // same-route navigation (used by the Chat icon to reveal the list instead).
  onClick?: (e: ReactMouseEvent) => void
  /** The tab dragging this row into the tab area opens (a page's, the Todos board's, a new chat's); none for a row that is no destination. */
  dragTab?: string
}) {
  const reach = (event: { currentTarget: HTMLElement }) => { restoreLabel(event); warmRow(href, warm) }
  const drag = dragTab ? openTabDragProps(dragTab) : null
  const cls = cn(
    "group/row relative flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-md)] transition-colors duration-150 [transition-timing-function:var(--ease-smooth)]",
    isActive
      ? "bg-[var(--fill-primary)] text-[var(--text-primary)]"
      : "text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)]",
  )
  const inner = (
    <>
      <span className="flex items-center justify-center transition-transform duration-150 [transition-timing-function:var(--ease-snappy)] motion-safe:group-hover/row:-translate-y-px motion-safe:group-hover/row:scale-110 motion-safe:group-active/row:scale-95 motion-reduce:transform-none">
        <Icon size={20} className="shrink-0" />
      </span>
      {/* Piano reveal — floats past the rail edge; flex-centers vertically so the
          inner pill is free to animate on the X axis. */}
      <span aria-hidden className="pointer-events-none absolute inset-y-0 left-full z-50 ml-2 flex items-center">
        <span className={RIBBON_LABEL_PILL}>
          {label}
          {hint ? <span className="ml-2 text-[var(--text-tertiary)]">{hint}</span> : null}
        </span>
      </span>
    </>
  )
  if (href) {
    return (
      <Link
        to={to ?? href} state={state} viewTransition={pageTransitions()}
        data-rail-row=""
        onClick={onClick}
        onPointerEnter={reach}
        onFocus={reach}
        onBlur={restoreLabel}
        aria-label={label}
        aria-current={isActive ? "page" : undefined}
        className={cls}
        {...drag}
      >
        {inner}
      </Link>
    )
  }
  return (
    <button type="button" data-rail-row="" onClick={onClick} onPointerEnter={reach} onFocus={reach} onBlur={restoreLabel} aria-label={label} aria-current={isActive ? "page" : undefined} className={cls} {...drag}>
      {inner}
    </button>
  )
}

/** The sidebar the rail's top toggle folds, and whether it is open: the chat list, or in the Consoles, Calendar or
 *  Notes section that section's own, which keeps its own fold. The toggle itself is the workspace's
 *  (`toggleWorkspaceSidebar`). */
function useSidebarToggle(shell: ShellSection | null, listOpen: boolean, onToggleList: (() => void) | undefined) {
  if (shell?.section === CONSOLES_SECTION) return { sidebarOpen: shell.consolesOpen !== false, toggleSidebar: onToggleList, sidebarName: "consoles" }
  if (shell?.section === CALENDAR_SECTION) return { sidebarOpen: shell.calendarOpen !== false, toggleSidebar: onToggleList, sidebarName: "calendar" }
  if (shell?.section === NOTES_SECTION) return { sidebarOpen: shell.notesOpen !== false, toggleSidebar: onToggleList, sidebarName: "notes" }
  if (shell && isAppSection(shell.section)) return { sidebarOpen: shell.appPanelOpen !== false, toggleSidebar: onToggleList, sidebarName: "app panel" }
  return { sidebarOpen: listOpen, toggleSidebar: onToggleList, sidebarName: "chats" }
}

/** The Consoles item. In the workspace it picks the Consoles section; a section has no address, so
 *  picking it moves no tab and no URL, and it is a button. Outside the workspace it goes there and asks for it. */
function ConsolesRailRow({ shell, chatsOpen, onToggle }: { shell: ShellSection | null; chatsOpen: boolean; onToggle?: () => void }) {
  if (shell) {
    return <RibbonRow Icon={SquareTerminal} label="Consoles" isActive={shell.section === CONSOLES_SECTION} onClick={() => activateRailSection(shell, CONSOLES_SECTION, chatsOpen, onToggle)} />
  }
  return <RibbonRow Icon={SquareTerminal} label="Consoles" href="/" state={{ section: CONSOLES_SECTION }} />
}

/** The Calendar item, a section as Consoles is: the workspace's sidebar changes, no tab or URL does. */
function CalendarRailRow({ shell, chatsOpen, onToggle }: { shell: ShellSection | null; chatsOpen: boolean; onToggle?: () => void }) {
  useCalendarWarmAfterLoad(true)
  if (shell) {
    return <RibbonRow warm={warmCalendar} Icon={Calendar} label="Calendar" isActive={shell.section === CALENDAR_SECTION} onClick={() => activateRailSection(shell, CALENDAR_SECTION, chatsOpen, onToggle)} dragTab={CALENDAR_TAB_ID} />
  }
  return <RibbonRow warm={() => { prefetchRoute("/"); warmCalendar() }} Icon={Calendar} label="Calendar" href="/" state={{ section: CALENDAR_SECTION }} />
}

/** The Notes item, a section as Calendar is: pressing it shows the note list in the sidebar, or folds it when it is
 *  showing. Dragged into the tab area it opens the Notes tab. */
function NotesRailRow({ shell, chatsOpen, onToggle }: { shell: ShellSection | null; chatsOpen: boolean; onToggle?: () => void }) {
  const { icon: Icon, label, href } = NOTES_NAV_ITEM
  if (shell) {
    return <RibbonRow warm={() => { prefetchRoute(href); void NotesSidebar.preload() }} Icon={Icon} label={label} isActive={shell.section === NOTES_SECTION} onClick={() => activateRailSection(shell, NOTES_SECTION, chatsOpen, onToggle)} dragTab={routeTabFor({ pathname: href, search: "" })?.tabId} />
  }
  return <RibbonRow warm={() => { prefetchRoute("/"); prefetchRoute(href) }} Icon={Icon} label={label} href="/" state={{ section: NOTES_SECTION }} />
}

/** The rail items that are sections of their own, by id. */
const SECTION_ROWS = new Map([
  [CONSOLES_NAV_ITEM.id, ConsolesRailRow],
  [CALENDAR_NAV_ITEM.id, CalendarRailRow],
  [NOTES_NAV_ITEM.id, NotesRailRow],
])

/** An app with a panel: a section as Calendar is. In the workspace pressing it opens the app's panel in the sidebar, or
 *  folds it when it is showing; dragging it into the tab area opens the app's full view. Outside the workspace it goes
 *  there and asks for its section. */
function AppRailRow({ item, shell, chatsOpen, onToggle }: { item: NavItem; shell: ShellSection | null; chatsOpen: boolean; onToggle?: () => void }) {
  const appId = item.app!.id
  if (shell) {
    return <RibbonRow Icon={item.icon} label={item.label} isActive={shell.section === item.id} onClick={() => activateRailSection(shell, item.id, chatsOpen, onToggle)} dragTab={customAppDragId(appId)} />
  }
  return <RibbonRow Icon={item.icon} label={item.label} href="/" state={{ section: item.id }} />
}

/** The palette's visible opener, at the head of the rail and on every route that has one. It only asks the shell
 *  to open the palette: nothing of the palette loads with the rail. While the chat list is showing (the Chats
 *  section, unfolded) it asks for the palette narrowed to chats (its `scope`, shown as a pill the operator can
 *  clear); anywhere else it searches everything, as the key does. */
function SearchRailRow({ listOpen }: { listOpen: boolean }) {
  const { openSearch } = useSearchOverlay()
  const shell = useShellSection()
  const scope = listOpen && shell?.section === CHATS_SECTION ? CHATS_SEARCH_SCOPE : undefined
  return (
    <RibbonRow
      Icon={Search}
      label="Search or run a command"
      hint={commandKeyLabel("quick-open")}
      onClick={() => openSearch({ mode: "quick", scope })}
    />
  )
}

/** The slim icon nav rail. On the chat route `listOpen` + `onToggleList` drive
 *  the chat-list fold (top slot = logo↔toggle morph). Mounted globally elsewhere
 *  with NEITHER prop — then the top slot is a brand mark linking home, with no
 *  fold/toggle (there is no list to fold). */
export function NavRibbon({
  listOpen = false,
  onToggleList,
}: {
  listOpen?: boolean
  onToggleList?: () => void
}) {
  const features = useNavigationFeatures()
  const calendarEnabled = features.calendarEnabled
  const navItems = useNavigation(features.notesEnabled, calendarEnabled, switchedPages(features)).sidebarItems
  const pathname = useLocation().pathname
  const surface = useNavSurface()
  const openTodosTab = useOpenTodosTab()
  const showChatFromLink = useShowChatFromLink()
  const { settings } = useSettings()
  // In the workspace the rail picks a section (plan D10); a page at its own address has none, and the path decides.
  const shell = useShellSection()
  /** What dragging a page's rail item into the tab area opens: Chats a new chat, an app another tab of it, any other the
   *  page's own tab. Only in the workspace, which is the only place with a tab area to drop in. */
  const dragTabOf = (href: string): string | undefined => {
    if (!shell) return undefined
    if (href === CHATS_SECTION) return NEW_CHAT_DRAG_TAB_ID
    const app = matchCustomAppPath(href)
    return app ? customAppDragId(app.ref.appId) : routeTabFor({ pathname: href, search: "" })?.tabId
  }
  useDismissLabelOnEscape()
  const portalName = settings.portalName ?? PRODUCT_NAME
  const { sidebarOpen, toggleSidebar, sidebarName } = useSidebarToggle(shell, listOpen, onToggleList)
  // The Chat icon. In the workspace it toggles like the other sidebar items: pressed while the chat list shows it
  // folds the list, otherwise it shows it. Outside the workspace, on the chat route ("/") with the list collapsed, a
  // plain click reveals the list instead of firing a dead same-route navigation; not on "/" the Link navigates as
  // before. Modified clicks (new tab/window) fall through to the Link untouched.
  const onChatIconClick = (e: ReactMouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    // In the workspace Chats is a section: it shows the chat list and moves no tab and no address.
    if (shell) {
      e.preventDefault()
      activateRailSection(shell, CHATS_SECTION, listOpen, onToggleList)
      return
    }
    showChatFromLink(e)
    if (e.defaultPrevented) return
    if (onToggleList && pathname === "/" && !listOpen) {
      e.preventDefault()
      onToggleList()
    }
  }
  return (
    // The placeholder reserves the rail width (w-14 = 56px) in the flex row; the
    // real rail floats above it so the per-icon label pills can escape to the
    // right (over the list / thread) without widening the rail or reflowing it.
    <div className="relative hidden h-full w-14 shrink-0 lg:block">
      {/* Named so a route change snapshots the rail apart from the page — globals.css. */}
      <nav aria-label="Primary"
        className="absolute inset-y-0 left-0 z-30 flex w-14 flex-col items-center gap-0.5 px-1.5 pb-2.5 pt-3.5 [view-transition-name:hundredfold-nav-rail]"
      >
        {/* Where the desktop shell has no OS title bar this is its top-left: empty space that moves the window, and on
            macOS the native window buttons sit over it (window-chrome.css pushes the rail's icons below them). */}
        {currentWindowChromeKind() !== null ? <div aria-hidden data-window-top-row="" {...dragRegionProps()} className="absolute inset-x-0 top-0 h-[var(--window-top-row-height)]" /> : null}
        {/* Top slot — a plain, button-sized Hundredfold brand mark that fills the rail
            top (no pill chrome). It morphs to the sidebar.left toggle
            while the pointer is anywhere over the LEFT region — the rail AND the
            chat-list column (ChatGPT-style, via group/sidebar on the region
            wrapper in chat/page.tsx) — or while the button is focused after a
            click; it reverts to the logo on mouse-leave. The thread/main content
            sits outside that group, so hovering it never triggers the morph.
            pt-3.5 centers the 44px button on the same y (~36px) as the thread's
            right actions pill, so rail-top and header read as one row. */}
        <div className="group/logo mb-1">
          {toggleSidebar ? (
            <button
              type="button"
              onClick={toggleSidebar}
              title={`${sidebarOpen ? "Hide" : "Show"} ${sidebarName}`}
              aria-label={`${sidebarOpen ? "Hide" : "Show"} ${sidebarName}`}
              aria-expanded={sidebarOpen}
              className="relative flex size-11 items-center justify-center rounded-[var(--radius-md)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)]"
            >
              {/* The brand mark, or the operator's own glyph. A glyph gets
                  full-strength brand color (NOT the button's --text-secondary)
                  and forced color-emoji presentation, so a custom monochrome or
                  letter mark reads crisp at rest in BOTH themes. */}
              <span
                aria-hidden
                className="absolute inset-0 flex items-center justify-center text-[26px] leading-none text-[var(--text-primary)] [font-variant-emoji:emoji] transition-opacity duration-150 group-hover/sidebar:opacity-0 group-focus-within/logo:opacity-0"
              >
                <PortalMark size={32} />
              </span>
              <PanelLeft
                size={22}
                className="opacity-0 transition-opacity duration-150 group-hover/sidebar:opacity-100 group-focus-within/logo:opacity-100"
              />
            </button>
          ) : (
            // Global (non-chat) rail: no list to fold, so the top slot is a plain
            // brand mark that links home. Same mark as the chat variant — no
            // toggle/morph.
            <Link
              to="/" viewTransition={pageTransitions()}
              onPointerEnter={() => prefetchRoute("/")}
              onFocus={() => prefetchRoute("/")}
              aria-label={portalName}
              title={portalName}
              className="relative flex size-11 items-center justify-center rounded-[var(--radius-md)] transition-colors hover:bg-[var(--fill-secondary)]"
            >
              <span
                aria-hidden
                className="flex items-center justify-center text-[26px] leading-none text-[var(--text-primary)] [font-variant-emoji:emoji]"
              >
                <PortalMark size={32} />
              </span>
            </Link>
          )}
        </div>

        {/* The items scroll where the window is too short for them all, under a top slot that stays. A scroller clips
            sideways too, so this one is as wide as a label pill needs and lets the pointer through beside the icons; its padding is the
            4px that the focus ring of the first and the last item takes. */}
        <div data-testid="rail-items" tabIndex={-1} className="pointer-events-none -ml-1.5 -mt-1 min-h-0 w-80 flex-1 self-start overflow-y-auto overscroll-contain py-1 pl-1.5 outline-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="pointer-events-auto flex w-11 flex-col gap-0.5">
            <SearchRailRow listOpen={listOpen} />

            {/* Nav icons — per-icon piano reveal, in the operator's order. Consoles, Calendar and Notes are sections,
                not pages (plan D10). */}
            {navItems.map((item) => {
              const SectionRow = SECTION_ROWS.get(item.id)
              if (SectionRow) return <SectionRow key={item.id} shell={shell} chatsOpen={listOpen} onToggle={onToggleList} />
              if (item.app?.hasPanel) return <AppRailRow key={item.id} item={item} shell={shell} chatsOpen={listOpen} onToggle={onToggleList} />
              // A page opens or focuses its tab where it was left. It is no section: the sidebar and the current
              // item stay as they are.
              return shell ? (
                <RibbonRow
                  key={item.id}
                  Icon={item.icon}
                  label={item.label}
                  href={item.href}
                  to={item.href === CHATS_SECTION ? item.href : shell.addressOf(item.href)}
                  isActive={shell.section === item.href}
                  onClick={item.href === CHATS_SECTION ? onChatIconClick : undefined}
                  dragTab={dragTabOf(item.href)}
                />
              ) : (
                <RibbonRow
                  key={item.id}
                  Icon={item.icon}
                  label={item.label}
                  href={item.href}
                  to={item.to}
                  isActive={isNavLinkActive(item.href, pathname, surface)}
                  onClick={item.href === "/" ? onChatIconClick : item.href === "/todos" ? (event) => openTabFromLink(event, openTodosTab) : undefined}
                />
              )
            })}
          </div>
        </div>
      </nav>
    </div>
  )
}
