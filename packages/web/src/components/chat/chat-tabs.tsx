
import { useLayoutEffect, useState, type ReactNode } from 'react'
import { ChevronLeft, SquarePen } from '@/components/ui/icon'
import { type ChatTab } from '@/hooks/use-chat-tabs'
// Frosted pill primitives now live in the shared cross-page pill system.
import { PILL_CLASS, PillButton } from '@/components/pill-nav'
import { useTitleArrival } from './title-arrival'
import { useEndTabSwitchWhile } from './tab-switch-mark'
import { SessionTodoLinks } from '@/components/chat/inspector/session-todo-links'
import { SessionsButton } from '@/components/chat/inspector/sessions-button'
import { currentWindowChromeKind, dragRegionProps } from '@/components/shell/window-chrome/window-chrome'
import { cn } from '@/lib/utils'

export interface ChatHeaderPillsProps {
  /** Conversation title — slim inline title on desktop, centered on the mobile
   *  thread nav bar. */
  title?: string
  /** Who the chat runs as — a quiet line under the centred title on the mobile nav bar. */
  subtitle?: string
  /** Hide the thread chrome on mobile (e.g. over the chat-list view, which is the
   *  body and has its own header + the bottom tab bar). */
  hideOnMobile?: boolean

  /** Mobile-only: pop back from the thread to the chat list. */
  onBack?: () => void
  /** In-app way back for a thread opened FROM another session (open-thread
   *  drill-in): the parent's name + a handler that pops the history entry.
   *  Desktop renders it as a quiet chip before the title; mobile turns the
   *  nav-bar back control into `‹ Parent` (iOS previous-screen idiom). Absent
   *  for sidebar-opened sessions — the sidebar IS the navigation. */
  backTo?: { label: string; onClick: () => void }
  /** The chat in front, so the title can tell how it got there (a tab press swaps it silently). */
  chatId?: string | null
  /** Start a new chat (compose). */
  onNew: () => void
  /** Existing "more" (…) menu element, rendered as the last pill control. */
  moreMenu?: ReactNode
  /** Mobile: the labelled session tabs, in a row directly under the nav bar. */
  mobileWorkingSet?: ReactNode
  /** Mobile: the tab in front heads itself, so the nav bar stands down and the session tabs are all there is. */
  stripOnly?: boolean
  /** Hide the desktop-only title and actions when every grid pane owns chrome. */
  hideDesktop?: boolean

  /** Retained for callers; the in-header tab switcher UI was removed. */
  tabs?: ChatTab[]
  activeIndex?: number
  onSwitch?: (index: number) => void
  onClose?: (index: number) => void
}

