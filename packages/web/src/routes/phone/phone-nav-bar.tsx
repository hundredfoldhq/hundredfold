import { useLayoutEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { SessionTodoLinks } from '@/components/chat/inspector/session-todo-links'
import { usePhoneScreen } from '@/components/phone-stack/phone-screen'
import { currentWindowChromeKind, dragRegionProps } from '@/components/shell/window-chrome/window-chrome'
import { useTitleArrival } from '@/components/chat/title-arrival'
import { ChevronLeft, SquarePen } from '@/components/ui/icon'
import { newChatTabId } from '@/routes/chat/layout/core-tab-ids'
import { cn } from '@/lib/utils'

/** The list a back goes to is drawn as a bare chevron; anything else is named. */
const LIST_TITLE = 'Chats'

function BackControl({ measure }: { measure: (element: HTMLElement | null) => void }) {
  const screen = usePhoneScreen()
  // The bottom screen has no back control; the track it would stand in stays, and holds the title centred.
  if (!screen || screen.depth === 0) return <span ref={measure} aria-hidden />
  const named = screen.backLabel !== LIST_TITLE && screen.backLabel !== ''
  // The list reads as it always has; anything else is named as its header names it.
  const label = named ? `Back to ${screen.backLabel}` : 'Back to chats'
  return (
    <button
      ref={measure}
      type="button"
      onClick={screen.back}
      aria-label={label}
      title={label}
      data-phone-back
      className={cn(
        'inline-flex h-11 shrink-0 items-center justify-self-start rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] active:bg-[var(--fill-secondary)]',
        named ? 'max-w-[34vw] gap-0.5 pl-1 pr-2.5' : 'w-11 justify-center',
      )}
    >
      <ChevronLeft size={named ? 22 : 24} className="shrink-0" />
      {named ? <span className="truncate text-[length:var(--text-subheadline)] font-medium">{screen.backLabel}</span> : null}
    </button>
  )
}

/** The compose button: a new chat, pushed. */
function ComposeButton() {
  const navigate = useNavigate()
  return (
    <button
      type="button"
      onClick={() => void navigate('/', { state: { screen: newChatTabId({ serial: 0, employee: null }) } })}
      aria-label="New chat"
      title="New chat (N)"
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] active:bg-[var(--fill-secondary)]"
    >
      <SquarePen size={18} />
    </button>
  )
}

/** The bar runs up beside the window controls, and moves the window as a title bar does, on Windows and Linux only:
 *  macOS keeps a row of its own for its buttons above the card (window-chrome.css). */
const besideWindowControls = (): boolean => currentWindowChromeKind() === 'custom-controls'

/** Both side tracks lock to the wider cluster, which is what puts the title on the header's centre line. */
function useSideTracks() {
  const [backControl, setBackControl] = useState<HTMLElement | null>(null)
  const [actions, setActions] = useState<HTMLElement | null>(null)
  const [sideTrack, setSideTrack] = useState(0)
  useLayoutEffect(() => {
    if (!backControl || !actions) return
    // Both clusters are content-sized, so reading them back never feeds a track's width into itself.
    const measure = () => setSideTrack(Math.max(backControl.offsetWidth, actions.offsetWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(backControl)
    observer.observe(actions)
    return () => observer.disconnect()
  }, [backControl, actions])
  return { setBackControl, setActions, sideTrack }
}

/**
 * A screen's one header: a back control, the title and its actions (specs/025-phone-screens/design.md, "A screen").
 * It floats over the top of the screen, which leaves room for it.
 */
export function PhoneNavBar({ title, subtitle, chatId = null, menu, compose = true }: {
  /** Null where the body below names itself and brings its own actions: the bar is then the back control. */
  title: string | null
  subtitle?: string
  /** The chat the screen shows, whose Todos are linked under the title. */
  chatId?: string | null
  menu?: ReactNode
  compose?: boolean
}) {
  const { setBackControl, setActions, sideTrack } = useSideTracks()
  const shown = title === '' ? 'Untitled' : title ?? ''
  const titleEntering = useTitleArrival(shown)
  return (
    <div
      data-chat-mobile-header
      data-phone-header
      className="absolute inset-x-0 top-0 z-10 border-b border-[var(--separator)] bg-surface"
      style={{ paddingTop: 'max(var(--safe-top), 0px)' }}
    >
      {/* A narrow desktop window whose window controls take the bar's right end sizes each track to its own cluster
          (--nav-side-track, window-chrome.css): there is no centre line there. */}
      <div
        {...dragRegionProps(undefined, besideWindowControls())}
        className="relative grid h-12 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1 pl-1.5 pr-[calc(0.375rem+var(--window-cutout-clear,0px))]"
        style={{ gridTemplateColumns: `var(--nav-side-track, ${sideTrack}px) minmax(0,1fr) var(--nav-side-track, ${sideTrack}px)` }}
      >
        <BackControl measure={setBackControl} />
        <div className="pointer-events-none flex min-w-0 flex-col items-center">
          {/* The screen's heading, which is where focus goes on a push. */}
          <span role="heading" aria-level={1} data-title-enter={titleEntering || undefined} className="max-w-full truncate text-center text-body font-[var(--weight-semibold)] text-[var(--text-primary)]">
            {shown}
          </span>
          {/* The employee, and the session's main Todo with a "+N" for the rest, on one line. */}
          <div className="pointer-events-auto flex max-w-full min-w-0 items-center justify-center gap-1.5">
            {subtitle ? (
              <span data-chat-mobile-employee className="min-w-0 truncate text-center text-[length:var(--text-caption1)] leading-tight text-[var(--text-tertiary)]">
                {subtitle}
              </span>
            ) : null}
            <SessionTodoLinks sessionId={chatId} size="sm" />
          </div>
        </div>
        <div ref={setActions} className="flex shrink-0 items-center justify-self-end">
          {compose ? <ComposeButton /> : null}
          {menu}
        </div>
      </div>
    </div>
  )
}

/* Each screen's root is a sheet (`data-shell="sheet"`), whose surface the page painted on a phone. It is the screen's
 * and not the stack's, so that a board, which drops the sheet, drops only its own. */

/** What a screen's body leaves clear for the header, and for the bottom bar on the bottom screen. */
export const UNDER_NAV_BAR = 'pt-[calc(var(--safe-top)+48px)]'
export const OVER_BOTTOM_BAR = 'pb-[calc(49px+max(var(--safe-bottom),6px))]'
