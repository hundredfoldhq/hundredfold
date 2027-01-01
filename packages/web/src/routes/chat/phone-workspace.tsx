import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react'
import type { NavigateFunction } from 'react-router-dom'
import type { GatewayEventListener } from '@hundredfold/gateway-events'
import { DocView } from '@/components/chat/doc-view'
import { docViewTestId } from '@/components/chat/doc-view-test-id'
import { FileLinkSessionContext } from '@/components/chat/file-link-session-context'
import { sessionPath } from '@/components/chat/chat-route-helpers'
import { appViewPushed } from '@/components/shell/tabs/app-tabs'
import { tabPath, tabTitle } from '@/components/shell/tabs/registry'
import { UnderStripContext } from '@/components/shell/tabs/under-strip'
import { cn } from '@/lib/utils'
import { closeUserTab } from './layout/pinned-tabs'
import { focusedTab, routeChatForTab } from './layout/route-tab'
import { groupOfSession, showTab, type SplitLayout } from './layout/split-layout'
import { isChatTabId, isNewChatTabId, paneTabKind, parseDocTabId, type DocTabRef } from './layout/tab-kind'
import type { useSplitWorkingSet } from './layout/use-split-working-set'
import { adoptLegacyPhoneTabs, phoneStripIds, takeLegacyPhoneTabs } from './phone-strip'
import { usePhoneStrip } from './use-mobile-session-tabs'
import { useBoardTabNames } from '@/routes/todos/board/board-tab-name'
import { useNoteNames } from '@/routes/notes/use-note-names'
import type { TabSession } from './use-off-list-tab-sessions'

type SplitWorkingSet = ReturnType<typeof useSplitWorkingSet>

/** A file or a gateway file: shown as the viewer's pushed view, whose back control goes to the tab before it. */
function isPushedView(doc: DocTabRef | null): boolean {
  return doc?.kind === 'file' || doc?.kind === 'view'
}

/** The tabs a phone's bottom bar stays up over: the bar's own destinations (the Todos board, the calendar, a page) and
 *  a note, which is read from the Notes one, until a page pushes a view over itself. */
function keepsBottomBar(tabId: string | null, state: unknown): boolean {
  if (!tabId) return false
  const kind = paneTabKind(tabId)
  return kind === 'todos' || kind === 'calendar' || kind === 'note' || (kind === 'app' && !appViewPushed(tabId, state))
}

/** The calendar heads itself with its day, and its hours need the height of the page's bar (docs/design/hero-theme/CALENDAR-LOOK.md, rule 1). */
const ownsTop = (shown: boolean, doc: DocTabRef | null): boolean => shown && doc?.kind === 'calendar'

/** The tab to go back to from `tabId`: the most recently focused other tab the layout still holds. */
function previousTab(layout: SplitLayout, tabId: string): string | null {
  for (let index = layout.focusHistory.length - 1; index >= 0; index -= 1) {
    const id = layout.focusHistory[index]!
    if (id !== tabId && groupOfSession(layout, id)) return id
  }
  return phoneStripIds(layout).find((id) => id !== tabId) ?? null
}

/** The tab to show once `tabId` closes: the nearest before it in the strip that is still open, else the nearest after. */
function neighbourAfterClose(before: readonly string[], tabId: string, after: SplitLayout): string | null {
  const index = before.indexOf(tabId)
  if (index < 0) return null
  const open = (id: string) => groupOfSession(after, id) !== null
  return before.slice(0, index).reverse().find(open) ?? before.slice(index + 1).find(open) ?? null
}

/** The chats the phone's own list held before it read the layout: moved in once the layout has loaded (plan D12). */
function useAdoptLegacyPhoneTabs(workingSet: SplitWorkingSet) {
  const { hydrated, adoptTabs } = workingSet
  const done = useRef(false)
  useEffect(() => {
    if (!hydrated || done.current || typeof window === 'undefined') return
    done.current = true
    const legacy = takeLegacyPhoneTabs(window.localStorage)
    if (legacy.length) adoptTabs((layout) => adoptLegacyPhoneTabs(layout, legacy))
  }, [adoptTabs, hydrated])
}

export interface PhoneWorkspaceArgs {
  mobile: boolean
  workingSet: SplitWorkingSet
  /** Whether the chat list is in front of the pane. */
  onList: boolean
  onChatRoute: boolean
  selectedIdRef: MutableRefObject<string | null>
  navigate: NavigateFunction
  /** The page's selection: every way to a chat goes through it. */
  handleSelect: (id: string, opts?: { navigateMobile?: boolean; replace?: boolean }) => void
  /** Shows a chat's tab and makes it the page's chat (a press on its strip tab). */
  selectChat: (sessionId: string) => void
  /** The chat the page keeps while another address is in front (use-route-tabs.ts useRouteSelection). */
  setKeptChat: (chat: string | null) => void
  /** Marks the page as on no chat by intent, so nothing picks one for it (the newest chat, the open-chats list's). */
  markNoChat: () => void
  /** The layout emptied: the page leaves for its empty state. */
  leaveRoute: () => void
  showPane: () => void
  sessions: ReadonlyArray<TabSession> | undefined
  subscribe: (listener: GatewayEventListener) => () => void
}

