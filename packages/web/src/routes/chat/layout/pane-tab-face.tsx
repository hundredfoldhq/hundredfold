import { splitTitleId } from '@/components/chat/chat-tabs'
import { CircleAlert, Clock3, Pin, Waveform } from '@/components/ui/icon'
import { TERMINAL_AVATAR } from '@/components/ui/employee-avatar'
import { useAgentEmoji } from '@/components/ui/agent-emoji'
import { tabIcon } from '@/components/shell/tabs/registry'
import { TabRenameInput } from './tab-rename'
import { PaneKindTabLabel } from './pane-kind-tab-label'
import { tabIconComponent } from './tab-icons'
import { NOTE_ICONS } from '@/routes/notes/note-icon'
import type { NoteLook } from '@/routes/notes/note-address'
import { QUIET_TAB_STATUS, type TabStatus } from './tab-status'
import type { PaneTabItem } from './pane-tab-strip'

/**
 * The one tab face: what a tab says and shows wherever a strip draws it (the desktop pane's strip, the phone's,
 * and the lead of a tab's hover preview). A chat is its employee's emoji (a console's screen) with the running
 * ring around it while it works, its title with a "#12" id set apart, and the marks after it: failed, waiting,
 * queued and unread (tab-status.ts). Another kind is its glyph and title (pane-kind-tab-label.tsx). The tab's
 * accessible name says every state in words (`nameSuffix`, read with the title), so the marks are hidden from
 * assistive tech and carry a tooltip for the pointer.
 */

export interface PaneTabRename {
  onCommit: (title: string, byBlur: boolean) => void
  onCancel: (byBlur: boolean) => void
}

/** The spinning ring that says a chat or console is working: an arc of the accent over a faint track. */
function RunRing() {
  return (
    <span
      aria-hidden
      data-tab-run-ring
      className="pointer-events-none absolute -inset-[3px] animate-spin rounded-full border-2 border-[color-mix(in_oklab,var(--accent)_22%,transparent)] border-t-[var(--accent)] [animation-duration:1s] motion-reduce:animate-none"
    />
  )
}

function useChatEmoji(employee: string | undefined): string {
  const emojiFor = useAgentEmoji()
  return employee === TERMINAL_AVATAR ? '\u{1F5A5}️' : emojiFor(employee ?? 'chat')
}

/** A disc's ink: the accent on the shown tab of the focused strip, full ink on a shown one, quieter behind. */
function leadTone(active: boolean, focused: boolean): string {
  if (active && focused) return 'text-[var(--accent-soft-foreground)]'
  return active ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
}

export interface TabLeadProps {
  tabId: string
  /** A chat's employee, drawn as their emoji in a disc as the sidebar draws them. */
  employee?: string
  running?: boolean
  active: boolean
  focused?: boolean
  /** On a mouse, an idle chat's emoji takes no room until the tab is hovered or focused. */
  reveal?: boolean
  /** A note's tab: what the note is, which its id alone does not say. */
  noteLook?: NoteLook
}

/** On a mouse, an idle chat's emoji behind another tab takes no room until the tab is hovered or focused. A
 *  running chat always shows its disc: the ring is how the strip says it is working. */
const EMOJI_REVEAL = 'hoverable:-mr-1.5 hoverable:max-w-0 hoverable:opacity-0 hoverable:group-hover/pane-tab:mr-0 hoverable:group-hover/pane-tab:max-w-5 hoverable:group-hover/pane-tab:opacity-100 hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:mr-0 hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:max-w-5 hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:opacity-100'

function ChatLead({ employee, running, active, reveal }: { employee?: string; running: boolean; active: boolean; reveal: boolean }) {
  const folds = reveal && !running && !active
  const emoji = useChatEmoji(employee)
  return (
    <span aria-hidden data-pane-tab-emoji data-tab-lead="chat" className={`relative grid size-5 shrink-0 place-items-center rounded-full ${active ? 'bg-[var(--surface-secondary)]' : 'bg-[var(--default)]'} ${folds ? EMOJI_REVEAL : ''}`}>
      <span className="text-[12px] leading-none">{emoji}</span>
      {running ? <RunRing /> : null}
    </span>
  )
}

/** The glyph before a tab's title, with the running ring around it while it works. */
export function TabLead({ tabId, employee, running = false, active, focused = false, reveal = false, noteLook }: TabLeadProps) {
  if (tabIcon(tabId) === 'chat') return <ChatLead employee={employee} running={running} active={active} reveal={reveal} />
  const Icon = noteLook ? NOTE_ICONS[noteLook] : tabIconComponent(tabId)
  return (
    <span aria-hidden data-tab-lead={noteLook ? `note-${noteLook}` : tabIcon(tabId)} className={`relative grid size-5 shrink-0 place-items-center rounded-full ${leadTone(active, focused)}`}>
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
 * The marks after a tab's title: failed (an alert glyph in the danger ink), waiting (a clock in the warning
 * ink), queued (a neutral chip with the count) and unread (the accent badge with the count, which gives its
 * place to the close button while a tab behind is hovered, so the tab keeps its width). Running has no mark
 * here: it is the ring on the lead glyph.
 */
export function TabStatusMarks({ status, active }: { status: TabStatus; active: boolean }) {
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
        <span aria-hidden data-tab-state="unread" title={`${status.unread} unread`} className={`inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] px-[5px] text-[11px] font-semibold tabular-nums leading-none text-[var(--accent-foreground)] ${active ? '' : 'hoverable:group-hover/pane-tab:hidden'}`}>
          {countText(status.unread)}
        </span>
      ) : null}
    </>
  )
}

