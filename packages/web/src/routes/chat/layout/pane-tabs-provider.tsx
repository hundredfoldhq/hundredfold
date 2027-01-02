import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { isCustomAppTabId } from '@/apps/app-tabs'
import { useAppDirectory } from '@/apps/directory'
import { PaneTabsContext, type PaneTabActions, type PaneTabsBinding } from '@/components/chat/pane-tabs-context'
import { useOrg } from '@/hooks/use-employees'
import { useRenamedTitles, useSessions } from '@/hooks/use-sessions'
import { useGateway } from '@/hooks/use-gateway'
import { useMember } from '@/hooks/use-principal'
import type { Session } from '@/components/chat/session-signals'
import { safePaneTitle } from '@/components/chat/chat-pane-title-bar'
import { TERMINAL_AVATAR } from '@/components/ui/employee-avatar'
import { isTerminalSession } from '@/lib/terminal-session'
import { paneTabHandlers, paneTabItems, selectTab, type PaneTabSession } from './pane-tab-ops'
import { PaneTabStrip } from './pane-tab-strip'
import { closeSession, findGroup, isRouteChat, keepsChatlessPane, focusedGroup, groupIdsByPaneKey, groupOfSession, groupsOf, hasPaneGroup, paneSessionOf, routeSessionOf, workingSetFromLayout, type LayoutGroup, type SplitLayout } from './split-layout'
import { isChatTabId, parseDocTabId } from './tab-kind'
import { DocPane } from './doc-pane'
import { canCloseTab, isPinned } from './pinned-tabs'
import { markCallTab } from './call-pin'
import { useLiveCallSessionId } from '@/lib/voice/live-call'
import type { SplitLayoutControls } from './use-split-working-set'
import { tabStatusOf } from './tab-status'
import { LayoutMenu } from './layout-menu'
import { snapLayout, type SnapId } from './layout-snap'
import { useTabUnreadCounts, useTrackTabUnread, type UnreadCounts } from './tab-unread'
import { useChatViewport } from '../use-chat-viewport'
import { useRenameChat } from './use-rename-chat'
import { useBoardTabNames } from '@/routes/todos/board/board-tab-name'
import { useNoteNames } from '@/routes/notes/use-note-names'
import { useOffListTabSessions } from '../use-off-list-tab-sessions'

interface SessionRow {
  id?: unknown
  title?: unknown
  employee?: unknown
  status?: unknown
  workItemId?: unknown
  engine?: unknown
  source?: unknown
}

/** A console has no employee: it wears the console glyph, as the phone's strip draws it. */
function tabEmployee(row: SessionRow): string | undefined {
  if (isTerminalSession(row)) return TERMINAL_AVATAR
  return typeof row.employee === 'string' ? row.employee : undefined
}

function tabSession(row: SessionRow | undefined, employeeNames: ReadonlyMap<string, string>, unread: UnreadCounts): PaneTabSession | undefined {
  if (!row) return undefined
  const employee = tabEmployee(row)
  const id = String(row.id ?? '')
  return {
    title: safePaneTitle(row.title) ?? (employee === TERMINAL_AVATAR ? 'Console' : ''),
    employee,
    employeeName: employee ? employeeNames.get(employee) ?? employee : undefined,
    // The record the sidebar paints its dot from: the tab and the list never disagree.
    state: tabStatusOf({ ...(row as Session), id }, unread[id] ?? 0),
    todoId: typeof row.workItemId === 'string' ? row.workItemId : null,
  }
}

/**
 * The gateway's event stream where one is mounted, else null: a grid drawn on its own (a test, a story) keeps
 * no unread counts rather than failing. useGateway reads its context before it throws, so the hooks run the
 * same on every render either way.
 */
function useGatewayIfMounted(): { subscribe?: ReturnType<typeof useGateway>['subscribe'] } | null {
  try {
    return useGateway()
  } catch {
    return null
  }
}

const NO_IDS: readonly string[] = []

/**
 * Counts the replies that land on a chat tab behind another (tab-unread.ts), from the gateway's events. A phone
 * shows one tab at a time, not every pane's, so there its strip keeps the counts (use-mobile-session-tabs.tsx)
 * and this keeps none: two counters would count every reply twice.
 */
function useUnreadTracking(layout: SplitLayout): UnreadCounts {
  const gateway = useGatewayIfMounted()
  const { mobile } = useChatViewport()
  const groups = groupsOf(layout)
  const open = mobile ? NO_IDS : groups.flatMap((group) => group.tabs.filter(isChatTabId))
  const shown = mobile ? NO_IDS : groups.map((group) => group.activeTab).filter(isChatTabId)
  useTrackTabUnread(mobile ? null : gateway?.subscribe ?? null, open, shown)
  return useTabUnreadCounts()
}

