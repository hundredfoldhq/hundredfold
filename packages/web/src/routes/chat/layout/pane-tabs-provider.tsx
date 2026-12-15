import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { PaneTabsContext, type PaneTabActions, type PaneTabsBinding, type PaneTitleDrag } from '@/components/chat/pane-tabs-context'
import { useOrg } from '@/hooks/use-employees'
import { useRenamedTitles, useSessions } from '@/hooks/use-sessions'
import { useGateway } from '@/hooks/use-gateway'
import type { Session } from '@/components/chat/session-signals'
import { safePaneTitle } from '@/components/chat/chat-pane-title-bar'
import { TERMINAL_AVATAR } from '@/components/ui/employee-avatar'
import { isTerminalSession } from '@/lib/terminal-session'
import { paneTabHandlers, paneTabItems, selectTab, type PaneTabSession } from './pane-tab-ops'
import { PaneTabStrip } from './pane-tab-strip'
import { closeSession, findGroup, focusedGroup, groupIdsByPaneKey, groupOfSession, groupsOf, hasTabbedGroup, paneSessionOf, routeSessionOf, workingSetFromLayout, type LayoutGroup, type SplitLayout } from './split-layout'
import { isChatTabId, parseDocTabId } from './tab-kind'
import { DocPane, DocPaneTitle } from './doc-pane'
import { canCloseTab, isPinned } from './pinned-tabs'
import { paneTabDragProps } from './pane-tab-dnd'
import type { SplitLayoutControls } from './use-split-working-set'
import { tabStatusOf } from './tab-status'
import { LayoutMenu } from './layout-menu'
import { snapLayout, type SnapId } from './layout-snap'
import { useTabUnreadCounts, useTrackTabUnread, type UnreadCounts } from './tab-unread'
import { useChatViewport } from '../use-chat-viewport'
import { useRenameChat } from './use-rename-chat'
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
function useSessionsById(layout: SplitLayout, mobile: boolean): ReadonlyMap<string, SessionRow> {
  const sessions = useSessions().data as SessionRow[] | undefined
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
function useEmployeeNames(): ReadonlyMap<string, string> {
  const { data: org } = useOrg()
  return useMemo(() => new Map((org?.employees ?? []).map((employee) => [employee.name, employee.displayName || employee.name])), [org])
}


/** What a tab's menu and a lone title bar's pin glyph act on, by tab id; null for a tab not in the layout. With no
 *  `closeTab` the tab cannot be closed from there (Close tab is not offered). */
function paneTabActions(layout: SplitLayout, split: SplitLayoutControls, closeTab: ((tabId: string) => void) | undefined, renameChat: (sessionId: string, title: string) => Promise<void>) {
  return (tabId: string): PaneTabActions | null => (groupOfSession(layout, tabId) ? {
    pinned: isPinned(layout, tabId),
    canClose: closeTab !== undefined && canCloseTab(layout, tabId),
    pin: () => split.pin(tabId),
    unpin: () => split.unpin(tabId),
    close: () => closeTab?.(tabId),
    // Only a chat's tab has a title of its own to change: it is its session's.
    rename: isChatTabId(tabId) ? (title) => renameChat(tabId, title) : undefined,
  } : null)
}

/**
 * The layout's tab actions by tab id, as the strips and title bars offer them. `close` is how a tab closes from
 * there; without it the actions offer no close, as for what names a tab from outside the panes (the consoles list).
 */
export function useLayoutTabActionsOf(split: SplitLayoutControls, close?: (tabId: string) => void): (tabId: string) => PaneTabActions | null {
  const renameChat = useRenameChat()
  return useMemo(() => paneTabActions(split.layout, split, close, renameChat), [close, renameChat, split])
}

interface PaneTabsProviderProps {
  split: SplitLayoutControls
  /** Closes every open tab; the pane bars carry it. Absent when there is nothing to close. */
  onCloseAll?: () => void
  /** Shows a session in its pane and moves the route to it. The grid's focus handler takes a pane
   * key, and a pane's key is its session id, so a tab's session id is a valid key here. */
  onSelect: (sessionId: string) => void
  /** The route's chat closed and only standalone tabs are left: the page leaves the route. */
  onLeaveRoute?: () => void
  /** The last tab of the last pane closed: the page shows the empty workspace, which leaves the route whatever it was on. */
  onEmptied?: () => void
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
/** Whether `sessionId` (a tab of `owner`) is the chat the route is on: its pane's, when that pane has
 * focus, or the working set's when a pane with no chat has it instead. */
function isRouteChat(layout: SplitLayout, owner: LayoutGroup, sessionId: string): boolean {
  const shownInFocused = layout.focusedGroupId === owner.id
    && (owner.activeTab === sessionId || paneSessionOf(owner, layout.focusHistory) === sessionId)
  return shownInFocused || workingSetFromLayout(layout).focusedId === sessionId
}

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

/** The route after a tab of `ownerId`'s pane that was the route's closed: the chat that takes its place, or off the route when none is left beside standalone tabs. */
function followRouteAfterClose(next: SplitLayout, ownerId: string, closedId: string, onSelect: (sessionId: string) => void, onLeaveRoute?: () => void): void {
  const replacement = chatAfterClose(next, ownerId)
  if (replacement) onSelect(replacement)
  // The route's last chat closed beside standalone tabs: the route has no chat left to name.
  else if (isChatTabId(closedId) && next.root) onLeaveRoute?.()
}

function useCloseTab(split: SplitLayoutControls, onSelect: (sessionId: string) => void, onLeaveRoute?: () => void, onEmptied?: () => void) {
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
    if (owner && wasRoute) followRouteAfterClose(next, owner.id, sessionId, onSelect, onLeaveRoute)
  }, [layout, onEmptied, onLeaveRoute, onSelect, split])
}