/**
 * The phone's workspace (plan D12): one pane, which draws the layout's focused tab, and one strip, which holds every
 * tab the layout holds. Every open goes into the shared layout through the desktop's own openers, and a close removes
 * the tab from it as a desktop close does; nothing here re-shapes the layout, so the desktop's arrangement survives a
 * visit at phone width.
 */
export function usePhoneWorkspace(args: PhoneWorkspaceArgs) {
  const { mobile, workingSet, onList, sessions, subscribe } = args
  const { layout } = workingSet.split
  useAdoptLegacyPhoneTabs(workingSet)
  const front = focusedTab(layout)
  const frontId = front?.tabId ?? null
  const frontDoc = useMemo(() => (frontId ? parseDocTabId(frontId) : null), [frontId])
  const latest = useRef(args)
  latest.current = args

  const select = useCallback((tabId: string) => {
    const { workingSet: ws, selectChat, showPane } = latest.current
    if (isChatTabId(tabId)) selectChat(tabId)
    // Any other kind is shown, and the address follows it (use-route-tabs.ts): its own path, or its chat's.
    else ws.split.show(tabId)
    showPane()
  }, [])

  const close = useCallback((tabId: string) => closePhoneTab(latest.current, tabId), [])
  const dropChat = useCallback((sessionId: string) => latest.current.workingSet.vanish(sessionId), [])

  const strip = usePhoneStrip({
    enabled: mobile, layout, frontId, sessions, subscribe,
    onSelect: select, onClose: close, dropChat,
  })

  // A board's own tab is named after what it shows: in the header and on the back control as on its tab.
  const shownIds = mobile ? phoneStripIds(layout) : []
  const named = useBoardTabNames(shownIds)
  const noteNamed = useNoteNames(shownIds)
  const labelOf = useCallback(
    (tabId: string) => (isChatTabId(tabId) ? chatLabel(sessions, tabId) : noteNamed(named({ id: tabId, title: tabTitle(tabId, layout.tabState[tabId]) })).title),
    [layout, named, noteNamed, sessions],
  )
  const back = usePhoneBack(layout, frontId, frontDoc, labelOf, select)
  const shownFront = phoneFront(mobile, onList, frontId, frontDoc, front?.state)
  const title = frontId && shownFront.title ? noteNamed(named({ id: frontId, title: shownFront.title })).title : shownFront.title
  return { frontId, strip, back, ...shownFront, title }
}

/** A pushed view in front (a gateway file in the viewer) has a back control: to the tab before it. */
function usePhoneBack(layout: SplitLayout, frontId: string | null, frontDoc: DocTabRef | null, labelOf: (tabId: string) => string, select: (tabId: string) => void) {
  return useMemo(() => {
    if (!frontId || !isPushedView(frontDoc)) return undefined
    const to = previousTab(layout, frontId)
    if (!to) return undefined
    return { label: labelOf(to), onClick: () => select(to) }
  }, [frontDoc, frontId, labelOf, layout, select])
}

function phoneFront(mobile: boolean, onList: boolean, frontId: string | null, frontDoc: DocTabRef | null, frontState: Parameters<typeof tabTitle>[1]) {
  const shown = mobile && !onList
  const newChat = frontId && isNewChatTabId(frontId) ? frontId : null
  return {
    /** The tab in front when it is no chat or composer: the one pane draws it on its own. */
    frontDoc: shown ? frontDoc : null,
    /** The tab in front is a new chat's composer: the one pane draws that composer. */
    frontNewChat: mobile ? newChat : null,
    showsBottomBar: mobile && (onList || keepsBottomBar(frontId, frontState)),
    /** The tab in front draws its own top: the page's bar stands down, and the strip of tabs alone stays over it. */
    ownsTop: ownsTop(shown, frontDoc),
    /** The header's title for a tab in front that is no chat; null for a chat, whose own title the page knows. */
    title: shown ? frontTitle(frontId, frontDoc !== null || newChat !== null, frontState) : null,
  }
}

function frontTitle(frontId: string | null, notChat: boolean, frontState: Parameters<typeof tabTitle>[1]): string | null {
  return frontId && notChat ? tabTitle(frontId, frontState) : null
}

function chatLabel(sessions: ReadonlyArray<TabSession> | undefined, sessionId: string): string {
  const title = sessions?.find((session) => String(session.id ?? '') === sessionId)?.title
  return typeof title === 'string' && title ? title : 'Chat'
}