const KEEP_GONE = () => {}

/** What a one-off lookup says of a session that stays true: who it is, not what it is doing. Its status, queue and
 *  activity are a snapshot nothing refreshes, so a tab never draws them (the gateway's events reach the list only). */
function lookedUp(record: SessionRow, renamedTitle: string | undefined): SessionRow {
  const { id, title, employee, workItemId, engine, source } = record
  return { id, title: renamedTitle ?? title, employee, workItemId, engine, source }
}

/**
 * The sessions by id, for the tabs that show a session's title and status: the loaded sessions list (the newest
 * of each group) and, for a chat tab it does not carry, the session looked up once, as the phone's strip does
 * (use-mobile-session-tabs.tsx). A phone keeps its own lookup, so none is made here. A tab whose session is gone
 * is left to the layout's own pruning; this only labels. A looked-up session is in no list a rename patches, so its
 * title comes from the renames this page saved (from its tab, title bar, sidebar row or the consoles list) first.
 */
function useSessionsById(layout: SplitLayout, mobile: boolean, listed: boolean): ReadonlyMap<string, SessionRow> {
  const sessions = useSessions(listed).data as SessionRow[] | undefined
  const renamed = useRenamedTitles()
  const listedIds = useMemo(() => (sessions ? new Set(sessions.map((row) => String(row.id ?? ''))) : null), [sessions])
  const chatIds = useMemo(() => (mobile ? NO_IDS : groupsOf(layout).flatMap((group) => group.tabs.filter(isChatTabId))), [layout, mobile])
  const offList = useOffListTabSessions(chatIds, listedIds, KEEP_GONE, { keepArchived: true })
  return useMemo(() => new Map([
    ...Object.entries(offList).map(([id, record]): [string, SessionRow] => [id, lookedUp(record as SessionRow, renamed[id])]),
    ...(sessions ?? []).map((row): [string, SessionRow] => [String(row.id ?? ''), row]),
  ]), [offList, renamed, sessions])
}

/** The roster's display names by employee name, for a chat tab that has no title of its own. */
function useEmployeeNames(listed: boolean): ReadonlyMap<string, string> {
  const { data: org } = useOrg(listed)
  return useMemo(() => new Map((org?.employees ?? []).map((employee) => [employee.name, employee.displayName || employee.name])), [org])
}


/** What a tab's menu acts on, by tab id; null for a tab not in the layout. With no
 *  `closeTab` the tab cannot be closed from there (Close tab is not offered). */
function paneTabActions(layout: SplitLayout, split: SplitLayoutControls, closeTab: ((tabId: string) => void) | undefined, renameChat: (sessionId: string, title: string) => Promise<void>) {
  return (tabId: string): PaneTabActions | null => (groupOfSession(layout, tabId) ? {
    pinned: isPinned(layout, tabId),
    canClose: closeTab !== undefined && canCloseTab(layout, tabId),
    pin: () => split.pin(tabId),
    unpin: () => split.unpin(tabId),
    duplicate: isCustomAppTabId(tabId) ? () => split.duplicate(tabId) : undefined,
    close: () => closeTab?.(tabId),
    // Only a chat's tab has a title of its own to change: it is its session's.
    rename: isChatTabId(tabId) ? (title) => renameChat(tabId, title) : undefined,
  } : null)
}

/**
 * The layout's tab actions by tab id, as the strips offer them. `close` is how a tab closes from
 * there; without it the actions offer no close, as for what names a tab from outside the panes (the consoles list).
 */
export function useLayoutTabActionsOf(split: SplitLayoutControls, close?: (tabId: string) => void): (tabId: string) => PaneTabActions | null {
  const renameChat = useRenameChat()
  return useMemo(() => paneTabActions(split.layout, split, close, renameChat), [close, renameChat, split])
}

interface PaneTabsProviderProps {
  split: SplitLayoutControls
  /** Shows a session in its pane and moves the route to it. The grid's focus handler takes a pane
   * key, and a pane's key is its session id, so a tab's session id is a valid key here. */
  onSelect: (sessionId: string) => void
  /** The route's chat closed and only standalone tabs are left: the page leaves the route. */
  onLeaveRoute?: () => void
  /** The last tab of the last pane closed: the page shows the empty workspace, which leaves the route whatever it was on. */
  onEmptied?: () => void
  /** A close left its pane with only documents (`after`): the page moves to this chat and the focus stays on that pane. */
  onAdoptRoute?: (sessionId: string, after: SplitLayout) => void
  children: ReactNode
}