/** On a mouse the pin mark gives way to the unpin X that lies over it when the tab is hovered or keyboard-focused;
 *  on a touch screen, which has no hover, it gives way from the start. Without that X it shows the pin as it is. */
const PIN_MARK_SWAP_CLASS = 'hidden hoverable:grid hoverable:group-hover/pane-tab:hidden hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:hidden'

/** The pin a pinned tab carries after its glyph (the mock-ups' pin mark), where the strip's unpin X appears on
 *  hover, focus or touch; keeping a glyph's width there keeps the title still when they swap. The phone's strip
 *  draws its own after the face, so a compact face leaves it out. */
function PinMark({ swaps = false }: { swaps?: boolean }) {
  return (
    <span aria-hidden data-tab-pin-mark title="Pinned" className={`grid shrink-0 place-items-center text-[var(--text-secondary)]${swaps ? ' size-4' : ''}`}>
      <Pin size={10} className={`fill-current ${swaps ? PIN_MARK_SWAP_CLASS : ''}`} />
    </span>
  )
}

/** The words read after the title (an sr-only part of it): every state the tab is drawn in. */
function NameSuffix({ text }: { text?: string }) {
  return text ? <span className="sr-only">{`, ${text}`}</span> : null
}

function titleTone(tab: PaneTabItem, active: boolean, focused: boolean): string {
  const state = tab.state ?? QUIET_TAB_STATUS
  if (state.activity === 'failed') return 'text-[var(--danger-soft-foreground)]'
  if (active && focused) return 'text-[var(--accent-soft-foreground)]'
  return state.unread > 0 && !active ? 'font-semibold text-[var(--text-primary)]' : ''
}

interface ChatTabLabelProps {
  tab: PaneTabItem
  active: boolean
  focused: boolean
  rename?: PaneTabRename
  numbered: boolean
  titleId?: string
  nameSuffix?: string
  pinFades?: boolean
}

/** A voice call is on this chat, as its row in the chat list says. */
function VoiceMark() {
  return (
    <span aria-hidden data-tab-voice-mark title="In voice mode" className="grid shrink-0 place-items-center text-[var(--accent)]">
      <Waveform size={14} />
    </span>
  )
}

/** A chat's label: its lead glyph and ring, its title with a "#12" id set apart, and its marks. */
function ChatTabLabel({ tab, active, focused, rename, numbered, titleId, nameSuffix, pinFades = false }: ChatTabLabelProps) {
  const state = tab.state ?? QUIET_TAB_STATUS
  return (
    <>
      <TabLead tabId={tab.id} employee={tab.employee} running={state.activity === 'running'} active={active} focused={focused} reveal />
      {tab.pinned && numbered ? <PinMark swaps={pinFades} /> : null}
      {rename ? <TabRenameInput value={tab.title} onCommit={rename.onCommit} onCancel={rename.onCancel} /> : (
        <ChatTabTitle title={tab.title} preview={tab.preview} numbered={numbered} tone={titleTone(tab, active, focused)} titleId={titleId} nameSuffix={nameSuffix} />
      )}
      {tab.voice ? <VoiceMark /> : null}
      <TabStatusMarks status={state} active={active} />
    </>
  )
}

function ChatTabTitle({ title, preview, numbered, tone, titleId, nameSuffix }: { title: string; preview?: boolean; numbered: boolean; tone: string; titleId?: string; nameSuffix?: string }) {
  const { id: numericId, rest } = splitTitleId(title)
  return (
    <span id={titleId} data-pane-tab-title className={`min-w-0 flex-1 truncate ${preview ? 'italic' : ''} ${tone}`}>
      {numericId && numbered ? <span data-pane-tab-number>{numericId} </span> : null}
      {rest || 'Chat'}
      <NameSuffix text={nameSuffix} />
    </span>
  )
}

export interface PaneTabFaceProps {
  tab: PaneTabItem
  active: boolean
  /** Whether the strip's pane has focus: its shown tab takes the accent. */
  focused?: boolean
  rename?: PaneTabRename
  /** The phone's strip: no room for a chat's "#12" id, and a page not in front is its glyph alone (plan D9). */
  compact?: boolean
  /** The title's id, which the tab is named by. */
  titleId?: string
  /** The states the tab's name says after its title (tab-status.ts), without the leading comma. */
  nameSuffix?: string
  /** Whether a pinned tab's pin mark gives way to the strip's unpin X on hover, focus or touch. */
  pinFades?: boolean
}

/**
 * What one tab says, wherever a strip draws it: a chat's lead glyph, title and marks, or another kind's glyph
 * and title (pane-kind-tab-label.tsx).
 */
export function PaneTabFace({ tab, active, focused = false, rename, compact = false, titleId, nameSuffix, pinFades = false }: PaneTabFaceProps) {
  if (tab.kind) {
    return (
      <>
        <PaneKindTabLabel kind={tab.kind} title={tab.title} active={active} focused={focused} tabId={tab.id} iconOnly={compact} preview={tab.preview} noteLook={tab.noteLook} groupHead={tab.groupHead} titleId={titleId} nameSuffix={nameSuffix} />
        {tab.pinned && !compact ? <PinMark swaps={pinFades} /> : null}
      </>
    )
  }
  return <ChatTabLabel tab={tab} active={active} focused={focused} rename={rename} numbered={!compact} titleId={titleId} nameSuffix={nameSuffix} pinFades={pinFades} />
}
