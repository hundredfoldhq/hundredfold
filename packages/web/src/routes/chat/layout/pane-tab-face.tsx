import { splitTitleId } from '@/components/chat/chat-tabs'
import { StatusDot } from '@/components/chat/session-signals'
import { TERMINAL_AVATAR } from '@/components/ui/employee-avatar'
import { emojiForName } from '@/lib/emoji-pool'
import { SESSION_WAITING_COLOR } from '@/lib/session-waiting'
import { TabRenameInput } from './tab-rename'
import { PaneKindTabLabel } from './pane-kind-tab-label'
import type { PaneTabItem } from './pane-tab-strip'

const STATUS_DOT = {
  running: { color: 'var(--system-green)', label: 'running', pulse: true },
  error: { color: 'var(--system-red)', label: 'error', pulse: false },
  waiting: { color: SESSION_WAITING_COLOR, label: 'waiting', pulse: false },
} as const

export interface PaneTabRename {
  onCommit: (title: string, byBlur: boolean) => void
  onCancel: (byBlur: boolean) => void
}

/** A chat's label: its employee's emoji (a console's screen), its title with a "#12" id set apart, and its status dot. */
function ChatTabLabel({ tab, active, rename, numbered }: { tab: PaneTabItem; active: boolean; rename?: PaneTabRename; numbered: boolean }) {
  const dot = tab.status ? STATUS_DOT[tab.status] : null
  return (
    <>
      <span aria-hidden data-pane-tab-emoji className={`shrink-0 leading-none transition-[max-width,margin,opacity] hoverable:-mr-1.5 hoverable:max-w-0 hoverable:overflow-hidden hoverable:opacity-0 hoverable:group-hover/pane-tab:mr-0 hoverable:group-hover/pane-tab:max-w-6 hoverable:group-hover/pane-tab:opacity-100 hoverable:group-focus-visible/pane-tab:mr-0 hoverable:group-focus-visible/pane-tab:max-w-6 hoverable:group-focus-visible/pane-tab:opacity-100 ${active ? 'opacity-100' : 'opacity-50'}`}>
        {chatEmoji(tab.employee)}
      </span>
      {rename ? <TabRenameInput value={tab.title} onCommit={rename.onCommit} onCancel={rename.onCancel} /> : <ChatTabTitle title={tab.title} preview={tab.preview} numbered={numbered} />}
      {dot ? <StatusDot color={dot.color} pulse={dot.pulse} title={dot.label} data-pane-tab-status={tab.status} className="size-1.5" /> : null}
    </>
  )
}

function chatEmoji(employee: string | undefined): string {
  return employee === TERMINAL_AVATAR ? '\u{1F5A5}️' : emojiForName(employee ?? 'chat')
}

function ChatTabTitle({ title, preview, numbered }: { title: string; preview?: boolean; numbered: boolean }) {
  const { id: numericId, rest } = splitTitleId(title)
  return (
    <span data-pane-tab-title className={`min-w-0 flex-1 truncate ${preview ? 'italic' : ''}`}>
      {numericId && numbered ? <span data-pane-tab-number>{numericId} </span> : null}
      {rest || 'Chat'}
    </span>
  )
}

/**
 * What one tab says, wherever a strip draws it (the desktop pane's strip, the phone's): a chat's emoji, title and
 * status, or another kind's glyph and title (pane-kind-tab-label.tsx). The phone passes `compact`: no room for a
 * chat's "#12" id, and a page not in front is its glyph alone (plan D9).
 */
export function PaneTabFace({ tab, active, rename, compact = false }: { tab: PaneTabItem; active: boolean; rename?: PaneTabRename; compact?: boolean }) {
  if (tab.kind) return <PaneKindTabLabel kind={tab.kind} title={tab.title} active={active} tabId={tab.id} iconOnly={compact} />
  return <ChatTabLabel tab={tab} active={active} rename={rename} numbered={!compact} />
}