/**
 * Working in a chat keeps its preview tab. A chat created by that first send is not in the layout
 * yet (the route adds it a beat later), so only then does the request wait until its tab exists; a
 * request left waiting for a tab that is already there would keep that chat's next preview too.
 */
function useKeepRequests(layout: SplitLayoutControls['layout'], keep: (sessionId: string) => void) {
  const waiting = useRef(new Set<string>())
  useEffect(() => {
    for (const sessionId of waiting.current) {
      if (!groupOfSession(layout, sessionId)) continue
      waiting.current.delete(sessionId)
      keep(sessionId)
    }
  }, [layout, keep])
  return useCallback((sessionId: string) => {
    if (groupOfSession(layout, sessionId)) keep(sessionId)
    else waiting.current.add(sessionId)
  }, [layout, keep])
}

/**
 * Closing the tab a pane shows hands the pane to the tab that takes its place, and the route follows
 * that pane's chat; the page's pane-close would consult the flat working set, which holds only the
 * chat of each group and so cannot name that neighbour. Closing a group's last chat closes the
 * documents beside it with it, and the route follows focus to wherever it lands.
 */
/** The chat the route moves to once a tab of `ownerId`'s pane closes: that pane's, else the working set's. Empty when none is left. */
function chatAfterClose(next: SplitLayout, ownerId: string): string {
  const pane = findGroup(next, ownerId) ?? focusedGroup(next)
  return (pane ? routeSessionOf(pane, next.focusHistory) : '') || workingSetFromLayout(next).focusedId || ''
}

/** The chat the route moves to once `sessionId`'s tab closes, as a strip's close moves it. Empty when it is in no
 *  tab, or when no chat is left. */
export function routeAfterClose(layout: SplitLayout, sessionId: string): string {
  const owner = groupOfSession(layout, sessionId)
  return owner ? chatAfterClose(closeSession(layout, sessionId), owner.id) : ''
}

/** How the route follows a close: `onSelect` focuses a chat's pane and moves to it; `onAdoptRoute` moves the page to a
 *  chat and leaves the focus where it is; `onLeaveRoute` takes the route off any chat. */
interface RouteFollowers {
  onSelect: (sessionId: string) => void
  onAdoptRoute?: (sessionId: string, after: SplitLayout) => void
  onLeaveRoute?: () => void
}

/** The route after a tab of `ownerId`'s pane that was the route's closed: the chat that takes its place, or off the route
 *  when none is left beside standalone tabs. A pane left with only documents keeps the focus (the next close is its
 *  own), so the route moves to the working set's chat without focusing that chat's pane. */
function followRouteAfterClose(next: SplitLayout, ownerId: string, closedId: string, { onSelect, onAdoptRoute, onLeaveRoute }: RouteFollowers): void {
  const replacement = chatAfterClose(next, ownerId)
  if (replacement && onAdoptRoute && keepsChatlessPane(next, ownerId)) onAdoptRoute(replacement, next)
  else if (replacement) onSelect(replacement)
  // The route's last chat closed beside standalone tabs: the route has no chat left to name.
  else if (isChatTabId(closedId) && next.root) onLeaveRoute?.()
}

function useCloseTab(split: SplitLayoutControls, followers: RouteFollowers, onEmptied?: () => void) {
  const { layout } = split
  return useCallback((sessionId: string) => {
    if (!canCloseTab(layout, sessionId)) return
    const owner = groupOfSession(layout, sessionId)
    // The route is the focused pane's chat, which a document shown over it does not change. With a
    // pane that has no chat focused it is the working set's chat, so the route is that one's.
    const wasRoute = owner !== null && isRouteChat(layout, owner, sessionId)
    split.close(sessionId)
    const next = closeSession(layout, sessionId)
    // The last tab of the last pane: nothing is left to take the route, which the empty workspace leaves.
    if (owner && next.root === null && onEmptied) { onEmptied(); return }
    if (owner && wasRoute) followRouteAfterClose(next, owner.id, sessionId, followers)
  }, [followers, layout, onEmptied, split])
}

/** Activating a tab, or placing one (resolved on the layout it lands in): selectTab. */
function useSelectTab(split: SplitLayoutControls, onSelect: (sessionId: string) => void) {
  const { layout, show } = split
  return useCallback((tabId: string, after: SplitLayout = layout) => selectTab(after, tabId, show, onSelect), [layout, onSelect, show])
}

/** A document-only pane, by its pane key: under its strip, whether it holds one tab or several. */
function docPane(layout: SplitLayout, paneKey: string, groupStrip: (group: LayoutGroup) => ReactNode) {
  const group = findGroup(layout, groupIdsByPaneKey(layout).get(paneKey) ?? '')
  const doc = group ? parseDocTabId(group.activeTab) : null
  if (!group || !doc) return null
  const active = layout.focusedGroupId === group.id
  return <DocPane doc={doc} header={groupStrip(group)} active={active} />
}

