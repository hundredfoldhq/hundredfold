import { useState, useCallback, useEffect, useRef, useMemo, Suspense } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { isTabLayoutWidth } from '@/lib/tab-layout-width'
import {
  initialMobileView,
  parseThreadOrigin,
  selectedDelegatedActivityFromList,
  sessionPath,
  threadOriginLabel,
  type ThreadOrigin,
} from '@/components/chat/chat-route-helpers'
import { useGateway } from '@/hooks/use-gateway'
import { useModelRegistry } from '@/hooks/use-model-registry'
import { useOrg } from '@/hooks/use-employees'
import { PageLayout } from '@/components/page-layout'
import { ChatSidebar, type SidebarOrder } from '@/components/chat/chat-sidebar'
import { newestVisibleSessionId, opensByItself } from '@/components/chat/session-sources'
import { NavRibbon } from '@/components/pill-nav'
import { MobileTabBar } from '@/components/chat/mobile-tab-bar'
import { readAnchorFromDom, type ReadAnchor } from '@/components/chat/transcript-virtualizer'
import { cliUnavailableTitle, viewSwitchLockedEngine, viewSwitchLockedTitle } from '@/components/chat/chat-pane-title-bar'
import type { CommsPeekData } from '@/components/chat/thread-peek'
import { ChatErrorBoundary } from './chat-error-boundary'
import { ChatHeaderMenu } from './chat-header-menu'
import { MultiChatGrid } from './multi-chat-grid'
import { deriveChatGridIds } from './grid-placement'
import { usePaneIdentity } from './pane-identity'
import { useChatPaneState } from './use-chat-pane-state'
import { SplitChatGrid, SplitDropOverlay, SplitGridContext, TODOS_TAB_ID, canCloseTab, closeAllUnpinned, closeSession, groupOfSession, keepsChatlessPane, closeOtherUnpinned, closedTabs, loadsEmptyWorkspace, focusedGroupTabs, hasPaneGroup, hasOtherUnpinnedTabs, hasUnpinnedTabs, holdsAfterClose, isChatTabId, isChatlessLayout, isPinned, loadsChatless, pinnedChats, routeChatForDocOpen, routeChatForTodoBoardOpen, selectTab, tabBesidePinned, todosTabFocused, workingSetFromLayout, useSplitGridAdd, useSplitGridWorkspace } from './layout'
import { ChatPageHeader } from './chat-page-header'
import { currentWindowChromeKind } from '@/components/shell/window-chrome/window-chrome'
import { SidebarColumn } from './sidebar-column'
import { chatHeaderEmployee, chatHeaderEmployeeLine, chatHeaderTitle } from './header-title'
import { frontChat } from './front-chat'
import { TODOS_TAB_TITLE, isNewChatTabId, parseNewChatTabId } from './layout/tab-kind'
import { PhoneTabView, usePhoneWorkspace } from './phone-workspace'
import { adjacentSessionId } from './session-navigation'
import { usePaneSessionActions } from './use-pane-session-actions'
import { useCopyFeedback, type CopyTarget } from './use-copy-feedback'
import { useSessionLifecycleActions } from './use-session-lifecycle-actions'
import { useChatTabSync } from './use-chat-tab-sync'
import { useRouteSelection, useRouteTabs } from './use-route-tabs'
import { useEmptyWorkspace } from './use-empty-workspace'
import { EmptyWorkspace } from '@/components/chat/empty-workspace'
import { toggleWorkspaceSidebar, useWorkspaceSection } from './use-workspace-section'
import { consoleParentChat } from './console-parent-chat'
import { ConsolesSidebar } from '@/components/consoles/consoles-sidebar'
import { listAsked, useDeleteFromPhoneConsoles, usePhoneConsoles } from '@/components/consoles/use-phone-consoles'
import { useIsConsole } from '@/components/consoles/use-is-console'
import { focusedTab } from './layout/route-tab'
import type { SplitLayout } from './layout/split-layout'
import { tabPath } from '@/components/shell/tabs/registry'
import { CHATS_SECTION, ShellSectionProvider } from '@/components/shell/shell-section'
import { TabHostContext, TabStateContext } from '@/components/shell/tabs/tab-state'
import { LayoutTabActionsContext } from '@/components/chat/pane-tabs-context'
import { routeAfterClose, useLayoutTabActionsOf } from './layout/pane-tabs-provider'
import { LayoutOpenProviders, type OpenFile } from '@/components/chat/file-open-context'
import { desktopTabCommands } from './desktop-tab-shortcuts'
import { useEmployeeDeepLink, useNewChatTabHandlers, useNewChatTabOpener, sessionListFailed, useViewOpenIntent, useViewTabOpener, useSubagentTabOpener, usePageTodoBoardTabOpener, useTodoTabOpener, useBoardTabs } from './use-layout-tab-openers'
import { useTodosTabPage } from './use-todos-tab-page'
import { useChatTabs, type ChatTab } from '@/hooks/use-chat-tabs'
import { invalidateLiveSessionSnapshot } from '@/hooks/use-live-session'
import { runCommand, useRegisterCommands } from '@/lib/commands'
import { useTabPaneCommands } from './use-tab-pane-commands'
import { requestGatewaySwitcher } from '@/components/workspaces/gateway-switcher-request'

