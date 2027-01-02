import { ChevronLeft, SquarePen } from '@/components/ui/icon'
// Frosted pill primitives now live in the shared cross-page pill system.
import { PILL_CLASS, PillButton } from '@/components/pill-nav'
import { SessionTodoLinks } from '@/components/chat/inspector/session-todo-links'
import { SessionsButton } from '@/components/chat/inspector/sessions-button'
import type { ReactNode } from 'react'

export interface ChatHeaderPillsProps {
  /** Conversation title — slim, inline. */
  title?: string
  /** In-app way back for a thread opened FROM another session (open-thread
   *  drill-in): the parent's name + a handler that pops the history entry, a
   *  quiet chip before the title. Absent for sidebar-opened sessions — the
   *  sidebar IS the navigation. */
  backTo?: { label: string; onClick: () => void }
  /** The chat in front, whose Todos and sessions the header carries. */
  chatId?: string | null
  /** Start a new chat (compose). */
  onNew: () => void
  /** Existing "more" (…) menu element, rendered as the last pill control. */
  moreMenu?: ReactNode
  /** Hide the title and actions when every grid pane owns chrome. */
  hideDesktop?: boolean
}

// Split a leading "#NNNN - " id prefix off a session title so the desktop title
// can render the id quietly (--text-tertiary) ahead of the name. Titles without
// the prefix (e.g. employee chats) fall through unchanged.
export function splitTitleId(title?: string): { id?: string; rest: string } {
  if (!title) return { rest: "" }
  const m = title.match(/^(#\d+)\s*[-–—]\s*(.+)$/)
  return m ? { id: m[1], rest: m[2] } : { rest: title }
}

// The slim inline title and the right actions pill. Its own component because at 2+ panes the whole of it stands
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

// The chat thread chrome on the desktop; a phone's screens bring their own header (routes/phone/phone-nav-bar.tsx).
// The old left toggle pill is gone — the sidebar toggle now lives at the top of the nav ribbon, and the conversation
// title relocates to a slim inline title. The right actions pill (compose · more) stays.
export function ChatHeaderPills({ title, chatId, backTo, onNew, moreMenu, hideDesktop }: ChatHeaderPillsProps) {
  return hideDesktop ? null : <DesktopThreadChrome title={title} chatId={chatId} backTo={backTo} onNew={onNew} moreMenu={moreMenu} />
}
