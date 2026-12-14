import { useCallback, useEffect, useMemo, type ReactNode } from 'react'
import type { GatewayEventListener } from '@hundredfold/gateway-events'
import { splitTitleId } from '@/components/chat/chat-tabs'
import { useTabSwitchSelect } from '@/components/chat/tab-switch-mark'
import { safePaneTitle } from '@/components/chat/chat-pane-title-bar'
import { tabTitle } from '@/components/shell/tabs/registry'
import { TERMINAL_AVATAR } from '@/components/ui/employee-avatar'
import { isTerminalSession } from '@/lib/terminal-session'
import { groupsOf, type SplitLayout } from './layout/split-layout'
import { isChatTabId } from './layout/tab-kind'
import { paneTabItems } from './layout/pane-tab-ops'
import { useMobileWorkingSetActivity } from './mobile-working-set-activity'
import { MobileSessionTabs, type MobileSessionTab } from './mobile-session-tabs'
import { useOffListTabSessions, type TabSession } from './use-off-list-tab-sessions'
import { phoneStripIds, stripNeighbour } from './phone-strip'

type TabSessions = ReadonlyArray<TabSession> | undefined

const NO_IDS: readonly string[] = []
const NO_SELECT = () => {}

/** A chat's tab title: its own, else its employee, else "Chat". The "#12 - " id the list sets apart has no room here. */
function chatTitle(session: TabSession | undefined): string {
  const title = safePaneTitle(session?.title) ?? ''
  return splitTitleId(title).rest || String(session?.employee || 'Chat')
}

/** Every tab of the layout as the strip draws it, in the strip's order, labelled as the desktop strips label them. */
function stripItems(layout: SplitLayout, ids: readonly string[], lookup: (id: string) => TabSession | undefined, moved: (id: string) => boolean): MobileSessionTab[] {
  const items = new Map(groupsOf(layout).flatMap((group) => paneTabItems(group, (id) => {
    const session = lookup(id)
    // A console has no employee: it wears the console glyph, as the desktop strips draw it.
    return session ? { title: chatTitle(session), employee: isTerminalSession(session as { engine?: unknown; source?: unknown }) ? TERMINAL_AVATAR : typeof session.employee === 'string' ? session.employee : undefined } : undefined
  }, layout.pinned)).map((item) => [item.id, item]))
  return ids.flatMap((id) => {
    const item = items.get(id)
    if (!item) return []
    // A page's name carries the section its state names (registry), as its address does.
    const title = item.kind === 'app' ? tabTitle(id, layout.tabState[id]) : item.title
    return [{ ...item, title, moved: moved(id) }]
  })
}

/**
 * The chats among the layout's tabs, kept honest on the phone as its own list was: a chat the gateway reports
 * deleted, or one a lookup finds gone, leaves the layout. An archived chat stays viewable, so it keeps its tab.
 * Titles for chats the session list does not carry come from that lookup.
 */
function useStripSessions({ chatIds, sessions, subscribe, dropChat }: {
  chatIds: readonly string[]
  sessions: TabSessions
  subscribe: (listener: GatewayEventListener) => () => void
  dropChat: (sessionId: string) => void
}) {
  const listedIds = useMemo(
    () => (sessions ? new Set(sessions.map((session) => String(session.id ?? ''))) : null),
    [sessions],
  )
  const offList = useOffListTabSessions(chatIds, listedIds, dropChat, { keepArchived: true })
  useEffect(() => subscribe((frame) => {
    const payload = frame.payload as { sessionId?: unknown } | null
    if (frame.event === 'session:deleted' && typeof payload?.sessionId === 'string' && chatIds.includes(payload.sessionId)) dropChat(payload.sessionId)
  }), [chatIds, dropChat, subscribe])
  const byId = useMemo(() => new Map((sessions ?? []).map((session) => [String(session.id ?? ''), session])), [sessions])
  return useCallback((id: string) => byId.get(id) ?? offList[id], [byId, offList])
}

export interface PhoneStripArgs {
  enabled: boolean
  layout: SplitLayout
  /** The tab in front: the layout's focused tab. */
  frontId: string | null
  sessions: TabSessions
  subscribe: (listener: GatewayEventListener) => () => void
  connectionSeq: number
  onSelect: (tabId: string) => void
  onClose: (tabId: string) => void
  /** Closes every unpinned tab; absent when every tab is pinned. */
  onCloseAll?: () => void
  /** Takes a chat that is gone out of the layout. */
  dropChat: (sessionId: string) => void
}

/**
 * The phone's tab strip (plan D12): every tab of the shared layout, of every kind, in reading order with the pinned
 * ones first, and the layout's focused tab in front. The strip is `undefined` while the layout holds fewer than two
 * tabs, so the header keeps its plain centred title, and everywhere but a phone (`enabled`), where nothing of it runs.
 */
export function usePhoneStrip(args: PhoneStripArgs): ReactNode | undefined {
  const { enabled, layout, frontId, sessions, subscribe, connectionSeq, onSelect, onClose, onCloseAll, dropChat } = args
  const ids = useMemo(() => (enabled ? phoneStripIds(layout) : NO_IDS), [enabled, layout])
  const chatIds = useMemo(() => ids.filter(isChatTabId), [ids])
  const lookup = useStripSessions({ chatIds, sessions, subscribe, dropChat })
  const frontChat = frontId && isChatTabId(frontId) ? frontId : null
  const activity = useMobileWorkingSetActivity({ sessionIds: chatIds as string[], activeId: frontChat, subscribe, connectionSeq })
  // Pressing a tab moves between tabs already open: it does not replay an open's entrance. Nor does closing the
  // tab in front, which brings the one beside it forward.
  const select = useTabSwitchSelect(frontId, onSelect)
  const markSwitch = useTabSwitchSelect(frontId, NO_SELECT)
  const close = useCallback((tabId: string) => {
    const next = tabId === frontId ? stripNeighbour(ids, tabId) : null
    if (next) markSwitch(next)
    onClose(tabId)
  }, [frontId, ids, markSwitch, onClose])

  // Titles come from the session list, so until it arrives every chat would read "Chat".
  if (!enabled || !sessions || ids.length < 2) return undefined
  const tabs = stripItems(layout, ids, lookup, (id) => activity[id]?.moved ?? false)
  return (
    <MobileSessionTabs
      tabs={tabs}
      activeId={frontId}
      onSelect={select}
      onClose={close}
      onCloseAll={tabs.every((tab) => tab.pinned) ? undefined : onCloseAll}
    />
  )
}