/** Activating a tab, or placing one (resolved on the layout it lands in): selectTab. */
function useSelectTab(split: SplitLayoutControls, onSelect: (sessionId: string) => void) {
  const { layout, show } = split
  return useCallback((tabId: string, after: SplitLayout = layout) => selectTab(after, tabId, show, onSelect), [layout, onSelect, show])
}

/** The drag a lone pane's title bar carries: its tab's, as the strip would start it. A drag that
 *  starts in something portaled out of the bar (a menu) bubbles here through React, and is not one. */
function titleDragFor(group: LayoutGroup, tabId: string): PaneTitleDrag {
  const { onDragStart, onDragEnd } = paneTabDragProps({ groupId: group.id, tabId })
  return {
    draggable: true,
    onDragStart: (event) => { if (event.currentTarget.contains(event.target as Node)) onDragStart(event) },
    onDragEnd,
  }
}

/** A document-only pane, by its pane key: under its strip, or alone under a title bar that drags it. */
function docPane(layout: SplitLayout, paneKey: string, groupStrip: (group: LayoutGroup) => ReactNode, closeTab: (tabId: string) => void, tabActions: (tabId: string) => PaneTabActions | null) {
  const group = findGroup(layout, groupIdsByPaneKey(layout).get(paneKey) ?? '')
  const doc = group ? parseDocTabId(group.activeTab) : null
  if (!group || !doc) return null
  const active = layout.focusedGroupId === group.id
  const drag = titleDragFor(group, group.activeTab)
  const header = group.tabs.length >= 2
    ? groupStrip(group)
    : <DocPaneTitle doc={doc} active={active} drag={drag} actions={tabActions(group.activeTab)} onClose={() => closeTab(group.activeTab)} />
  return <DocPane doc={doc} header={header} active={active} />
}

/** Draws the strip of a group: its tabs as the strip shows them, its handlers, and the layout menu. A snap moves
 *  the pane's shown tab into a new pane, which takes focus: the route follows it, as a placement's does. */