/** Draws the strip of a group: its tabs as the strip shows them, its handlers, and the layout menu. A snap moves
 *  the pane's shown tab into a new pane, which takes focus: the route follows it, as a placement's does. */
function useGroupStrip({ split, lookup, closeTab, selectTab, renameChat }: {
  split: SplitLayoutControls
  lookup: (id: string) => PaneTabSession | undefined
  closeTab: (tabId: string) => void
  selectTab: (tabId: string, after?: SplitLayout) => void
  renameChat: (sessionId: string, title: string) => Promise<void>
}) {
  const { layout } = split
  // An app's tab is named and drawn from its row, which arrives after the layout is restored and changes with an edit.
  const apps = useAppDirectory()
  // A board's own tab is named after what it shows.
  const tabIds = groupsOf(layout).flatMap((group) => group.tabs)
  const named = useBoardTabNames(tabIds)
  // A note's tab takes its note's title and icon from the list the sidebar reads.
  const noteNamed = useNoteNames(tabIds)
  const callChatId = useLiveCallSessionId()
  return useCallback((group: LayoutGroup) => {
    const ops = { layout, place: split.place, close: closeTab, select: selectTab, keep: split.keep, pin: split.pin, unpin: split.unpin, duplicate: split.duplicate, rename: renameChat }
    const snapPane = (kind: SnapId, columns: number) => {
      const after = snapLayout(layout, group.id, kind, columns)
      if (after === layout) return
      split.snap(group.id, kind, columns)
      const front = focusedGroup(after)?.activeTab
      if (front) selectTab(front, after)
    }
    const tabs = paneTabItems(group, lookup, layout.pinned, layout.tabState).map((item) => markCallTab(noteNamed(named(item)), callChatId))
    return (
      <PaneTabStrip
        groupId={group.id}
        tabs={tabs}
        activeId={group.activeTab}
        focused={layout.focusedGroupId === group.id}
        layoutMenu={<LayoutMenu layout={layout} groupId={group.id} onSnap={snapPane} />}
        {...paneTabHandlers(group.id, ops, tabs)}
      />
    )
  }, [apps, callChatId, closeTab, layout, lookup, named, noteNamed, renameChat, selectTab, split])
}

/**
 * Mounts a PaneTabStrip in the title bar of every pane that belongs to a group, whether the group holds
 * one tab (a chat, a new chat, a document) or several, so a lone tab is dragged, closed and menu'd like
 * any other. A pane outside the layout (the "Open chat" picker) has no group and no strip.
 */
export function PaneTabsProvider({ split, onSelect, onAdoptRoute, onLeaveRoute, onEmptied, children }: PaneTabsProviderProps) {
  const { layout } = split
  const { mobile } = useChatViewport()
  // A board member's panes hold notes alone, and the sessions list and the roster are not theirs to ask for.
  const owner = useMember() === null
  const byId = useSessionsById(layout, mobile, owner)
  const employeeNames = useEmployeeNames(owner)
  const unread = useUnreadTracking(layout)

  const keep = useKeepRequests(layout, split.keep)
  const followers = useMemo<RouteFollowers>(() => ({ onSelect, onAdoptRoute, onLeaveRoute }), [onAdoptRoute, onLeaveRoute, onSelect])
  const closeTab = useCloseTab(split, followers, onEmptied)
  const selectChosenTab = useSelectTab(split, onSelect)
  const renameChat = useRenameChat()

  const lookup = useCallback((id: string) => tabSession(byId.get(id), employeeNames, unread), [byId, employeeNames, unread])
  const groupStrip = useGroupStrip({ split, lookup, closeTab, selectTab: selectChosenTab, renameChat })

  const binding = useMemo<PaneTabsBinding>(() => {
    return {
      hasStrips: hasPaneGroup(layout),
      keep,
      pin: split.pin,
      unpin: split.unpin,
      shownDoc: (paneTabId) => {
        const group = groupOfSession(layout, paneTabId)
        if (!group || paneSessionOf(group, layout.focusHistory) !== paneTabId) return null
        return parseDocTabId(group.activeTab)
      },
      renderStrip: (paneTabId) => {
        const group = groupOfSession(layout, paneTabId)
        return group ? groupStrip(group) : null
      },
      renderDocPane: (paneKey) => docPane(layout, paneKey, groupStrip),
    }
  }, [groupStrip, keep, layout, split])

  return <PaneTabsContext.Provider value={binding}>{children}</PaneTabsContext.Provider>
}