/**
 * Closing a tab from the phone's strip: it leaves the layout as a desktop close takes it out, and the tab beside it
 * in the strip comes in front. The history entry is replaced, not added to (plan D7). Only the tab in front carries a
 * close control on the phone.
 */
function closePhoneTab(args: PhoneWorkspaceArgs, tabId: string): void {
  const { workingSet, leaveRoute } = args
  const { layout } = workingSet.split
  const next = closeUserTab(layout, tabId)
  if (next === layout) return
  const neighbour = neighbourAfterClose(phoneStripIds(layout), tabId, next)
  // The page's own chat closing: the pane keeps naming it until the next chat paints, which must not reopen it.
  if (tabId === args.selectedIdRef.current) workingSet.releaseCommitted(tabId)
  workingSet.split.close(tabId)
  if (!neighbour) return leaveRoute()
  workingSet.split.show(neighbour)
  // The address moves with the layout, in this same handler: left on the closed tab's address for a commit, the
  // workspace would read it as a request to open that tab again (use-route-tabs.ts).
  if (isChatTabId(neighbour)) return addressToChat(args, neighbour)
  addressToDocTab(args, showTab(next, neighbour), neighbour)
}

function addressToChat(args: PhoneWorkspaceArgs, chat: string): void {
  if (args.onChatRoute) return args.handleSelect(chat, { replace: true, navigateMobile: false })
  // Off the chat route the page's chat is the one it kept, which the layout would otherwise bring back in front.
  args.setKeptChat(chat)
  void args.navigate(sessionPath(chat), { replace: true })
}

/** A tab that is no chat came in front: the page keeps a chat the layout still holds (the one the tab covers, else the one it had). */
function addressToDocTab(args: PhoneWorkspaceArgs, after: SplitLayout, tabId: string): void {
  const { workingSet, onChatRoute, selectedIdRef, navigate, setKeptChat, markNoChat } = args
  const current = selectedIdRef.current && groupOfSession(after, selectedIdRef.current) ? selectedIdRef.current : null
  const chat = routeChatForTab(after, tabId, current)
  const own = tabPath(tabId, after.tabState[tabId])
  if (own) {
    if (chat !== selectedIdRef.current) workingSet.adoptRouteChat(chat)
    setKeptChat(chat)
    if (!chat) markNoChat()
    void navigate(own, { replace: true })
    return
  }
  // No address of its own (a file, a new chat): the address is the chat route, on the page's chat.
  if (onChatRoute && chat && chat === selectedIdRef.current) return
  if (!chat) {
    markNoChat()
    void navigate('/', { replace: true })
    return
  }
  // The chat stays under the tab in front: following it must not bring it in front.
  workingSet.adoptRouteChat(chat)
  addressToChat(args, chat)
}

const STRIP_AND_BAR = 'pt-[calc(var(--safe-top)+48px+var(--mobile-session-tabs-height))]'

/** What the body leaves clear at its top: the page's bar, unless the tab heads itself, and the strip. */
function topRoom(ownsTop: boolean, strip: boolean): string | null {
  if (ownsTop) return strip ? 'pt-[calc(var(--safe-top)+var(--mobile-session-tabs-height))]' : null
  return strip ? STRIP_AND_BAR : 'pt-[calc(var(--safe-top)+48px)]'
}

/**
 * The one pane drawing a tab that is no chat: the tab's own body, full screen under the phone's header and above its
 * bottom bar. A page is its page body, the Todos board the board, a file or a gateway file the viewer's pushed view.
 * The strip over a tab that heads itself has the safe area in it, so that tab leaves none.
 */
export function PhoneTabView({ tabId, doc, strip, bottomBar, ownsTop = false }: { tabId: string; doc: DocTabRef; strip: boolean; bottomBar: boolean; ownsTop?: boolean }) {
  return (
    <FileLinkSessionContext.Provider value={doc.kind === 'file' ? doc.file.sessionId : null}>
      <div
        data-testid="phone-tab-view"
        data-phone-tab={tabId}
        data-doc-pane-kind={doc.kind}
        className={cn(
          'flex min-h-0 flex-1 flex-col',
          topRoom(ownsTop, strip),
          bottomBar && 'pb-[calc(49px+max(var(--safe-bottom),6px))]',
        )}
      >
        <div data-testid={docViewTestId(doc)} className={cn('relative flex min-h-0 flex-1 flex-col', ownsTop && strip && '[--safe-top:0px]')}>
          <UnderStripContext.Provider value={ownsTop && strip}><DocView doc={doc} /></UnderStripContext.Provider>
        </div>
      </div>
    </FileLinkSessionContext.Provider>
  )
}

