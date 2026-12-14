import { CircleAlert, Clock3, Pin } from '@/components/ui/icon'
import { TERMINAL_AVATAR } from '@/components/ui/employee-avatar'
import { emojiForName } from '@/lib/emoji-pool'
import { tabIcon } from '@/components/shell/tabs/registry'
import { tabIconComponent } from './tab-icons'
import type { TabStatus } from './tab-status'

/**
 * The pieces a tab is drawn from (T503, T506), shared by every strip that draws the tab item, the phone's
 * included: the lead glyph (a chat's employee, a console's terminal, any other kind's icon) with the
 * running ring around it, and the marks after the title (failed, waiting, queued, unread). The tab's
 * accessible name says every one of these in words (tab-status.ts tabAccessibleName), so the marks
 * themselves are hidden from assistive tech and carry a tooltip for the pointer.
 */

/** The spinning ring that says a chat or console is working: an arc of the accent over a faint track. */
function RunRing() {
  return (
    <span
      aria-hidden
      data-tab-run-ring
      className="pointer-events-none absolute -inset-[3px] rounded-full border-2 border-[color-mix(in_oklab,var(--accent)_22%,transparent)] border-t-[var(--accent)] animate-spin [animation-duration:1s] motion-reduce:animate-none"
    />
  )
}

export interface TabLeadProps {
  /** The tab, whose glyph is the one the registry gives its kind. */
  tabId: string
  /** A chat's employee: drawn as their emoji in a disc, as the sidebar draws them. */
  employee?: string
  running?: boolean
  active: boolean
  /** Whether this strip's pane has focus: the shown tab's glyph then takes the accent. */
  focused?: boolean
}

/** The glyph before a tab's title, with the running ring around it while it works. */
export function TabLead({ tabId, employee, running = false, active, focused = false }: TabLeadProps) {
  const tone = active && focused ? 'text-[var(--accent-soft-foreground)]' : active ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
  if (tabIcon(tabId) === 'chat') {
    return (
      <span aria-hidden data-tab-lead="chat" className={`relative grid size-5 shrink-0 place-items-center rounded-full ${active ? 'bg-[var(--surface-secondary)]' : 'bg-[var(--default)]'}`}>
        <span className="text-[12px] leading-none">{employee === TERMINAL_AVATAR ? '\u{1F5A5}️' : emojiForName(employee ?? 'chat')}</span>
        {running ? <RunRing /> : null}
      </span>
    )
  }
  const Icon = tabIconComponent(tabId)
  return (
    <span aria-hidden data-tab-lead={tabIcon(tabId)} className={`relative grid size-5 shrink-0 place-items-center rounded-full ${tone}`}>
      <Icon size={15} />
      {running ? <RunRing /> : null}
    </span>
  )
}

/** "99+" past two digits, so a badge never widens the tab further. */
function countText(count: number): string {
  return count > 99 ? '99+' : String(count)
}

/**
 * The marks after a tab's title: failed (an alert glyph in the danger ink), waiting (a clock in the
 * warning ink), queued (a neutral chip with the count) and unread (the accent badge with the count).
 * Running has no mark here: it is the ring on the lead glyph.
 */
export function TabStatusMarks({ status }: { status: TabStatus }) {
  return (
    <>
      {status.activity === 'failed' ? (
        <span aria-hidden data-tab-state="failed" title="Failed" className="grid shrink-0 place-items-center text-[var(--danger-soft-foreground)]">
          <CircleAlert size={14} />
        </span>
      ) : null}
      {status.activity === 'waiting' ? (
        <span aria-hidden data-tab-state="waiting" title="Waiting on a usage limit" className="grid shrink-0 place-items-center text-[var(--warning-soft-foreground)]">
          <Clock3 size={14} />
        </span>
      ) : null}
      {status.queued > 0 ? (
        <span aria-hidden data-tab-state="queued" title={`${status.queued} queued`} className="inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-full bg-[var(--fill-secondary)] pl-1 pr-1.5 text-[11px] font-semibold tabular-nums leading-none text-[var(--text-secondary)]">
          <Clock3 size={10} />
          {countText(status.queued)}
        </span>
      ) : null}
      {status.unread > 0 ? (
        <span aria-hidden data-tab-state="unread" title={`${status.unread} unread`} className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] px-[5px] text-[11px] font-semibold tabular-nums leading-none text-[var(--accent-foreground)]">
          {countText(status.unread)}
        </span>
      ) : null}
    </>
  )
}

/** The small pin a pinned tab carries at its glyph's corner (the mock-ups' pin mark). */
export function TabPinMark() {
  return (
    <span aria-hidden data-tab-pin-mark className="pointer-events-none absolute bottom-[3px] left-[22px] text-[var(--text-secondary)]">
      <Pin size={9} className="fill-current" />
    </span>
  )
}