/** The chat list eases its width open over 200ms (sidebar-column.tsx), and its switcher is out of reach until it has. */
const LIST_UNFOLD_MS = 250
import { closeShortcutOverlay, isShortcutOverlayOpen } from '@/lib/shortcut-overlay-store'
import { useDuplicateSession, useSessions } from '@/hooks/use-sessions'
import type { Message } from '@/lib/conversations'
import type { GatewayFileRef } from '@/lib/gateway-file'
import { useSettings } from '@/routes/settings-provider'
import { useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query-keys'
import { askConfirm } from '@/lib/ask'
import { raiseNotice } from '@/lib/notices'
import { cn } from '@/lib/utils'
import type { ViewMode } from '@/lib/view-mode'
import type { GatewayEvent } from '@hundredfold/gateway-events'
import { shareDebugLog, clearDebugLog } from '@/lib/debug-log'
import { PRODUCT_NAME } from "@/lib/brand"
import { hasCalendarOpenIntent, hasTodosOpenIntent, todoBoardOpenIntent } from '@/lib/todos-tab-entry'
import { setTodosTabFocused } from '@/lib/todos-tab-focus'
import { NavSurfaceProvider } from '@/components/nav-surface'
import { keyboardOnTabStrip } from '@/components/chat/strip-keyboard-focus'

/** An attribute value safe inside a `[name="…"]` selector. */
function escapeAttributeValue(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&')
}

export default function ChatPageWrapper() {
  return (
    <ChatErrorBoundary>
      <Suspense fallback={
        <PageLayout>
          <div className="flex h-full items-center justify-center text-muted-foreground">
            Loading...
          </div>
        </PageLayout>
      }>
        <ChatPage />
      </Suspense>
    </ChatErrorBoundary>
  )
}

function ChatPage() {
  const { settings } = useSettings()
  const portalName = settings.portalName ?? PRODUCT_NAME
  const orgQuery = useOrg()
  const [pickedEmployee, setPickedEmployee] = useState<{ paneKey: string; employee: string | null } | null>(null)
  // The URL is the single source of truth for the selected session
  // (`/?session=<id>`) — selecting is a navigation, so browser back/forward
  // walk the session trail, refresh restores the thread, and links carry it.
  // A thread drill-in's history entry also carries its origin (the back chip);
  // Hundredfold ships in chrome-less Tauri shells, so every drill-in needs an in-app
  // way back while browser back keeps working on the web.
  const location = useLocation()
  const navigate = useNavigate()
  const navigationType = useNavigationType()
  // On any other address (a page tab in front) the page keeps the chat it had: use-route-tabs.ts.
  const { onChatRoute, selectedId, keptChat, setKeptChat } = useRouteSelection(location)
  const onChatRouteRef = useRef(onChatRoute)
  onChatRouteRef.current = onChatRoute
  const threadOrigin = useMemo(() => parseThreadOrigin(location.state), [location.state])
  const selectedIdRef = useRef<string | null>(selectedId)
  const preservePaneFocusRef = useRef<string | null>(null)
  useEffect(() => { selectedIdRef.current = selectedId }, [selectedId])
  // Router location updates are React TRANSITIONS (react-router wraps them in
  // startTransition), so our own urgent state (openTab, closeTab) can commit a
  // frame BEFORE the URL. While one of our navigations is in flight, the
  // tab→URL reconciler must stand down or it re-navigates against the stale
  // URL and clobbers the entry (state included). undefined = nothing pending.
  const pendingNavRef = useRef<string | null | undefined>(undefined)
  // A navigation there and back changes no chat, so the sync of a landed chat does not run to drop its mark.
  useEffect(() => { if (selectedId && pendingNavRef.current === selectedId) pendingNavRef.current = undefined }, [location.key, selectedId])
  // Mobile opens on the PANE when the URL already names a tab (a chat's `/?session=`, a page's own address: refresh,
  // deep link, direct open; the More sheet opens over it) and on the LIST for bare `/` — the pane derives from the
  // URL at mount, not only from tap events.
  const [mobileView, setMobileView] = useState<'sidebar' | 'chat'>(
    () => (onChatRoute ? initialMobileView(location.search) : 'chat'),
  )
  // Sibling sessions for the currently selected employee (empty if direct/single session)
  const [, setEmployeeSessions] = useState<Array<{ id: string; title?: string; lastActivity?: string; createdAt?: string }>>([])
  // When true, user explicitly started a new chat — don't auto-select first session
  // Also the state of a page that opens on standalone tabs alone (the Todos tab), which has no chat to
  // auto-select: the newest chat stays closed, as it does once the last chat is closed beside that tab.
  // A page opened at another address (a page tab) names no chat either: the page takes the chat its tab covers.
  const newChatIntentRef = useRef(!onChatRoute || loadsChatless(location.search, typeof window === 'undefined' ? null : window.localStorage)
    // A window left on the empty workspace stays there on a reload: the newest chat is not opened over it.
    || loadsEmptyWorkspace(location.search, typeof window === 'undefined' ? null : window.localStorage, typeof window === 'undefined' ? 0 : window.innerWidth))
  // A link to the Todos or calendar tab, or to a Todo's sub-board as a tab, names no chat, and nothing the page would select belongs in front of it.
  if (!selectedId && (hasTodosOpenIntent(location.search) || hasCalendarOpenIntent(location.search) || todoBoardOpenIntent(location.search))) newChatIntentRef.current = true
  // Employee to preselect for a brand-new chat (contacting a session-less
  // employee from the sidebar, or via an ?employee= deep-link). Null = none.
  const [pendingEmployee, setPendingEmployee] = useState<string | null>(null)
  const sessionsQuery = useSessions()
  // Which pane the route shows, when it may show it, and the optimistic bubble handed to the session the pane creates.
  const { paneKey, committedId, awaitingOpen, heldId, pendingMessage, paneSlotRef, revealSelection, adoptSession, startComposer } = usePaneIdentity(selectedId, pendingEmployee, { newChatIntent: newChatIntentRef.current, sessionsPending: sessionsQuery.isPending, sessionCount: sessionsQuery.data?.filter(opensByItself).length ?? 0 })
  const { workingSet, gridPicker, gridState, releaseMobilePicker } = useSplitGridWorkspace(committedId, sessionsQuery.data, heldId)
  const { viewport, focusedSessionId, gridPaneKeys } = gridState
  // The window the last tab was closed in: no pane, no composer, a screen to start from (use-empty-workspace.ts).
  const emptyWorkspace = useEmptyWorkspace({ layoutEmpty: workingSet.split.layout.root === null, hydrated: workingSet.hydrated, selectedId, committedId, wide: !viewport.mobile })
  // The list is in front from the commit that lands on an address asking for it (More's Consoles or Chat): the
  // request's own effect puts it there a commit later, and the bare address must not be moved to the page behind it meanwhile.
  const { routeTab } = useRouteTabs({ location, navigate, workingSet, listShown: viewport.mobile && (mobileView === 'sidebar' || listAsked(location.state)), pendingNavRef, keptChat, setKeptChat })
  const { adoptRouteChat } = workingSet
  const focusedTabId = focusedTab(workingSet.split.layout)?.tabId ?? null
  // A new chat's tab, or the "Open chat" picker, which a phone-width window draws over the chat though it is no tab.
  const newChatInFront = (viewport.mobile ? gridPicker.paneKey : null) ?? (focusedTabId && isNewChatTabId(focusedTabId) ? focusedTabId : null)
  const frontChatId = newChatInFront ? null : frontChat(workingSet.split.layout, viewport.mobile, focusedSessionId)
  const paneState = useChatPaneState(committedId, focusedSessionId, newChatInFront)
  const sessionMeta = paneState.meta
  // Show-both: the slim nav ribbon is always mounted (desktop); only the chat
  // list folds. The ribbon's top toggle drives listOpen (persisted), so nav
  // never leaves the rail. There is no list⇄nav swap any more.
  const [listOpen, setListOpen] = useState<boolean>(() => {
    try { return localStorage.getItem('hundredfold-chat-list-open') !== 'false' } catch { return true }
  })
  const persistListOpen = useCallback((next: boolean) => {
    try { localStorage.setItem('hundredfold-chat-list-open', String(next)) } catch { /* ignore */ }
  }, [])
  const toggleList = useCallback(() => {
    setListOpen((prev) => { const next = !prev; persistListOpen(next); return next })
  }, [persistListOpen])
  // The edge's drag-to-collapse/reopen and the ribbon toggle share one persisted open state.
  const setListOpenFromDrag = useCallback((next: boolean) => {
    setListOpen((prev) => { if (prev === next) return prev; persistListOpen(next); return next })
  }, [persistListOpen])
  // The rail's section (plan D10): the chat list shows for Chats, the consoles list for Consoles; a page is no section.
  const showChatList = useCallback(() => setListOpenFromDrag(true), [setListOpenFromDrag])
  const shellSection = useWorkspaceSection(location, workingSet.split.layout, showChatList)
  const tabHost = useMemo(() => ({ focusedTabId, setTabState: workingSet.setTabState, show: workingSet.split.show, keep: workingSet.split.keep }), [focusedTabId, workingSet.setTabState, workingSet.split.show, workingSet.split.keep])
  const chatsSection = shellSection.section === CHATS_SECTION
  // The ribbon's toggle folds the sidebar the section shows.
  const toggleSidebar = useCallback(() => toggleWorkspaceSidebar(shellSection, toggleList), [shellSection, toggleList])
  const sessionScrollRef = useRef(new Map<string, number>())
  // Beside the number, never instead of it: an unwindowed transcript restores exactly by `scrollTop`.
  const sessionAnchorRef = useRef(new Map<string, ReadAnchor>())
  const saveReadPosition = useCallback((sessionId: string, scroller: HTMLElement) => {
    sessionScrollRef.current.set(sessionId, scroller.scrollTop)
    const anchor = readAnchorFromDom(scroller)
    if (anchor) sessionAnchorRef.current.set(sessionId, anchor)
    else sessionAnchorRef.current.delete(sessionId)
  }, [])

  const viewMode = paneState.viewMode
  const [showMoreMenu, setShowMoreMenu] = useState(false)
  const { copyToClipboard, copyChat } = useCopyFeedback()
  const copyFromHeader = useCallback((text: string, target: CopyTarget) => {
    copyToClipboard(text, target); setShowMoreMenu(false)
  }, [copyToClipboard])
  const { connectionSeq, skillsVersion, subscribe } = useGateway()
  const { data: engineRegistry } = useModelRegistry() // PTY capability per engine — drives the CLI view toggle
  const chatTabs = useChatTabs()
  // A deleted or archived chat leaves with the documents beside it (closeVanishedChat); a user's close is handleRemovePane's.
  const removeWorkingSetPane = workingSet.vanish
  const closeSessionTab = chatTabs.closeTabBySessionId
  // Bulk archive/delete removes many sessions at once. Per-id navigation is not
  // wanted (the operator is culling a list, not switching chats), but a pane or
  // tab still holding a removed session would go stale, so close each one; the
  // route follows the active tab if it was among them.
  //
  // A pane still showing a removed session can take focus after the removal (the composer's
  // focus after a switch lands a frame late), and focus selects the pane's chat: that reopened
  // the closed tab and pulled the route back. So the ids removed here are remembered until an
  // explicit selection opens one again, and a pane's own focus does not select them.
  const removedSessionIdsRef = useRef(new Set<string>())
  // The bulk archive can land between a select and the route committing it, so the
  // navigation in flight names a chat that is already gone. That commit is not a new
  // arrival: it must not clear the removed mark or open the tab back up.
  const overtakenSelectionRef = useRef<string | null>(null)
  const handleSessionsRemoved = useCallback((ids: string[]) => {
    for (const id of ids) {
      removedSessionIdsRef.current.add(id)
      closedTabs.forget(id)
      if (pendingNavRef.current === id) overtakenSelectionRef.current = id
      removeWorkingSetPane(id); closeSessionTab(id)
    }
  }, [closeSessionTab, removeWorkingSetPane])
  const duplicateSessionMutation = useDuplicateSession()
  const focusedDelegatedActivity = useMemo(
    () => selectedDelegatedActivityFromList(sessionsQuery.data, focusedSessionId),
    [focusedSessionId, sessionsQuery.data],
  )
  const qc = useQueryClient()
  const sidebarOrderRef = useRef<SidebarOrder>({ sessionIds: [], employeeNames: [], employeeSessionMap: {} })
  const handleOrderComputed = useCallback((order: SidebarOrder) => { sidebarOrderRef.current = order }, [])


  // D4: open the palette (Quick Open) from the ⋯ menu. Desktop lost its only visible search entry when
  // the header became pills; this restores it. The command is the app shell's (components/app-commands.tsx).
  const openGlobalSearch = useCallback(() => {
    setShowMoreMenu(false)
    runCommand('quick-open')
  }, [])

  // Update tab label/status when session meta changes.
  // Guarded by `sessionMeta.sessionId === selectedId` so we never cross-write
  // the previous session's meta onto the newly active tab during a switch
  // (a switch remounts ChatPane, which re-emits meta).
  const { updateTabStatus, closeTabBySessionId } = chatTabs
  useEffect(() => {
    if (!selectedId || !sessionMeta) return
    if (sessionMeta.sessionId !== selectedId) return
    updateTabStatus(selectedId, {
      label: sessionMeta.title || sessionMeta.employee || portalName,
      employeeName: sessionMeta.employee || undefined,
    })
  }, [selectedId, sessionMeta, portalName, updateTabStatus])

  // Subscribe to session lifecycle events so chat tabs reflect real-time
  // running/idle/error status, get their label updated on rename, and close
  // automatically when the underlying session is deleted (e.g. from sidebar
  // bulk-delete or another client). Without this, `status: 'running'` set by
  // handleSessionCreated never flips back, leaving a stale blue dot.
  useEffect(() => {
    const unsub = subscribe((frame: GatewayEvent) => {
      const { event, payload } = frame
      const p = (payload || {}) as { sessionId?: string; title?: string }
      const sid = p.sessionId
      if (!sid) return
      switch (event) {
        case 'session:started':
          updateTabStatus(sid, { status: 'running' })
          break
        case 'session:completed':
        case 'session:stopped':
          updateTabStatus(sid, { status: 'idle' })
          break
        case 'session:deleted':
          closedTabs.forget(sid)
          closeTabBySessionId(sid)
          break
        case 'session:updated':
          // Gateway currently emits {sessionId} only — handle title defensively
          // in case future emitters carry it. Stale labels after rename are
          // also reconciled via the useSessions() effect below.
          if (p.title) updateTabStatus(sid, { label: p.title })
          break
        default:
          return
      }
      // Every event above changed the session, so its snapshot is dropped: one
      // that changed while no pane for it was mounted — a child that STARTED
      // while its peek was closed included — takes a cold fetch on the next
      // visit instead of trusting a stale snapshot. The MOUNTED pane is
      // unaffected: it heard the same event and rewrites its own snapshot.
      invalidateLiveSessionSnapshot(sid)
    })
    return unsub
  }, [subscribe, updateTabStatus, closeTabBySessionId])

  // Tabs follow the list's status and titles; a tab the list does not carry is looked up, not dropped.
  useChatTabSync(chatTabs, sessionsQuery.data as Parameters<typeof useChatTabSync>[1])

  const handleEmployeeSessionsAvailable = useCallback(
    (sessions: Array<{ id: string; title?: string; lastActivity?: string; createdAt?: string }>) => {
      setEmployeeSessions(sessions.length > 1 ? sessions : [])
    },
    []
  )

  // The single session-navigation helper — every selection funnels here
  // (sidebar, open-thread jumps, keyboard nav, tab shortcuts). User-initiated
  // selections PUSH a history entry; system-initiated callers (auto-select,
  // tab restore) pass `replace`. `from` is a drill-in's origin, carried in
  // history state for the back chip.
  const handleSelect = useCallback(
    (id: string, opts?: { navigateMobile?: boolean; replace?: boolean; from?: ThreadOrigin; overtake?: boolean }) => {
      removedSessionIdsRef.current.delete(id)
      // A fresh selection supersedes any archive that overtook an earlier one.
      overtakenSelectionRef.current = null
      const currentId = selectedIdRef.current
      const currentScroller = document.querySelector<HTMLElement>('.chat-messages-scroll') // display-toggled away on a phone, where it reports scrollTop 0
      if (currentId && currentScroller?.clientHeight) saveReadPosition(currentId, currentScroller)
      newChatIntentRef.current = false; releaseMobilePicker()
      // On mobile, opening a session pushes from the list into the thread, and the
      // pane arrives with it (see revealSelection). The one exception is the
      // background auto-select of the most-recent session (handleSessionsLoaded):
      // it primes selectedId for the desktop thread but must NOT drop a phone user
      // into a chat when they tapped the Chat tab — always the LIST (GRS-023).
      if (opts?.navigateMobile !== false) { revealSelection(id); setMobileView('chat') }
      // Open a tab — label will be updated once session meta loads
      chatTabs.openTab({ sessionId: id, label: 'Loading...', status: 'idle', unread: false })
      // A page tab in front stays there through a pick nobody made in person (a replace: the page settling on a
      // chat, a close's fallout): the page keeps that chat as its own, quietly, and the address stays the page's.
      if (!onChatRouteRef.current && opts?.replace) {
        if (id !== selectedIdRef.current) { adoptRouteChat(id); setKeptChat(id) }
        return
      }
      // Skip when already selected — and dedupe PUSH re-fires while the same
      // navigation is still in flight (double-click, repeated auto-select).
      // REPLACE navigations pass through: they are idempotent, and the delete
      // routine pre-claims the sentinel before issuing its replace.
      // Off the chat route (a page tab in front) the page's own chat is not the address: choosing it is a navigation too.
      if ((id !== selectedIdRef.current || !onChatRouteRef.current || opts?.overtake) && (opts?.replace || pendingNavRef.current !== id)) {
        pendingNavRef.current = id
        navigate(sessionPath(id), {
          replace: opts?.replace,
          state: opts?.from ? { from: opts.from } : undefined,
        })
      }
    },
    [adoptRouteChat, chatTabs, navigate, releaseMobilePicker, revealSelection, saveReadPosition, setKeptChat]
  )

  // A close that left its pane with only documents (`after`): the focus stays on that pane, so the next close is its own.
  // The page keeps `sessionId` as its chat without the layout opening it where the operator is looking
  // (useFollowCommitted), and its composer does not take the keyboard (that would select its pane). The address
  // follows the tab left in front: its own when it has one (a Todo, a page), so the chat route never names a chat
  // over it (which would bring that chat in front, use-route-tabs.ts); else the chat route on `sessionId`.
  const adoptAfterClose = useCallback((sessionId: string, after: SplitLayout) => {
    if (sessionId !== selectedIdRef.current) {
      adoptRouteChat(sessionId)
      preservePaneFocusRef.current = sessionId
    }
    const front = focusedTab(after)
    const own = front ? tabPath(front.tabId, front.state) : null
    if (own && onChatRouteRef.current) {
      setKeptChat(sessionId)
      navigate(own, { replace: true })
      return
    }
    handleSelect(sessionId, { replace: true, navigateMobile: false })
  }, [adoptRouteChat, handleSelect, navigate, setKeptChat])

  // `overtake`: the move also replaces a navigation still on its way to another chat, even back to the committed one.
  const handleFocusPane = useCallback((sessionId: string, overtake = false) => {
    workingSet.focus(sessionId)
    const overtaking = overtake && typeof pendingNavRef.current === 'string' && pendingNavRef.current !== sessionId
    if (sessionId !== selectedIdRef.current || overtaking) {
      preservePaneFocusRef.current = sessionId
      handleSelect(sessionId, { navigateMobile: false, overtake: overtaking })
    }
  }, [handleSelect, workingSet])

  // Focus that reaches a pane itself, as opposed to a deliberate move to a chat (the next/previous
  // shortcut, closing a pane): a pane for a chat removed in bulk is not a selection.
  const handlePaneFocus = useCallback((sessionId: string) => {
    if (!removedSessionIdsRef.current.has(sessionId)) handleFocusPane(sessionId)
  }, [handleFocusPane])

  // A pane command's move, which it repeats while it holds the keyboard there. A palette handing focus back to the old
  // pane starts a navigation to it, and the router may not have committed it when the command takes the focus back.
  // Clicks and focus events do not overtake: a click that opened another chat also reaches its own pane.
  const handleCommandPaneFocus = useCallback((sessionId: string) => {
    if (!removedSessionIdsRef.current.has(sessionId)) handleFocusPane(sessionId, true)
  }, [handleFocusPane])

  // A focus event on the pane held in front is not a move to another chat: while the route holds the
  // chat it left for a chat the layout has yet to open (selection-commit.ts), the old pane stays in
  // front and a pending composer auto-focus lands on it; selecting it here would drag the address back
  // and cancel the chosen chat. Commands that move to a chat do not come through here.
  const handleGridPaneFocus = useCallback((sessionId: string) => {
    if (heldId !== null && sessionId === committedId) return
    handlePaneFocus(sessionId)
  }, [committedId, handlePaneFocus, heldId])

  // A strip tab chosen is shown, as a chat chosen from the list is: from a page in front it is the way back to the chat.
  const handleMobileWorkingSetSelect = useCallback((sessionId: string) => {
    workingSet.split.show(sessionId)
    handleSelect(sessionId, { navigateMobile: false })
  }, [handleSelect, workingSet.split])

  // A chat pressed on the phone's strip. The chat the page already keeps (a page in front of it) is shown, and the
  // address follows it (use-route-tabs.ts): choosing it again would leave the page's navigation marked in flight.
  const selectPhoneChat = useCallback((sessionId: string) => {
    if (sessionId !== selectedIdRef.current) return handleMobileWorkingSetSelect(sessionId)
    workingSet.split.show(sessionId)
  }, [handleMobileWorkingSetSelect, workingSet.split])

  // On a phone an address a tab owns (a link, the bottom bar, the More sheet, Back) puts the pane in front of the list.
  const routeTabId = routeTab?.tabId ?? null
  useEffect(() => {
    if (routeTabId && viewport.mobile) setMobileView('chat')
  }, [routeTabId, location.key, viewport.mobile])

  const gridAdd = useSplitGridAdd(workingSet, selectedId, handleSelect, { primaryPaneKey: paneKey, committedSessionId: committedId, pickerPaneKey: gridPicker.paneKey, viewport })
  // URL → tab/intent sync: covers selections that did NOT come through
  // handleSelect — back/forward (POP), deep links, manual URL edits. openTab
  // dedupes and bails when already active, so re-running after a handleSelect
  // push is a no-op.
  const didMountRef = useRef(false)
  useEffect(() => {
    // A run is a navigation landing, apart from the first, which is the page mounting: its POP is the initial load,
    // not back/forward, and nothing of ours has landed. Effects run a task after their commit, so a reader's tap can
    // be handled in between: its navigation stays marked in flight, or the tab→URL reconciler picks the tapped chat
    // again as one nobody asked for. Only a reader picks a chat that early: the page's own pick waits for its tabs
    // (handleSessionsLoaded).
    if (didMountRef.current || typeof pendingNavRef.current !== 'string') pendingNavRef.current = undefined
    // A commit the bulk archive overtook names a chat that is already gone, so it is
    // not an arrival: it must not clear the removed mark or open the tab back up.
    // The route follows the active tab instead — the step the tab→URL reconciler
    // would have taken had this commit not moved the URL out from under it. A POP is
    // never that push, so back/forward to the chat still re-opens it as before.
    const overtaken = overtakenSelectionRef.current
    overtakenSelectionRef.current = null
    if (selectedId && overtaken === selectedId && navigationType !== 'POP') {
      const at = chatTabs.activeTab
      didMountRef.current = true
      if (at && at.kind === 'session') {
        handleSelect(at.sessionId, { replace: true, navigateMobile: false })
      } else if (!at) {
        pendingNavRef.current = null
        navigate('/', { replace: true })
      }
      return
    }
    if (selectedId) {
      newChatIntentRef.current = false
      removedSessionIdsRef.current.delete(selectedId) // the route came to it again (back, deep link)
      chatTabs.openTab({ sessionId: selectedId, label: 'Loading...', status: 'idle', unread: false })
    } else if (didMountRef.current) {
      // Landed on bare `/` mid-session. On history traversal, arm the new-chat
      // intent so the auto-select can't hijack the back button — and on mobile,
      // "before any selection" means the chat LIST, so land there. An address a
      // tab owns (a page, the board) names no chat either, but it is that tab.
      if (navigationType === 'POP') {
        newChatIntentRef.current = true
        if (onChatRouteRef.current) setMobileView('sidebar')
      }
      chatTabs.clearActiveTab()
    }
    didMountRef.current = true
    // openTab/clearActiveTab are stable; depending on the whole chatTabs memo
    // would re-fire this on every tab mutation.
  }, [selectedId, navigationType, chatTabs.openTab, chatTabs.clearActiveTab])

  // Auto-focus the input on any session change (sidebar click, tab switch,
  // keyboard nav, "+ New"). The bump lands after ChatPane has settled, so it
  // reaches the ChatInput whether the pane remounted or adopted the session.
  // Not while the keyboard walks a tab strip: the arrows move from tab to tab,
  // and a composer taking focus at each chat would end the walk.
  useEffect(() => {
    if (typeof window !== 'undefined' && !isTabLayoutWidth(window.innerWidth)) return
    if (keyboardOnTabStrip(document.activeElement)) return
    if (preservePaneFocusRef.current) {
      const shouldPreserve = preservePaneFocusRef.current === selectedId
      preservePaneFocusRef.current = null
      if (shouldPreserve) return
    }
    paneState.bumpFocus(selectedId)
  }, [paneState.bumpFocus, selectedId])

  const openNewChatInLayout = useNewChatTabOpener(workingSet.openNewChat)
  const handleNewChat = useCallback(() => {
    // From the empty workspace the new chat is the layout's first tab, not the route's own composer.
    if (openNewChatInLayout(null, emptyWorkspace.active)) { releaseMobilePicker(); setMobileView('chat'); return }
    newChatIntentRef.current = true; releaseMobilePicker()
    startComposer()
    setPendingEmployee(null)
    setMobileView('chat')
    setEmployeeSessions([])
    chatTabs.clearActiveTab()
    // Leaving a session for the composer is a navigation — push, so back
    // returns to the thread you left. (The header names the composer, not a chat.)
    if (selectedIdRef.current) {
      pendingNavRef.current = null
      navigate('/')
    }
  }, [chatTabs, emptyWorkspace.active, navigate, openNewChatInLayout, releaseMobilePicker, startComposer])

  // Start a new chat with a specific employee preselected — used when contacting
  // a session-less employee from the sidebar roster or via an ?employee= deep-link.
  // The actual session is created on first send (ChatPane → buildNewSessionParams).
  const contactEmployee = useCallback((name: string) => {
    if (openNewChatInLayout(name, emptyWorkspace.active)) { releaseMobilePicker(); setMobileView('chat'); return }
    newChatIntentRef.current = true; releaseMobilePicker()
    startComposer()
    setPendingEmployee(name)
    setMobileView('chat')
    setEmployeeSessions([])
    chatTabs.clearActiveTab()
    // Contacting from within a session is a navigation to the composer — push.
    if (selectedIdRef.current) {
      pendingNavRef.current = null
      navigate('/')
    }
  }, [chatTabs, emptyWorkspace.active, navigate, openNewChatInLayout, releaseMobilePicker, startComposer])

  // ?employee=<name> deep-link: an INTENT (compose to that employee), consumed once (use-layout-tab-openers).
  useEmployeeDeepLink(contactEmployee, !viewport.mobile && (!workingSet.hydrated || awaitingOpen) && !sessionsQuery.isError)

  // A chat file link, opened inside the app as a tab beside the chat that linked it (use-split-working-set openFile):
  // on a phone the tab in front, drawn as the viewer's pushed view. False sends the link to its href, a new browser tab.
  const openFile = useCallback<OpenFile>((path, sessionId) => workingSet.openFile(sessionId, { path, sessionId }), [workingSet])
  const openTodo = useTodoTabOpener(workingSet.openTodo)
  const openSubagent = useSubagentTabOpener(workingSet.openSubagent)
  const openView = useViewTabOpener(workingSet.openView)
  // `/?open=view&src=` (the viewer page's "Open in a tab"): a view tab beside the focused chat, once the layout is ready.
  const openViewFromIntent = useCallback((file: GatewayFileRef) => workingSet.openView(selectedIdRef.current, file), [workingSet])
  // Held while a bare `/` is still settling on its chat: the tab opens beside a chat, and none is on screen until then.
  useViewOpenIntent(openViewFromIntent, workingSet.hydrated && !awaitingOpen, sessionListFailed(sessionsQuery))
  // A sub-board opened as a tab: the route follows to the chat of the pane that takes it, as it does for the Todos tab, or the page draws its composer over the tab.
  const openTodoBoardTab = useCallback((todoId: string): boolean => {
    const chat = routeChatForTodoBoardOpen(workingSet.split.layout, todoId)
    workingSet.openTodoBoard(todoId)
    const moved = chat !== null && chat !== selectedIdRef.current
    if (moved) handleSelect(chat, { replace: true, navigateMobile: false })
    return moved
  }, [handleSelect, workingSet])
  const openTodoBoard = usePageTodoBoardTabOpener(openTodoBoardTab, { hydrated: workingSet.hydrated, failed: sessionListFailed(sessionsQuery) })
  // A board in a tab of its own: the route follows as it does for a sub-board's.
  const followBoardTab = useCallback((tabId: string) => {
    const chat = routeChatForDocOpen(workingSet.split.layout, tabId)
    if (chat !== null && chat !== selectedIdRef.current) handleSelect(chat, { replace: true, navigateMobile: false })
  }, [handleSelect, workingSet])
  const boardTabs = useBoardTabs(workingSet, followBoardTab)
  // The Todos tab: opened or shown, and the way back to a chat from it (on a phone, the chat list).
  const newestChatId = useCallback(() => newestVisibleSessionId(sessionsQuery.data), [sessionsQuery.data])
  // Mobile: pop from the pane back to the chat list (the tab bar's Chat screen), the header's back and the bar's Chat alike.
  // The thread is hidden from here on and reports no position, so this is the last moment it can be read.
  const showPhoneList = useCallback(() => {
    const leaving = selectedIdRef.current
    const scroller = leaving
      ? document.querySelector<HTMLElement>(`[data-chat-pane-session="${escapeAttributeValue(leaving)}"] .chat-messages-scroll`)
      : null
    if (leaving && scroller?.clientHeight) saveReadPosition(leaving, scroller)
    releaseMobilePicker()
    setMobileView('sidebar')
    // The list is the chat route's: away from it (a page in front) the address moves there, as a step Back undoes.
    if (!onChatRouteRef.current) { pendingNavRef.current = null; navigate('/') }
  }, [navigate, releaseMobilePicker, saveReadPosition])
  const { openTodosTab, showChat } = useTodosTabPage({ workingSet, selectedIdRef, handleSelect, newestChatId, mobile: viewport.mobile, showList: showPhoneList, sessionListFailed: sessionListFailed(sessionsQuery) })

  // A chat chosen from the list is the operator asking for that chat: shown even
  // where a file tab covers it, which focusing its pane or the URL landing on it
  // would keep in view.
  const handleOpenChat = useCallback((id: string) => {
    workingSet.split.show(id)
    handleSelect(id)
  }, [handleSelect, workingSet.split])

  // The list can be read before the page mounts, and then reports in the same flush as the tabs are restored, or before.
  const earlyListRef = useRef<{ id: string; source?: string }[] | null>(null)
  const handleSessionsLoaded = useCallback(
    (sessions: { id: string; source?: string }[]) => {
      if (!chatTabs.hydrated) { earlyListRef.current = sessions; return }
      // The list reports its first load from a transition, so a reader can tap a row before this runs:
      // that navigation is in flight and `selectedId` is still the stale null, but the pick is theirs and
      // the auto-select must not replace it (nor re-mark the tapped chat as one nobody asked for).
      if (typeof pendingNavRef.current === 'string') return
      if (!selectedId && !newChatIntentRef.current && sessions.length > 0) {
        // Background auto-select: the chat the restored tabs have active, else the most-recent session. The tab is
        // asked here because a list read early reports ahead of the tab→URL reconciler, which stands down for a pick
        // in flight and would never restore it. Primes the desktop thread, but stays on the chat LIST on mobile
        // (navigateMobile: false), so tapping the Chat tab opens the list to pick/start a chat. REPLACE — a system
        // pick must not create a history entry.
        const open = chatTabs.activeTab
        const chat = open?.kind === 'session' ? open.sessionId : sessions.find(opensByItself)?.id
        if (chat) handleSelect(chat, { navigateMobile: false, replace: true })
      }
    },
    [chatTabs.activeTab, chatTabs.hydrated, selectedId, handleSelect]
  )
  useEffect(() => {
    const early = earlyListRef.current
    if (!chatTabs.hydrated || !early) return
    earlyListRef.current = null
    handleSessionsLoaded(early)
  }, [chatTabs.hydrated, handleSessionsLoaded])

  const splitLayout = workingSet.split.layout
  const routeAfterTabClose = useCallback((sessionId: string) => routeAfterClose(splitLayout, sessionId), [splitLayout])
  const isConsole = useIsConsole(sessionsQuery.data, paneState.metaById)
  const markNoChat = useCallback(() => { newChatIntentRef.current = true }, [])
  // Delete/archive own the atomic fallback navigation and working-set cleanup.
  const {
    deleteSession: handleDeleteSession,
    archiveSession: handleArchiveSession,
    closeArchivedSession,
    unarchiveSession: handleUnarchiveSession,
  } = useSessionLifecycleActions({
    selectedIdRef,
    pendingNavRef,
    sidebarOrderRef,
    sessionRows: sessionsQuery.data,
    isConsole,
    routeAfterClose: routeAfterTabClose,
    markNoChat,
    tabs: chatTabs,
    navigate,
    selectSession: handleSelect,
    removePane: removeWorkingSetPane,
    setMenuOpen: setShowMoreMenu,
  })

  // A session the gateway archived (its Todo finished) leaves exactly as one the person archived does.
  useEffect(() => subscribe((frame: GatewayEvent) => {
    if (frame.event === 'session:archived') closeArchivedSession(frame.payload.sessionId)
  }), [subscribe, closeArchivedSession])

  const handleDuplicate = useCallback(async (id: string) => {
    try {
      const result = await duplicateSessionMutation.mutateAsync(id) as { id?: string; title?: string; employee?: string }
      if (result?.id) {
        chatTabs.openTab({
          sessionId: result.id,
          label: result.title || 'Duplicated Chat',
          status: 'idle',
          unread: false,
          pinned: true,
          employeeName: result.employee || undefined,
        })
        // Opening the duplicate is a user navigation — push.
        pendingNavRef.current = result.id
        navigate(sessionPath(result.id))
        setShowMoreMenu(false)
        qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
      }
    } catch (err: any) {
      raiseNotice({ level: 'error', title: 'Duplicate failed', description: err.message || 'Unknown error' })
    }
  }, [chatTabs, duplicateSessionMutation, qc, navigate])

  const handleDuplicateFromSidebar = useCallback((newSessionId: string) => {
    chatTabs.openTab({ sessionId: newSessionId, label: 'Duplicated Chat', status: 'idle', unread: false, pinned: true })
    qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
  }, [chatTabs, qc])
  const paneSessionActions = usePaneSessionActions({ archive: handleArchiveSession, unarchive: handleUnarchiveSession, delete: handleDeleteSession, copyId: (sessionId) => copyToClipboard(sessionId, 'id'), duplicate: handleDuplicate, openBeside: gridPicker.open, setViewMode: paneState.setViewModeFor, copyCliResume: (_sessionId, command) => copyToClipboard(command, 'cli'), shareDebugLog, clearDebugLog })

  // ChatPane callbacks
  const handleSessionCreated = useCallback((newId: string, pending?: Message, history: 'replace' | 'push' = 'replace') => {
    adoptSession(newId, pending)
    chatTabs.openTab({ sessionId: newId, label: 'New Chat', status: 'running', unread: false, pinned: true })
    // REPLACE — the composer entry BECOMES the created session (same
    // conversation); back should skip the empty composer, not revisit it. A
    // new chat tab never had an entry (the route stayed on the chat it opened
    // over), so it pushes: back returns to that chat.
    pendingNavRef.current = newId
    navigate(sessionPath(newId), { replace: history === 'replace' })
    qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
  }, [adoptSession, chatTabs, qc, navigate])

  // Tag incoming meta with the sessionId it belongs to so consumers (e.g.
  // the tab-label effect) can ignore stale meta from a previous session.
  // We read selectedId via a ref (declared with the URL model above) so this
  // callback stays stable.
  const handleRefresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
  }, [qc])

  // A delegation card or a dispatch row opens the chat it names as a preview tab beside the chat it sits in, as the
  // chat list opens one (handleOpenChat): the next preview replaces it, and the strip's keep gesture keeps it. It is
  // the operator's focus, so the address follows and history gets an entry: Back returns to the source chat.
  const sessionMetaRef = useRef(sessionMeta)
  useEffect(() => { sessionMetaRef.current = sessionMeta }, [sessionMeta])
  // A peek from a chat the address is not on waits here while that chat is selected first (below).
  const peekAfterSourceRef = useRef<{ sourceId: string; open: () => void } | null>(null)
  const requestThreadPreview = useCallback((currentId: string, peek: CommsPeekData) => {
    const childId = peek.sessionId
    // A row with no chat behind it (a legacy callback) has nothing to open.
    if (!childId) return
    const escapedSessionId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(currentId)
      : currentId.replace(/["\\]/g, '\\$&')
    const scroller = document.querySelector<HTMLElement>(`[data-chat-pane-session="${escapedSessionId}"] .chat-messages-scroll`)
    const scrollTop = scroller?.clientHeight ? scroller.scrollTop : null
    const anchor = scroller?.clientHeight ? readAnchorFromDom(scroller) : null
    const open = () => {
      // The chat the reader is working in is kept, so the child opens beside it, never over it. The selection opens
      // it as any chosen chat opens (openInFocusedGroup): in the source pane, which as the address's is the focused one
      // (or the focused pane holds no chat, and a chat opens in the address's), and a chat already in the layout is
      // shown where it is.
      workingSet.split.keep(currentId)
      const meta = sessionMetaRef.current
      const employee = meta?.sessionId === currentId ? meta.employee : undefined
      handleSelect(childId, { from: { id: currentId, label: threadOriginLabel(employee, portalName) } })
      // After the selection, which records the scroll of the first pane on the page: here the source pane's own wins.
      if (scrollTop !== null) {
        sessionScrollRef.current.set(currentId, scrollTop)
        if (anchor) sessionAnchorRef.current.set(currentId, anchor)
        else sessionAnchorRef.current.delete(currentId)
      }
    }
    peekAfterSourceRef.current = null
    if (currentId === selectedIdRef.current && onChatRouteRef.current) return open()
    // The card's chat is not the address: nothing focused its pane before the click (Safari and a phone do not focus
    // a button on click), or a page tab is in front. Select it first, as focusing its pane does, and open the child
    // once that has landed: two navigations in one tick would be one, the router dropping the first, and Back would
    // skip the chat the card is in.
    peekAfterSourceRef.current = { sourceId: currentId, open }
    handleSelect(currentId, { navigateMobile: false })
  }, [handleSelect, portalName, workingSet])
  // The next landing after a parked peek: its source chat opens the child; any other address overtook it and drops it.
  useEffect(() => {
    const pending = peekAfterSourceRef.current
    if (!pending) return
    peekAfterSourceRef.current = null
    if (selectedId === pending.sourceId && onChatRoute) pending.open()
  }, [location.key, onChatRoute, selectedId])

  // The in-app way back for a drill-in: POP the entry the jump pushed (never
  // push a new one) — browser back and the chip walk the same trail.
  const goBackToOrigin = useCallback(() => navigate(-1), [navigate])
  const backTo = useMemo(
    () => (threadOrigin && selectedId ? { label: threadOrigin.label, onClick: goBackToOrigin } : undefined),
    [threadOrigin, selectedId, goBackToOrigin],
  )
  const backToFor = useCallback((sessionId: string) => sessionId === selectedId ? backTo : undefined, [backTo, selectedId])

  // Navigation helpers for keyboard shortcuts
  const navigateSession = useCallback((direction: 1 | -1) => {
    const target = adjacentSessionId(sidebarOrderRef.current.sessionIds, selectedId, direction)
    if (target) handleFocusPane(target)
  }, [selectedId, handleFocusPane])

  const cycleEmployee = useCallback(() => {
    const { employeeNames, employeeSessionMap } = sidebarOrderRef.current
    if (employeeNames.length === 0) return
    const currentEmployee = sessionMeta?.employee ?? null
    const currentIdx = currentEmployee ? employeeNames.indexOf(currentEmployee) : -1
    const nextIdx = (currentIdx + 1) % employeeNames.length
    const nextEmployee = employeeNames[nextIdx]
    const firstSession = employeeSessionMap[nextEmployee]?.[0]
    if (firstSession) handleSelect(firstSession)
  }, [sessionMeta, handleSelect])

  // Tab activation = session selection (pushes a history entry) for session
  // tabs; file tabs stay a pure tab-model switch (they live outside the URL).
  // Beside a visible strip the tab shortcuts act on that strip's tabs, not on the separate
  // open-chats list (use-chat-tabs), which holds one preview and the chats made here.
  const leaveRoute = useCallback(() => {
    // The beside-picker is a pane the layout does not hold, so emptying the layout leaves it
    // standing: close it here, on the desktop as well as the phone (releaseMobilePicker is a
    // no-op off mobile). Anything else and "the normal empty state" is two composers.
    gridPicker.close()
    startComposer()
    newChatIntentRef.current = true
    pendingNavRef.current = null
    setMobileView('sidebar')
    if (selectedIdRef.current) navigate('/')
  }, [gridPicker, navigate, startComposer])

  // Where the desktop shell has no OS title bar, the panes' own bars are the window's: a lone chat gets one too,
  // never the floating header, so nothing sits above the tabs and the window controls have a row to line up with.
  const ownsWindowTitleBar = currentWindowChromeKind() !== null

  // The last tab of the last pane closed, by the operator, in a wide window: the empty workspace, on the bare route.
  // The route may be on the chat that closed, or keep one behind a page; neither is a chat the operator asked for now.
  const enterEmptyWorkspace = useCallback(() => {
    emptyWorkspace.enter(selectedIdRef.current)
    chatTabs.closeAllTabs([])
    setKeptChat(null)
    gridPicker.close()
    startComposer()
    setPendingEmployee(null)
    newChatIntentRef.current = true
    pendingNavRef.current = null
    // Replaced, not pushed: Back must not reopen what was closed.
    if (selectedIdRef.current || !onChatRouteRef.current) navigate('/', { replace: true })
  }, [chatTabs, emptyWorkspace, gridPicker, navigate, setKeptChat, startComposer])

  // The route's own composer with nothing else open (no chat on the route, no tab in the layout): a wide window
  // closes it into the empty workspace, as it would the last tab. A phone keeps its composer.
  const routeComposerAlone = !viewport.mobile && !emptyWorkspace.active && !selectedId && !committedId && !awaitingOpen && !pendingMessage && workingSet.split.layout.root === null
  const closeRouteComposer = routeComposerAlone ? enterEmptyWorkspace : undefined

  const handleRemovePane = useCallback((sessionId: string) => {
    // A pane's own close is the user's, and a pinned tab stays: a deleted session leaves through handleSessionsRemoved.
    if (isPinned(workingSet.split.layout, sessionId)) return
    workingSet.noteClosed(sessionId)
    const next = workingSet.afterRemove(sessionId)
    const layoutLeft = holdsAfterClose(workingSet.split.layout, sessionId)
    const owner = groupOfSession(workingSet.split.layout, sessionId)
    const after = closeSession(workingSet.split.layout, sessionId)
    const paneStays = owner !== null && keepsChatlessPane(after, owner.id)
    workingSet.remove(sessionId)
    // The last tab of the last pane: an empty workspace in a wide window (a phone's chat list is its own).
    if (!layoutLeft && !viewport.mobile) { enterEmptyWorkspace(); return }
    if (workingSet.state.focusedId !== sessionId) return
    // Its pane stays, with the documents beside it, and keeps the focus: the next close is that pane's.
    if (next.focusedId && paneStays) adoptAfterClose(next.focusedId, after)
    else if (next.focusedId) handleSelect(next.focusedId, { replace: true, navigateMobile: false })
    else leaveRoute() // only standalone tabs remain, or a narrow window closed the last chat: the route has no chat to stay on
  }, [adoptAfterClose, enterEmptyWorkspace, handleSelect, leaveRoute, viewport.mobile, workingSet])

  // A new chat's tab closing is the user's close like any other: the last one left is the empty workspace.
  const newChatTabs = useNewChatTabHandlers(workingSet, handleSessionCreated, viewport.mobile ? undefined : enterEmptyWorkspace)
  const newChatTabsWithPick = useMemo(
    () => ({
      ...newChatTabs,
      // A wide window closes the last one into the empty workspace; a phone's needs another tab left to show.
      canClose: viewport.mobile ? (tabId: string) => holdsAfterClose(workingSet.split.layout, tabId) : undefined,
      onEmployeeChange: (tabId: string, employee: string | null) => setPickedEmployee({ paneKey: tabId, employee }),
    }),
    [newChatTabs, viewport.mobile, workingSet.split.layout],
  )

  const groupTabs = useMemo(() => focusedGroupTabs(workingSet.split.layout), [workingSet.split.layout])
  // The strip's shown tab as the operator last chose it: the switch in flight, then the route. The
  // layout follows the URL a commit or more later, so a quick second key would otherwise act on the
  // tab the first one left.
  // A tab that is no chat is shown by the layout directly, never through the route, so nothing is in flight.
  const groupShownTab = useCallback((tabs: string[], active: string) => (
    !isChatTabId(active) ? active : [pendingNavRef.current, selectedIdRef.current].find((id): id is string => typeof id === 'string' && tabs.includes(id)) ?? active
  ), [])
  // A strip tab chosen by shortcut: shown, then the route follows its pane's chat (selectTab).
  const selectGroupTab = useCallback((tabId: string) => {
    selectTab(workingSet.split.layout, tabId, workingSet.split.show, handleSelect)
  }, [handleSelect, workingSet.split])
  const activateTab = useCallback((index: number) => {
    if (groupTabs) {
      const tabId = groupTabs.tabs[index]
      if (tabId) selectGroupTab(tabId)
      return
    }
    const target = chatTabs.tabs[index]
    if (!target) return
    if (target.kind === 'session') handleSelect(target.sessionId)
    else chatTabs.switchTab(index)
  }, [chatTabs, groupTabs, handleSelect, selectGroupTab])

  const cycleTab = useCallback((direction: 1 | -1) => {
    if (groupTabs) {
      const at = groupTabs.tabs.indexOf(groupShownTab(groupTabs.tabs, groupTabs.active))
      selectGroupTab(groupTabs.tabs[(at + direction + groupTabs.tabs.length) % groupTabs.tabs.length])
      return
    }
    const count = chatTabs.tabs.length
    if (count === 0) return
    activateTab((chatTabs.activeIndex + direction + count) % count)
  }, [chatTabs, groupTabs, groupShownTab, selectGroupTab, activateTab])

  // The desktop app's browser-style keys (Mod+N, Mod+Shift+T, Ctrl+Tab, Mod+1-9): bindings in desktop-tab-shortcuts.ts.
  const reopenClosedTab = useCallback(() => {
    const reopened = workingSet.reopenClosed(() => true)
    if (reopened?.kind === 'chat') handleSelect(reopened.sessionId)
  }, [handleSelect, workingSet])
  const tabCount = useCallback(() => (groupTabs ? groupTabs.tabs.length : chatTabs.tabs.length), [chatTabs.tabs.length, groupTabs])

  // The commands this page owns. lib/commands/catalog.ts says what each one is and which keys run it, and the
  // app shell's dispatcher (components/command-dispatcher.tsx) reads those keys; this is the behaviour behind each.
  // The registry calls the latest handlers, so they close over fresh state on every render.
  // Switch Gateway on a folded list: the switcher is asked once the list has unfolded (its width eases open), not while it is still folded away.
  const switcherAfterUnfold = useRef(false)
  useEffect(() => {
    if (!listOpen || !switcherAfterUnfold.current) return
    switcherAfterUnfold.current = false
    const timer = setTimeout(requestGatewaySwitcher, LIST_UNFOLD_MS)
    return () => clearTimeout(timer)
  }, [listOpen])
  // The delete keys act on the chat in front only. With a new chat or a document over it, the focused session
  // is just the last chat shown.
  const deleteSession = {
    run: () => {
      if (!frontChatId) return
      void askConfirm({ title: 'Delete this session?', action: 'Delete', destructive: true }).then((yes) => { if (yes) void handleDeleteSession(frontChatId) })
    },
    enabled: !!frontChatId,
  }
  useRegisterCommands({
    'new-chat': { run: handleNewChat },
    'next-session': { run: () => navigateSession(1) },
    'prev-session': { run: () => navigateSession(-1) },
    'next-employee': { run: cycleEmployee },
    'delete-session': deleteSession,
    'delete-session-forward': deleteSession,
    'copy-chat': { run: () => { if (frontChatId) void copyChat(frontChatId) }, enabled: !!frontChatId },
    'close-overlay': { run: () => { if (isShortcutOverlayOpen()) closeShortcutOverlay(); else if (showMoreMenu) setShowMoreMenu(false) } },
    'focus-chat': { run: () => document.querySelector<HTMLElement>('[data-chat-pane-active="true"] [data-chat-textarea]')?.focus() },
    'close-tab': { run: () => {
      // The tab in front of the focused pane, a lone one included; a layout with no pane uses the open-chats list.
      const shown = groupTabs ? groupShownTab(groupTabs.tabs, groupTabs.active) : null
      // On a phone a pane's only tab closes from here when it is a chat, which lands on the chat list. A page, a document
      // or a new chat stays: it is all the one pane has to show, and the address would still name it.
      const stays = viewport.mobile && groupTabs?.tabs.length === 1 && shown !== null && !isChatTabId(shown)
      // A pinned tab does not close from the keyboard: the key moves to the next tab of its pane (the previous one when it is
      // last), and the key again closes that one. A pinned tab alone in its pane stays.
      if (shown && groupTabs && !canCloseTab(workingSet.split.layout, shown)) {
        const beside = tabBesidePinned(groupTabs.tabs, shown)
        if (beside) selectGroupTab(beside)
      }
      else if (shown) { if (!stays) handleRemovePane(shown) }
      else if (closeRouteComposer) closeRouteComposer()
      else if (!emptyWorkspace.active && chatTabs.activeIndex >= 0) chatTabs.closeTab(chatTabs.activeIndex)
    } },
    'prev-tab': { run: () => cycleTab(-1) },
    'next-tab': { run: () => cycleTab(1) },
    'toggle-sidebar': { run: toggleSidebar },
    // The switcher at the top of the chat list (desktop app): the list is shown first when it is folded, then the switcher's own menu opens.
    'switch-gateway': { run: () => {
      if (listOpen) requestGatewaySwitcher()
      else { switcherAfterUnfold.current = true; setListOpenFromDrag(true) }
    }, enabled: chatsSection && !viewport.mobile },
    'tab-1': { run: () => activateTab(0) },
    'tab-2': { run: () => activateTab(1) },
    'tab-3': { run: () => activateTab(2) },
    'tab-4': { run: () => activateTab(3) },
    'tab-5': { run: () => activateTab(4) },
    'tab-6': { run: () => activateTab(5) },
    'tab-7': { run: () => activateTab(6) },
    'tab-8': { run: () => activateTab(7) },
    'tab-9': { run: () => activateTab(8) },
    ...desktopTabCommands({ newTab: handleNewChat, reopenTab: reopenClosedTab, cycleTab, activateTab, tabCount }),
  })

  // Tab → URL reconciliation: tab restore on mount, ⌘W close fallout, and
  // orphan-tab drops land on the tab model first — reflect them into the URL
  // with REPLACE (system-initiated, not user navigation). Gated on hydration
  // so the pre-load empty tab list can't clobber a deep link, and on the
  // active tab OBJECT actually changing: when only the URL moved (back/
  // forward, deep link), the stale active tab must not drag the URL backwards
  // — the URL wins and the openTab sync above brings the tabs along.
  const prevActiveTabRef = useRef<ChatTab | null | undefined>(undefined)
  const prevSelectedForTabSyncRef = useRef(selectedId)
  useEffect(() => {
    if (!chatTabs.hydrated) return
    // One of our navigations is still in flight (location commits are lower-
    // priority transitions) — the URL is stale; reconciling now would drag it
    // backwards. The effect re-runs when the navigation lands (selectedId dep).
    if (pendingNavRef.current !== undefined) return
    const at = chatTabs.activeTab
    const tabChanged = prevActiveTabRef.current === undefined || prevActiveTabRef.current !== at
    const urlMoved = prevSelectedForTabSyncRef.current !== selectedId
    prevActiveTabRef.current = at
    prevSelectedForTabSyncRef.current = selectedId
    // On the run where the URL itself moved, tabs FOLLOW the URL (the openTab
    // sync above lands next flush) — never the other way. Without this, a
    // fresh selection landing while its tab is still being opened (e.g. the
    // post-delete neighbour fallback, whose old tab was just closed) would be
    // bounced to '/' by the no-active-tab branch below.
    if (!tabChanged || urlMoved) return

    // A route on no chat by intent (a page opened on the Todos tab, a composer asked for) is not dragged to the
    // open-chats list's last chat.
    const noChatByIntent = !selectedId && newChatIntentRef.current
    if (at && at.kind === 'session' && at.sessionId !== selectedId && !noChatByIntent) {
      handleSelect(at.sessionId, { replace: true, navigateMobile: false })
      return
    }

    if (!at && selectedId && !newChatIntentRef.current) {
      setEmployeeSessions([])
      pendingNavRef.current = null
      navigate('/', { replace: true })
    }
    // A file tab of the open-chats list leaves selectedId untouched: the underlying session selection is preserved.
  }, [chatTabs.hydrated, chatTabs.activeTab, selectedId, handleSelect, navigate])

  // A new chat is held to no other chat's engine.
  const frontEngine = newChatInFront ? undefined : sessionMeta?.engine
  const cliModeAvailable = !frontEngine || engineRegistry?.engines?.[frontEngine]?.supportsPty === true
  const activeSessionTab = chatTabs.activeTab?.kind === 'session' ? chatTabs.activeTab : null
  const viewSwitchLocked = viewSwitchLockedEngine(frontEngine, engineRegistry) && activeSessionTab?.sessionId === focusedSessionId && activeSessionTab.status === 'running'
  const cliTitle = viewSwitchLocked
    ? viewSwitchLockedTitle(frontEngine)
    : cliModeAvailable ? undefined : cliUnavailableTitle(engineRegistry)
  const effectiveViewMode: ViewMode = cliModeAvailable ? viewMode : 'chat'

  /**
   * Closes every unpinned tab, from the command palette. Landing on the bare route is the app's
   * empty state, and the intent mark is what stops the sidebar's auto-select from opening the
   * newest chat straight back up in place of what was just closed. Closing a tab abandons a new
   * chat's draft, as single-tab close already does, so nothing here asks first: it would be the
   * only close that does, and no chat is destroyed.
   */
  const closeAllWorkspace = useCallback(() => {
    // Pinned tabs stay (the layout keeps them, and so does the open-chats list for the pinned chats);
    // the route goes to the chat left standing when its own went, and the empty state is for when none is.
    const kept = closeAllUnpinned(workingSet.split.layout)
    const route = workingSetFromLayout(kept).focusedId
    workingSet.split.closeAll()
    if (route) {
      chatTabs.closeAllTabs(pinnedChats(kept))
      gridPicker.close()
      if (route !== selectedIdRef.current) {
        // Away from the chat route (a page in front) the page only takes the chat as its own, and the pane's chat
        // follows a commit later: until it has, the chat that just closed still shows through the layout, and the
        // address must not follow it there.
        if (!onChatRouteRef.current) pendingNavRef.current = null
        handleSelect(route, { replace: true, navigateMobile: false })
      }
      return
    }
    // Nothing pinned: in a wide window the empty workspace (which clears the open-chats list itself), on a phone the chat list.
    if (viewport.mobile) { chatTabs.closeAllTabs([]); leaveRoute() }
    else enterEmptyWorkspace()
  }, [chatTabs, enterEmptyWorkspace, gridPicker, handleSelect, leaveRoute, viewport.mobile, workingSet.split])

  /**
   * Close others: what a close does for each tab it takes out, in one edit (the layout remembers them for Reopen
   * Closed Tab), with the route following the chat left in front when its own went.
   */
  const closeOtherWorkspace = useCallback(() => {
    const kept = closeOtherUnpinned(workingSet.split.layout)
    if (kept === workingSet.split.layout) return
    const route = workingSetFromLayout(kept).focusedId
    workingSet.split.closeOthers()
    gridPicker.close()
    if (route) { if (route !== selectedIdRef.current) handleSelect(route, { replace: true, navigateMobile: false }) }
    else if (selectedIdRef.current) leaveRoute()
  }, [gridPicker, handleSelect, leaveRoute, workingSet.split])

  const onMobileList = mobileView === 'sidebar'
  // The phone (plan D12): one pane drawing the layout's focused tab, and one strip holding every tab of the layout.
  const showPhonePane = useCallback(() => setMobileView('chat'), [])
  const phone = usePhoneWorkspace({
    mobile: viewport.mobile, workingSet, onList: viewport.mobile && onMobileList, onChatRoute, selectedIdRef, navigate, handleSelect,
    selectChat: selectPhoneChat, setKeptChat, markNoChat, leaveRoute, showPane: showPhonePane,
    sessions: sessionsQuery.data, subscribe,
  })
  // A tab's actions for what names it from outside the panes (the consoles list's menu): its rename and its pin.
  // A list row closes no tab, so none is offered.
  const layoutTabActions = useLayoutTabActionsOf(workingSet.split)
  const deleteFromPhoneConsoles = useDeleteFromPhoneConsoles(handleDeleteSession, navigate)
  // The phone's list view holds the chat list or, asked for by More's Consoles, the consoles list; a console's back returns to it.
  const phoneConsoles = usePhoneConsoles({ mobile: viewport.mobile, onList: onMobileList, location, navigationType, frontId: phone.frontId, isConsole, showList: showPhoneList, showPane: showPhonePane })
  // The tab in front is no chat (a page, the Todos board, a file): its title is the tab's, and no chat's header actions apply.
  const frontIsDoc = viewport.mobile ? phone.frontDoc !== null : todosTabFocused(workingSet.split.layout)
  const todosFocused = viewport.mobile ? phone.frontDoc?.kind === 'todos' : todosTabFocused(workingSet.split.layout)
  // What lives outside the page (the voice assistant's snapshot) is told which tab is in front.
  useEffect(() => {
    setTodosTabFocused(todosFocused)
    return () => setTodosTabFocused(false)
  }, [todosFocused])

  /** The palette offers Close All Tabs only when there is something to close. */
  const canCloseAllTabs = hasUnpinnedTabs(workingSet.split.layout) || chatTabs.tabs.some((tab) => !(tab.kind === 'session' && isPinned(workingSet.split.layout, tab.sessionId)))
  useTabPaneCommands({
    split: workingSet.split, mobile: viewport.mobile, closeAll: closeAllWorkspace, canCloseAll: canCloseAllTabs,
    closeOthers: closeOtherWorkspace, canCloseOthers: hasOtherUnpinnedTabs(workingSet.split.layout), focusChat: handleCommandPaneFocus,
  })

  const moreMenu = (
    <ChatHeaderMenu
      open={showMoreMenu}
      onOpenChange={setShowMoreMenu}
      selectedId={frontIsDoc ? null : frontChatId}
      sessionMeta={sessionMeta}
      openGlobalSearch={openGlobalSearch}
      effectiveViewMode={effectiveViewMode}
      cliModeAvailable={cliModeAvailable}
      viewSwitchLocked={viewSwitchLocked}
      cliTitle={cliTitle}
      // A page or a document over the chat leaves no chat in front for the Chat/CLI choice to act on.
      setAndPersistViewMode={frontIsDoc && !frontChatId && !newChatInFront ? undefined : paneState.setViewMode}
      onDuplicate={handleDuplicate}
      duplicatePending={duplicateSessionMutation.isPending}
      onArchive={handleArchiveSession}
      onUnarchive={handleUnarchiveSession}
      onCopyToClipboard={copyFromHeader}
      onShareDebugLog={shareDebugLog}
      onClearDebugLog={clearDebugLog}
      onDeleteSession={handleDeleteSession}
      onOpenChatBeside={gridPicker.open}
    />
  )
  // The conversation title — slim inline (desktop) / centered nav bar (mobile).
  const headerEmployees = orgQuery.data?.employees
  // A phone names the tab in front when it is no chat (a page, the board, a file, a new chat's composer).
  const tabHeaderTitle = viewport.mobile ? phone.title : todosFocused ? TODOS_TAB_TITLE : null
  const headerTitle = tabHeaderTitle ?? chatHeaderTitle({ focusedSessionId, meta: sessionMeta, sessions: sessionsQuery.data, employees: headerEmployees })
  // A composer pane keeps its key through its first send, so the pick follows the chat it becomes until
  // the chat's own meta lands; any other pane's key retires it. On a phone the composer in front may be a new
  // chat tab's, whose pick starts from the employee the tab was opened for.
  const composerKey = phone.frontNewChat ?? paneKey
  const newChatTab = phone.frontNewChat ? parseNewChatTabId(phone.frontNewChat) : null
  const onComposerPane = newChatTab !== null || paneKey.startsWith('__new__')
  const composerStart = newChatTab ? newChatTab.employee : pendingEmployee
  const composerPick = !onComposerPane ? null : pickedEmployee?.paneKey === composerKey ? pickedEmployee.employee : composerStart
  useEffect(() => { if (!onComposerPane) setPickedEmployee(null) }, [onComposerPane])
  // A new chat tab in front has no session yet: its composer, not the chat behind it, says who it runs as.
  const headerEmployee = chatHeaderEmployee({ focusedSessionId: newChatTab ? null : focusedSessionId, meta: sessionMeta, sessions: sessionsQuery.data, employees: headerEmployees, portalName, picked: composerPick })
  const pickerPane = gridPicker.bind(gridAdd.addPane, workingSet.add, handleSessionCreated)
  // Standalone tabs alone (no chat, no route composer): the panes carry their own identity, a lone one included.
  const chatless = viewport.mobile ? !committedId && phone.frontNewChat !== null : !committedId && isChatlessLayout(workingSet.split.layout)
  // A phone draws one pane: the focused chat's, or the composer of the new chat in front.
  const paneKeys = phone.frontNewChat ? [phone.frontNewChat] : gridPaneKeys
  // The chat a console opened from the Consoles list is linked to, on the desktop's sidebar and the phone's list alike. The phone's list
  // stands in front of its pane, so the tab behind it (not `frontIsDoc`, which is false while the list shows) says what is in front.
  const consoleParent = consoleParentChat({ frontIsDoc, onComposerPane, frontTabId: viewport.mobile ? phone.frontId : focusedTabId, focusedSessionId, selectedId })
  const desktopMultiPane = !awaitingOpen && !viewport.mobile && (chatless || deriveChatGridIds({ sessionIds: gridPaneKeys, primaryPaneKey: paneKey, primarySessionId: committedId, pickerPaneKey: pickerPane?.paneKey }).length > 1 || hasPaneGroup(workingSet.split.layout) || ownsWindowTitleBar)
  // A wide window waiting to open its newest chat draws no header either: that chat's pane brings its own bar.
  const hidesPageHeader = desktopMultiPane || emptyWorkspace.active || (awaitingOpen && !viewport.mobile)
  return (
    <LayoutOpenProviders file={openFile} view={openView} todo={openTodo} subagent={openSubagent} session={handleOpenChat} todos={openTodosTab} todoBoard={openTodoBoard} boards={boardTabs}>
    <ShellSectionProvider value={shellSection}>
    <TabStateContext.Provider value={workingSet.split.layout.tabState}>
    <TabHostContext.Provider value={tabHost}>
    <LayoutTabActionsContext.Provider value={layoutTabActions}>
    {/* On a phone any tab in front that is no chat takes the bar's Chat link: the link shows the chat list. */}
    <NavSurfaceProvider surface={(viewport.mobile ? frontIsDoc && !onMobileList : todosFocused) ? 'todos' : 'chat'} onShowChat={showChat}>
    <PageLayout chromeless>
      <div className="flex overflow-hidden h-full">
        {/* Desktop keeps the slim nav ribbon while its chat list folds.
            The ribbon remains outside the clipping column so its labels can
            escape over the thread, while the list itself reflows at a fixed
            width and never changes its internal measure during the fold.
            The sibling thread therefore owns the remaining width throughout. */}
        {!viewport.mobile && <div className="group/sidebar hidden h-full shrink-0 lg:flex">
          <NavRibbon listOpen={listOpen && chatsSection} onToggleList={toggleSidebar} />
          <SidebarColumn open={listOpen && chatsSection} viewport={viewport} onOpenChange={setListOpenFromDrag} onOpenBeside={gridAdd.addPane} onDeleteConsole={handleDeleteSession} chatId={consoleParent}>
            <ChatSidebar
              selectedId={selectedId}
              onSelect={handleOpenChat}
              onNewChat={handleNewChat}
              onDelete={handleDeleteSession}
              onArchive={handleArchiveSession}
              onUnarchive={handleUnarchiveSession}
              onDuplicate={handleDuplicateFromSidebar}
              onSessionsLoaded={handleSessionsLoaded}
              onEmployeeSessionsAvailable={handleEmployeeSessionsAvailable}
              onOrderComputed={handleOrderComputed}
              onContactEmployee={contactEmployee}
              onSessionsRemoved={handleSessionsRemoved}
              onOpenBeside={gridAdd.addPane}
            />
          </SidebarColumn>
        </div>}

        <div
          data-shell="sheet"
          className="chat-pills-layout relative min-w-0 flex-1 flex-col overflow-hidden bg-background flex"
          // Set exactly where the pills + scrim are drawn, so a CLI or terminal
          // view clears them there and nowhere else (JIN-2; rule at the foot).
          data-floating-header={hidesPageHeader ? undefined : ''}
        >
          {/* Single-pane content scrolls beneath the header scrim: a solid fade in the
              sheet's colour (globals.css, [data-chat-top-scrim]). */}
          {!hidesPageHeader && <div
            aria-hidden data-chat-top-scrim data-chat-scrim-flat={effectiveViewMode === 'cli' ? '' : undefined}
            className={cn(
              "pointer-events-none absolute inset-x-0 top-0 z-[5] h-[var(--chat-top-scrim)]",
              (onMobileList || phone.ownsTop) && "hidden lg:block",
            )}
          />}

          {/* Mobile keeps its nav chrome; multi-pane desktop moves identity into panes. */}
          <ChatPageHeader
            hideOnMobile={onMobileList} stripOnly={phone.ownsTop}
            title={headerTitle} subtitle={frontIsDoc ? undefined : chatHeaderEmployeeLine(headerTitle, headerEmployee)} chatId={frontIsDoc ? (viewport.mobile ? phone.frontId : TODOS_TAB_ID) : frontChatId}
            backTo={phone.back ?? backTo ?? phoneConsoles.backTo}
            onBack={phoneConsoles.onBack}
            onNew={handleNewChat}
            moreMenu={moreMenu}
            mobileWorkingSet={phone.strip}
            hideDesktop={hidesPageHeader}
          />

          {viewport.mobile && <div className={onMobileList ? 'flex-1 overflow-hidden lg:hidden' : 'hidden'}>
            {/* Mobile: the chat list (or the consoles list, use-phone-consoles.ts) is the
                full-width body; the bottom tab bar (rendered below) is the persistent nav. */}
            <div hidden={phoneConsoles.shown} className="h-full">
              <ChatSidebar
                variant="mobile"
                selectedId={selectedId}
                onSelect={handleOpenChat}
                onNewChat={handleNewChat}
                onDelete={handleDeleteSession}
                onArchive={handleArchiveSession}
                onUnarchive={handleUnarchiveSession}
                onDuplicate={handleDuplicateFromSidebar}
                onSessionsLoaded={handleSessionsLoaded}
                onEmployeeSessionsAvailable={handleEmployeeSessionsAvailable}
                onOrderComputed={handleOrderComputed}
                onContactEmployee={contactEmployee}
                onSessionsRemoved={handleSessionsRemoved}
              />
            </div>
            {phoneConsoles.shown && <ConsolesSidebar phone chatId={consoleParent} onDelete={(sessionId, options) => { void deleteFromPhoneConsoles(sessionId, options) }} />}
          </div>}

          <div
            ref={paneSlotRef}
            data-chat-grid-drop-surface
            data-chat-grid-drop-state={gridAdd.drop.active ? 'eligible' : 'idle'}
            {...gridAdd.drop.handlers}
            className={cn(
            "relative flex-1 overflow-hidden flex flex-col",
            "mobile-working-set-thread",
            onMobileList ? 'hidden lg:flex' : 'flex'
          )}>
            {/* File tab → render the in-app file viewer inside the same bounded
                wrapper (so scrolling is contained). Otherwise the single ChatPane,
                handling new-chat (sessionId=null) and the selected session. See
                usePaneIdentity for what the key does and does not remount. */}
            {phone.frontDoc && phone.frontId ? (
              <PhoneTabView tabId={phone.frontId} doc={phone.frontDoc} strip={Boolean(phone.strip)} bottomBar={phone.showsBottomBar} ownsTop={phone.ownsTop} />            ) : emptyWorkspace.pending ? <div className="flex-1" /> : emptyWorkspace.active ? (
              <EmptyWorkspace onNewChat={handleNewChat} onReopen={closedTabs.snapshot().length > 0 ? reopenClosedTab : undefined} onOpenTodos={() => { openTodosTab() }} />
            ) : awaitingOpen ? <div className="flex-1" /> : (
              <SplitGridContext.Provider value={{ split: workingSet.split, sessionForKey: gridAdd.sessionForKey, onAdoptRoute: adoptAfterClose, onLeaveRoute: leaveRoute, onEmptied: viewport.mobile ? undefined : enterEmptyWorkspace }}>
              <MultiChatGrid
                grid={SplitChatGrid}
                sessionIds={paneKeys}
                focusedId={focusedSessionId}
                primary={{
                  paneKey,
                  sessionId: committedId,
                  pendingUserMessage: pendingMessage,
                  initialEmployee: committedId ? undefined : pendingEmployee,
                  onSessionCreated: handleSessionCreated,
                  onNewChatEmployeeChange: (employee) => setPickedEmployee({ paneKey, employee }),
                  onClose: workingSet.state.focusedId ? () => handleFocusPane(workingSet.state.focusedId as string) : closeRouteComposer,
                  viewMode: effectiveViewMode,
                  focusTrigger: paneState.focusTriggerFor(committedId),
                  delegatedActivity: focusedDelegatedActivity,
                }}
                viewport={viewport}
                chatless={chatless}
                onFocus={handleGridPaneFocus}
                onRemove={handleRemovePane}
                metaById={paneState.metaById} sessionTitleFor={(id) => sessionsQuery.data?.find((session) => String(session.id ?? '') === id)?.title}
                runtime={{ portalName, subscribe, engineRegistry, connectionSeq, skillsVersion }}
                sessionActions={paneSessionActions}
                backToFor={backToFor}
                scrollTopFor={(sessionId) => sessionScrollRef.current.get(sessionId)}
                anchorFor={(sessionId) => sessionAnchorRef.current.get(sessionId)}
                viewModeFor={paneState.viewModeFor}
                focusTriggerFor={paneState.focusTriggerFor}
                delegatedActivityFor={(sessionId) => selectedDelegatedActivityFromList(sessionsQuery.data, sessionId)}
                onMeta={paneState.updateMeta}
                onNewMeta={paneState.updateNewMeta}
                onPeek={requestThreadPreview}
                onNewChat={handleNewChat}
                onRefresh={handleRefresh}
                pickerPane={pickerPane}
                newChat={newChatTabsWithPick}
              />
              </SplitGridContext.Provider>
            )}
            <SplitDropOverlay placement={gridAdd.drop.placement} />
          </div>

        </div>
      </div>

      {/* Mobile bottom tab bar — persistent nav on the chat-list screen; hidden on
          the thread (Apple hidesBottomBarWhenPushed: the composer owns the bottom). */}
      {phone.showsBottomBar && <MobileTabBar showing={phoneConsoles.shown ? 'consoles' : undefined} />}

      {/* D8: clear the floating pills/scrim by padding the scroll container itself
          and aligning scroll anchoring to the same offset. Driven by the shared
          token (pill height + gap + safe-area) so it auto-tracks notched devices —
          no fragile `:first-child` coupling or magic number. Content still scrolls
          beneath the fading scrim. A CLI or terminal view cannot scroll
          under it, so it starts below both (JIN-2): where the transcript's first
          message sits — this clearance plus its --chat-header-band — or the
          scrim's foot, whichever is lower (below lg the scrim outruns the band). */}
      <style>{`
        .chat-pills-layout .chat-messages-scroll {
          padding-top: var(--chat-top-clearance);
          scroll-padding-top: var(--chat-top-clearance);
        }
        .chat-pills-layout[data-floating-header] {
          --cli-terminal-top-inset: max(calc(var(--chat-top-clearance) + var(--chat-header-band)), var(--chat-top-scrim));
        }
      `}</style>
    </PageLayout>
    </NavSurfaceProvider>
    </LayoutTabActionsContext.Provider>
    </TabHostContext.Provider>
    </TabStateContext.Provider>
    </ShellSectionProvider>
    </LayoutOpenProviders>
  )
}