function useGroupStrip({ split, lookup, closeTab, selectTab, renameChat, onCloseAll }: {
  split: SplitLayoutControls
  lookup: (id: string) => PaneTabSession | undefined
  closeTab: (tabId: string) => void
  selectTab: (tabId: string, after?: SplitLayout) => void
  renameChat: (sessionId: string, title: string) => Promise<void>
  onCloseAll?: () => void
}) {
  const { layout } = split
  return useCallback((group: LayoutGroup) => {
    const ops = { layout, place: split.place, close: closeTab, select: selectTab, keep: split.keep, pin: split.pin, unpin: split.unpin, rename: renameChat }
    const snapPane = (kind: SnapId, columns: number) => {
      const after = snapLayout(layout, group.id, kind, columns)
      if (after === layout) return
      split.snap(group.id, kind, columns)
      const front = focusedGroup(after)?.activeTab
      if (front) selectTab(front, after)
    }
    const tabs = paneTabItems(group, lookup, layout.pinned, layout.tabState)
    return (
      <PaneTabStrip
        groupId={group.id}
        tabs={tabs}
        activeId={group.activeTab}
        focused={layout.focusedGroupId === group.id}
        onCloseAll={onCloseAll}
        layoutMenu={<LayoutMenu layout={layout} groupId={group.id} onSnap={snapPane} />}
        {...paneTabHandlers(group.id, ops, tabs)}
      />
    )
  }, [closeTab, layout, lookup, onCloseAll, renameChat, selectTab, split])
}

/**
 * Mounts a PaneTabStrip in the title bar of every pane whose group holds more than one tab, and only
 * those: a pane holding one tab (a chat, a new chat, a document) shows its plain title bar instead,
 * which drags that tab as a strip would.
 */
export function PaneTabsProvider({ split, onSelect, onCloseAll, onLeaveRoute, onEmptied, children }: PaneTabsProviderProps) {
  const { layout } = split
  const { mobile } = useChatViewport()
  const byId = useSessionsById(layout, mobile)
  const employeeNames = useEmployeeNames()
  const unread = useUnreadTracking(layout)

  const keep = useKeepRequests(layout, split.keep)
  const closeTab = useCloseTab(split, onSelect, onLeaveRoute, onEmptied)
  const selectChosenTab = useSelectTab(split, onSelect)
  const renameChat = useRenameChat()

  const lookup = useCallback((id: string) => tabSession(byId.get(id), employeeNames, unread), [byId, employeeNames, unread])
  const groupStrip = useGroupStrip({ split, lookup, closeTab, selectTab: selectChosenTab, renameChat, onCloseAll })
  const tabActions = useLayoutTabActionsOf(split, closeTab)

  const binding = useMemo<PaneTabsBinding>(() => ({
    hasStrips: hasTabbedGroup(layout),
    closeAll: onCloseAll,
    keep,
    closable: (sessionId) => canCloseTab(layout, sessionId),
    pin: split.pin,
    unpin: split.unpin,
    tabActions,
    shownDoc: (paneTabId) => {
      const group = groupOfSession(layout, paneTabId)
      if (!group || paneSessionOf(group, layout.focusHistory) !== paneTabId) return null
      return parseDocTabId(group.activeTab)
    },
    renderStrip: (paneTabId) => {
      const group = groupOfSession(layout, paneTabId)
      return group && group.tabs.length >= 2 ? groupStrip(group) : null
    },
    titleDrag: (paneTabId) => {
      const group = groupOfSession(layout, paneTabId)
      return group && group.tabs.length === 1 ? titleDragFor(group, paneTabId) : null
    },
    renderDocPane: (paneKey) => docPane(layout, paneKey, groupStrip, closeTab, tabActions),
  }), [closeTab, groupStrip, keep, layout, onCloseAll, split, tabActions])

  return <PaneTabsContext.Provider value={binding}>{children}</PaneTabsContext.Provider>
}