// Split a leading "#NNNN - " id prefix off a session title so the desktop title
// can render the id quietly (--text-tertiary) ahead of the name. Titles without
// the prefix (e.g. employee chats) fall through unchanged.
export function splitTitleId(title?: string): { id?: string; rest: string } {
  if (!title) return { rest: "" }
  const m = title.match(/^(#\d+)\s*[-–—]\s*(.+)$/)
  return m ? { id: m[1], rest: m[2] } : { rest: title }
}

// The desktop half of the thread chrome: the slim inline title and the right
// actions pill. Its own component because at 2+ panes the whole half stands
// down (per-pane title bars own that job) — one `hideDesktop` decision at the
// call site instead of a guard on each block.
function DesktopThreadChrome({ title, chatId, backTo, onNew, moreMenu }: Pick<ChatHeaderPillsProps, 'title' | 'chatId' | 'backTo' | 'onNew' | 'moreMenu'>) {
  return (
    <>
    {/* DESKTOP — slim inline thread title (top-left, plain text, no pill).
        Understated by design: 15px subheadline, semibold, single line, ellipsis.
        h-10 + top-4 puts its vertical center on the same y as the right actions
        pill and the ribbon's logo/toggle slot — one clean horizontal row. A
        drill-in prepends the quiet back chip (skills/cron detail idiom). */}
    <div data-chat-desktop-title className="pointer-events-none absolute left-6 top-4 z-10 hidden h-10 max-w-[42vw] items-center gap-2.5 lg:flex xl:max-w-[48vw]">
      {backTo && (
        <button
          type="button"
          onClick={backTo.onClick}
          aria-label={`Back to ${backTo.label}`}
          className="pointer-events-auto inline-flex max-w-[160px] shrink-0 items-center gap-1 text-[length:var(--text-footnote)] font-medium text-[var(--text-tertiary)] transition-colors hover:text-[var(--text-secondary)]"
        >
          <ChevronLeft size={13} aria-hidden className="shrink-0" />
          <span className="truncate">{backTo.label}</span>
        </button>
      )}
      {title && (() => {
        const { id, rest } = splitTitleId(title)
        return (
          <span className="truncate text-[length:var(--text-subheadline)] font-[var(--weight-medium)] tracking-[-0.01em] text-[var(--text-primary)]">
            {id && <span className="font-[var(--weight-medium)] text-[var(--text-tertiary)]">{id} </span>}
            {rest}
          </span>
        )
      })()}
      {/* The session's Todos, main first (FR-054); the rest are a "+N" that opens the inspector at them. */}
      <SessionTodoLinks sessionId={chatId ?? null} shown={2} />
    </div>

    {/* DESKTOP — right actions pill: compose · sessions · more. */}
    <div data-chat-desktop-actions className="pointer-events-none absolute right-4 top-4 z-10 hidden lg:block">
      <div className={PILL_CLASS}>
        <PillButton onClick={onNew} title="New chat (N)" ariaLabel="New chat">
          <SquarePen size={18} />
        </PillButton>
        <SessionsButton chatId={chatId ?? null} />
        {moreMenu}
      </div>
    </div>
    </>
  )
}

type MobileNavBarProps = Pick<ChatHeaderPillsProps, 'subtitle' | 'chatId' | 'backTo' | 'onBack' | 'onNew' | 'moreMenu'> & { navTitle: string; titleEntering: boolean }

// The phone's nav row: back · centred title · compose · more.
/** The nav bar runs up beside the window controls, and moves the window as a title bar does, on Windows and Linux
 *  only: macOS keeps a row of its own for its buttons above the card (window-chrome.css). */
function besideWindowControls(): boolean {
  return currentWindowChromeKind() === 'custom-controls'
}

function MobileNavBar({ navTitle, titleEntering, subtitle, chatId, backTo, onBack, onNew, moreMenu }: MobileNavBarProps) {
  // Mobile nav bar: both side tracks are locked to the wider cluster, which is
  // what puts the middle track on the header's centre line. Callback refs keep
  // the observer attached across the back control's two shapes.
  const [backControl, setBackControl] = useState<HTMLElement | null>(null)
  const [actions, setActions] = useState<HTMLElement | null>(null)
  const [sideTrack, setSideTrack] = useState(0)

  useLayoutEffect(() => {
    if (!backControl || !actions) return
    // Both clusters are justify-self-aligned, so they stay content-sized and
    // reading them back can never feed a track's width into itself.
    const measure = () =>
      setSideTrack(Math.max(backControl.offsetWidth, actions.offsetWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(backControl)
    observer.observe(actions)
    return () => observer.disconnect()
  }, [backControl, actions])

  // Both side tracks lock to the WIDER cluster, so the title sits on the header's centre line instead of centred between
  // two asymmetric controls. A labelled back control mirrors its width onto the right, and the title truncates into what
  // is left rather than overlap. A narrow desktop window whose window controls take the bar's right end (window-chrome.css)
  // sizes each track to its own cluster instead (--nav-side-track), as the centre line is gone there and the title needs
  // the room.
  return (
    <div
      {...dragRegionProps(undefined, besideWindowControls())}
      className="relative grid h-12 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1 pl-1.5 pr-[calc(0.375rem+var(--window-cutout-clear,0px))]"
      style={{ gridTemplateColumns: `var(--nav-side-track, ${sideTrack}px) minmax(0,1fr) var(--nav-side-track, ${sideTrack}px)` }}
    >
      {/* Back control. A drill-in reads `‹ Parent` and returns to the
          parent thread (iOS previous-screen-title idiom); otherwise the
          bare chevron pops to the chat list (accessible name in
          aria-label, HIG icons-over-labels). */}
      {backTo ? (
        <button
          ref={setBackControl}
          onClick={backTo.onClick}
          aria-label={`Back to ${backTo.label}`}
          title={`Back to ${backTo.label}`}
          className="inline-flex h-11 max-w-[34vw] shrink-0 items-center justify-self-start gap-0.5 rounded-full pl-1 pr-2.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] active:bg-[var(--fill-secondary)]"
        >
          <ChevronLeft size={22} className="shrink-0" />
          <span className="truncate text-[length:var(--text-subheadline)] font-medium">{backTo.label}</span>
        </button>
      ) : (
        <button
          ref={setBackControl}
          onClick={onBack}
          aria-label="Back to chats"
          title="Back to chats"
          className="inline-flex size-11 shrink-0 items-center justify-center justify-self-start rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] active:bg-[var(--fill-secondary)]"
        >
          <ChevronLeft size={24} className="shrink-0" />
        </button>
      )}
      <div className="pointer-events-none flex min-w-0 flex-col items-center">
        <span
          data-title-enter={titleEntering || undefined}
          // A note whose own title is in view says it already (routes/notes/human/title-seen).
          className="max-w-full truncate text-center text-body font-[var(--weight-semibold)] text-[var(--text-primary)] [html[data-note-title-shown]_&]:invisible"
        >
          {navTitle}
        </span>
        {/* The employee, and the session's main Todo with a "+N" for the rest (FR-054), on one line. */}
        <div className="flex max-w-full min-w-0 items-center justify-center gap-1.5">
          {subtitle ? (
            <span
              data-chat-mobile-employee
              className="min-w-0 truncate text-center text-[length:var(--text-caption1)] leading-tight text-[var(--text-tertiary)]"
            >
              {subtitle}
            </span>
          ) : null}
          <SessionTodoLinks sessionId={chatId ?? null} size="sm" />
        </div>
      </div>
      <div ref={setActions} className="flex shrink-0 items-center justify-self-end">
        <PillButton onClick={onNew} title="New chat (N)" ariaLabel="New chat">
          <SquarePen size={18} />
        </PillButton>
        {moreMenu}
      </div>
    </div>
  )
}

/** The session tabs' row under the nav bar, or the header's only row (`top`), which keeps clear of a window's controls. */
function MobileSessionTabsRow({ top, children }: { top: boolean; children: ReactNode }) {
  return (
    <div data-mobile-session-tabs-row className={cn('flex h-[var(--mobile-session-tabs-height)] items-stretch', top && 'pr-[var(--window-cutout-clear,0px)]')}>
      {children}
    </div>
  )
}

// The chat thread chrome. The old left toggle pill is gone — the sidebar toggle
// now lives at the top of the nav ribbon, and the conversation title relocates to
// a slim inline title (desktop) / a centered nav-bar title (mobile thread). The
// right actions pill (compose · more) stays.
export function ChatHeaderPills({
  title,
  subtitle,
  chatId,
  hideOnMobile,
  onBack,
  backTo,
  onNew,
  moreMenu,
  mobileWorkingSet,
  stripOnly = false,
  hideDesktop,
}: ChatHeaderPillsProps) {
  // Only the centred nav-bar title animates its change: it swaps whole
  // conversations under a fixed-height bar — except a tab press, which moves
  // between chats already open and swaps them silently. The desktop title is
  // left as it was, and neither animates while the chat list stands in its place.
  const navTitle = title || 'Untitled'
  const titleEntering = useTitleArrival(navTitle, !hideOnMobile && !stripOnly, chatId)
  // The chat list in the thread's place ends a tab switch, so reopening that chat from it is an open.
  useEndTabSwitchWhile(Boolean(hideOnMobile))
  return (
    <>
      {!hideDesktop && <DesktopThreadChrome title={title} chatId={chatId} backTo={backTo} onNew={onNew} moreMenu={moreMenu} />}

      {/* MOBILE — thread nav bar: back · centered title · compose · more. Hidden
          over the list (the tab bar + list header own that screen). One panel
          surface carries both rows (the nav bar and the session tabs), with a
          separator along its bottom edge. */}
      {!hideOnMobile && (!stripOnly || mobileWorkingSet) && (
        <div
          data-chat-mobile-header
          className="absolute inset-x-0 top-0 z-10 border-b border-[var(--separator)] bg-surface lg:hidden"
          style={{ paddingTop: 'max(var(--safe-top), 0px)' }}
        >
          {!stripOnly && <MobileNavBar {...{ navTitle, titleEntering, subtitle, chatId, backTo, onBack, onNew, moreMenu }} />}
          {mobileWorkingSet ? <MobileSessionTabsRow top={stripOnly}>{mobileWorkingSet}</MobileSessionTabsRow> : null}
        </div>
      )}
    </>
  )
}
