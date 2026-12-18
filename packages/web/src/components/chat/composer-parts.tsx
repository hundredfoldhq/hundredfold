import type { HTMLAttributes, ReactNode, RefObject } from 'react'
import { Clock, Send, X } from '@/components/ui/icon'
import { composerCardPresentation } from './chat-composer-presentation'

/* The parts of the app's one text input: the card it sits in, the field, the attach button and the Send
 * button. The chat composer and the Todo comment and reply boxes are built from these, so a change to how
 * the input looks lands here and in both places. The card's focus and streaming rings are `.composer-card*`
 * rules in globals.css. */

/** The field: the chat's type size and padding, borderless inside the card. The caller adds its row
 *  count, height cap and disabled state. */
export const COMPOSER_TEXTAREA_CLASS =
  'block w-full bg-transparent border-none outline-none resize-none overflow-y-auto text-[var(--text-primary)] text-[length:var(--text-subheadline)] leading-6 min-h-6 px-1 pt-1 pb-2 m-0'

/** The toolbar's row: attach, whatever the caller puts in the middle, then Send. */
export const COMPOSER_TOOLBAR_CLASS = '@container/composer flex items-center gap-[var(--space-2)]'

export const COMPOSER_ATTACH_BUTTON_CLASS =
  'size-11 md:size-9 shrink-0 rounded-full flex items-center justify-center bg-transparent border-none cursor-pointer text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] transition-colors focus-outline outline-none'

/** The round Send button's size, and the fills for its two resting states (the chat adds its own for
 *  queue, interrupt and stop). */
export const COMPOSER_SEND_BASE_CLASS =
  'relative size-11 md:size-[38px] rounded-full border-none flex items-center justify-center shrink-0 transition-[background-color,color,opacity,box-shadow] duration-200 ease-in-out'
export const COMPOSER_SEND_READY_CLASS = 'bg-[var(--accent)] text-[var(--accent-contrast)] cursor-pointer'
export const COMPOSER_SEND_IDLE_CLASS = 'bg-[var(--fill-tertiary)] text-[var(--text-quaternary)] cursor-default'

export const COMPOSER_PLUS_GLYPH = (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M12 5v14M5 12h14" />
  </svg>
)

/** The Send arrow at a size: a stroked shaft and head, the same drawing wherever Send's arrow appears. */
export function SendArrow({ size = 18, strokeWidth = 2.4 }: { size?: number; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden data-icon="SendArrow">
      <line x1="12" y1="19" x2="12" y2="5" />
      <polyline points="5 12 12 5 19 12" />
    </svg>
  )
}

export const COMPOSER_SEND_ARROW = <SendArrow />

/** Interrupt and send: the send plane with a cross badge, "cancel the running reply, then send". The button's glyph and the delivery list's
 *  Send now row draw it the same. */
export function InterruptGlyph({ size = 22 }: { size?: number }) {
  return (
    <span className="relative flex">
      <Send size={size} aria-hidden />
      <span className="absolute -bottom-1 -right-1.5 flex h-[14px] w-[14px] items-center justify-center rounded-full bg-[var(--danger)] text-[var(--danger-foreground)]">
        <X size={11} aria-hidden />
      </span>
    </span>
  )
}

/** Send later: the Send arrow with a small clock badge ("an arrow that goes out at a set time"), so it reads as Send, not as the clock that
 *  Queue used to share. The one glyph for the control wherever it appears (the touch segment, the pointer segment). `on` is whether the
 *  segment under it is filled with the accent (the badge is cut out of the arrow in that fill). */
export function SendLaterGlyph({ size = 20, on = true }: { size?: number; on?: boolean }) {
  // The arrow is the Send arrow, drawn up and to the left; the clock sits low and to the right, on a disc in the segment's own fill so
  // it reads as a clock and the two stay apart.
  const badge = Math.round(size * 0.65)
  return (
    <span className="relative inline-block" style={{ width: size, height: size }} data-glyph="send-later">
      <span className="absolute left-0 top-0 flex" style={{ marginLeft: -1, marginTop: -1 }}>
        <SendArrow size={Math.round(size * 0.9)} strokeWidth={2.6} />
      </span>
      <span
        className={`absolute -bottom-[3px] -right-[4px] flex items-center justify-center rounded-full ${on ? 'bg-[var(--accent)]' : 'bg-[var(--fill-tertiary)]'}`}
        style={{ width: badge, height: badge }}
      >
        <Clock size={badge} aria-hidden />
      </span>
    </span>
  )
}

/** What inside the card keeps its own presses: controls, an open picker's list, and anything marked `data-composer-keep`
 *  (text a person may want to select). */
const COMPOSER_OWN_PRESS = 'button, a[href], input, select, textarea, label, [role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [data-composer-keep]'

interface ComposerCardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className'> {
  /** The focused composer. A pane that is not focused keeps a quiet, edged well. */
  active?: boolean
  /** A turn is running: the card takes the streaming ring. */
  loading?: boolean
  disabled?: boolean
  /** The field a press on the card, away from a control, puts the caret in. */
  textareaRef: RefObject<HTMLTextAreaElement | null>
  children: ReactNode
}

/** The card: soft fill and shadow, no hairline at rest, an accent ring while it holds focus. A press
 *  anywhere on it that is not on a control (see COMPOSER_OWN_PRESS) lands the caret in the field. */
export function ComposerCard({ active = true, loading = false, disabled = false, textareaRef, children, onPointerDown, ...rest }: ComposerCardProps) {
  const presentation = composerCardPresentation(active, loading)
  return (
    <div
      {...rest}
      className={presentation.className}
      style={presentation.style}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        if (disabled || event.defaultPrevented) return
        // A press on a control, a picker's list or text marked to be selected is that thing's own: cancelling its
        // pointerdown would suppress the mousedown the pickers choose on, and would pull focus off Remove or Cancel.
        if (event.target instanceof Element && event.target.closest(COMPOSER_OWN_PRESS)) return
        event.preventDefault() // don't steal or blur an existing selection
        textareaRef.current?.focus()
      }}
    >
      {children}
    </div>
  )
}

export function ComposerAttachButton({ onClick, label = 'Attach file', testId }: { onClick: () => void; label?: string; testId?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid={testId}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
      className={COMPOSER_ATTACH_BUTTON_CLASS}
    >
      {COMPOSER_PLUS_GLYPH}
    </button>
  )
}

/** Send, for a composer with nothing to queue, interrupt or schedule: the arrow, muted and inert until there is something to send. */
export function ComposerSendButton({ canSend, onSend, testId }: { canSend: boolean; onSend: () => void; testId?: string }) {
  return (
    <button
      type="button"
      aria-label="Send"
      title="Send"
      data-testid={testId}
      data-send-mode={canSend ? 'send' : 'idle'}
      disabled={!canSend}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onSend}
      className={`${COMPOSER_SEND_BASE_CLASS} ${canSend ? COMPOSER_SEND_READY_CLASS : COMPOSER_SEND_IDLE_CLASS} focus-outline outline-none`}
    >
      {COMPOSER_SEND_ARROW}
    </button>
  )
}
