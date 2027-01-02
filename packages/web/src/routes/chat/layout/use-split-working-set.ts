import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { capForViewport } from '../grid-layout'
import {
  WORKING_SET_STORAGE_KEY,
  persistWorkingSet,
  restoreWorkingSet,
} from '../working-set'
import {
  appendSession,
  canOpenNewChatTab,
  closeSession,
  closeVanishedChat,
  isRouteChat,
  createPreviewLayout,
  createSplitLayout,
  duplicateAppTab,
  emptySplitLayout,
  equalizeSplit,
  evictToCap,
  focusedGroup,
  focusGroupOfTab,
  focusSession,
  groupOfSession,
  groupsOf,
  materializeLayout,
  normalizeLayout,
  openDocTab,
  openNewChatTab,
  openStandaloneTab,
  reopenChatTab,
  openInFocusedGroup,
  keepTab,
  placeTab,
  pruneSessions,
  replaceDocTab,
  replaceSession,
  setVisibleSplitSizes,
  showTab,
  workingSetFromLayout,
  type SplitLayout,
} from './split-layout'
import { loadSplitLayout, persistSplitLayout } from './split-layout-storage'
import { claimCallPin, useCallPin } from './call-pin'
import { closeAllUnpinned, closeOtherUnpinned, closeUserTab, isPinned, pinTab, unpinTab } from './pinned-tabs'
import { fileTabId, type FileTabRef } from './file-tab'
import { viewTabId, type ViewTabRef } from './view-tab'
import { isChatTabId, isNewChatTabId, todoTabId } from './tab-kind'
import { useTodosTabOpener } from './use-todos-tab-opener'
import { useTodoBoardTabOpener } from './use-todo-board-tab-opener'
import { useSubagentTabOpener } from './use-subagent-tab-opener'
import { useForgetClosedTabs } from './use-forget-closed-tabs'
import { openRouteTab, withTabState, type RouteTab } from './route-tab'
import { forgetNewChatDraft } from '@/components/chat/use-chat-draft'
import { capWindowWidth, savedSidebarWidth } from '../sidebar-width-store'
import { applySplitDrop, type SplitDropContext } from './split-drop'
import type { SplitDropHit } from './split-geometry'
import { withOpenedFrom } from './tab-groups'
import { snapLayout, splitRightLayout, type SnapId, type SplitRoom } from './layout-snap'
import { closedTabs } from './closed-tabs'
import { api, ApiError } from '@/lib/api'

/** Where a layout is kept. */
export type LayoutStore = Pick<Storage, 'getItem' | 'setItem'>

/** The browser's own storage, which is where the chat page's layout is. */
const BROWSER_STORE: LayoutStore = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
}

/** The most panes this window shows (grid-layout.ts capForViewport), with the chat list's width taken out. */
export function viewportCap(): number {
  if (typeof window === 'undefined') return 4
  return capForViewport(capWindowWidth(window.innerWidth, savedSidebarWidth()), window.innerHeight)
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

/**
 * The stored layout, unless the stored working set says otherwise. This layout writes both keys,
 * so they only disagree when something else wrote `hundredfold-chat-working-set` — an older build, the
 * upstream grid, a test seeding it — and then that list is the newer truth and the layout is
 * rebuilt from it, unarranged. An absent key is not a disagreement (cleared site data, a first
 * run): the layout stands, and neither is a session deleted since. The cap is left to
 * evictToCap so a window that shrank since does not count as disagreement either. Tabs of other
 * kinds are not sessions and are kept; they go with their group if every chat in it was deleted.
 */
export function hydrateSplitLayout(storage: Pick<Storage, 'getItem'>, liveIds: ReadonlySet<string>, cap: number): SplitLayout {
  const unpruned = loadSplitLayout(storage)
  const stored = pruneSessions(unpruned, (id) => liveIds.has(id))
  let raw: string | null = null
  try {
    raw = storage.getItem(WORKING_SET_STORAGE_KEY)
  } catch {
    // Unreadable storage is an absent key.
  }
  if (raw === null) return evictToCap(stored, cap)
  const upstream = restoreWorkingSet(raw, liveIds, Number.MAX_SAFE_INTEGER)
  // Compared before pruning, both sides through the same live filter: a group whose shown tab
  // was deleted while the page was closed now shows another tab, which the stored working set
  // never listed, and that is not a disagreement.
  const storedMembers = workingSetFromLayout(unpruned).sessionIds.filter((id) => liveIds.has(id))
  const agreed = sameOrder(storedMembers, upstream.sessionIds)
  const layout = agreed
    ? stored
    : normalizeLayout({ ...createSplitLayout(upstream.sessionIds, upstream.focusedId), focusHistory: upstream.focusHistory, pinned: stored.pinned, callPin: stored.callPin })
  return evictToCap(layout, cap)
}

const NO_IDS: ReadonlySet<string> = new Set()

/** The focused pane shows no chat (a document-only pane, a new chat's, a new chat shown over a chat):
 * the route may be on another pane's chat, and is not focused over it. */
function chatlessFocused(layout: SplitLayout): boolean {
  const focused = focusedGroup(layout)
  return focused !== null && !isChatTabId(focused.activeTab)
}

/** The chats the stored layout holds that the session list no longer does: deleted while the page
 * was closed, which is what hydration prunes them for. */
export function deletedWhileClosed(storage: Pick<Storage, 'getItem'>, liveIds: ReadonlySet<string>): ReadonlySet<string> {
  const dead = groupsOf(loadSplitLayout(storage)).flatMap((group) => group.tabs).filter((id) => isChatTabId(id) && !liveIds.has(id))
  return dead.length ? new Set(dead) : NO_IDS
}

/** Whether a chat still exists, for a lookup that can fail: `unknown` (a network error, a server error) is not `gone`. */
export type ChatLookup = (sessionId: string) => Promise<'exists' | 'gone' | 'unknown'>

/** How long hydration waits on one lookup before it keeps the tab: a hung request must not hold the layout back. */
const LOOKUP_TIMEOUT_MS = 5000

const lookupChat: ChatLookup = (sessionId) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS)
  return api.getSession(sessionId, { messages: false, signal: controller.signal })
    .then((): 'exists' => 'exists')
    .catch((error: unknown): 'gone' | 'unknown' => (error instanceof ApiError && error.status === 404 ? 'gone' : 'unknown'))
    .finally(() => clearTimeout(timer))
}

/** The chats the stored layout holds that the session list does not carry: either deleted, or just older than the list. */
export function offListChats(storage: Pick<Storage, 'getItem'>, liveIds: ReadonlySet<string>): string[] {
  const held = groupsOf(loadSplitLayout(storage)).flatMap((group) => group.tabs).filter((id) => isChatTabId(id) && !liveIds.has(id))
  return [...new Set(held)]
}

/**
 * `liveIds` plus every stored chat the list lacks that the gateway still has. The session list holds only
 * the newest chats, so absence from it says nothing about whether a chat exists: each such chat is looked up,
 * and only a definite "not found" leaves it out (as use-off-list-tab-sessions.ts decides). A lookup that
 * fails otherwise keeps the tab: losing a pinned tab to a hiccup is worse than keeping a dead one, which the
 * tab's own lookup reports gone once the page can reach the gateway. `known` carries answers across passes.
 */
export async function withOffListChats(
  storage: Pick<Storage, 'getItem'>,
  liveIds: ReadonlySet<string>,
  lookup: ChatLookup = lookupChat,
  known: Map<string, 'exists' | 'gone'> = new Map(),
): Promise<ReadonlySet<string>> {
  const missing = offListChats(storage, liveIds)
  if (missing.length === 0) return liveIds
  const answers = await Promise.all(missing.map(async (id) => known.get(id) ?? await lookup(id)))
  const alive = new Set(liveIds)
  missing.forEach((id, index) => {
    if (answers[index] !== 'unknown') known.set(id, answers[index] as 'exists' | 'gone')
    if (answers[index] !== 'gone') alive.add(id)
  })
  return alive
}

export interface SplitLayoutControls {
  layout: SplitLayout
  /** Commits a splitter position for the children on screen (SplitHandle.childIds). `columns`
   * is the auto grid's, so an unarranged layout materializes into the same split ids its
   * handles were drawn from. */
  resize: (columns: number, splitId: string, childIds: string[], sizes: number[]) => void
  equalize: (columns: number, splitId: string) => void
  /** Tab-strip edits: put a tab in a group at a slot (adds, moves or re-orders), close a tab, keep a preview tab. */
  place: (groupId: string, sessionId: string, index: number) => void
  /** Closes a tab at the user's request: a pinned tab stays (a deleted session is `remove`'s). */
  close: (sessionId: string) => void
  /** Closes every unpinned tab in every pane: the pinned ones stay, and with none pinned no group
   * is left, the layout as it is on a first visit. */
  closeAll: () => void
  /** Closes every unpinned tab but the one in front, in every pane (pinned-tabs.ts closeOtherUnpinned). */
  closeOthers: () => void
  keep: (sessionId: string) => void
  /** Pins a tab (keeping it, if it was a preview), or unpins it. */
  pin: (tabId: string) => void
  /** Opens another tab of the app a tab shows. */
  duplicate: (tabId: string) => void
  unpin: (tabId: string) => void
  /** Shows a tab in its group, file or chat; focusing a chat would keep a file shown over it. */
  show: (tabId: string) => void
  /** Focuses the pane holding a tab without changing the tab it shows (a pane with no chat). */
  focusPane: (tabId: string) => void
  /** Snaps a pane from the layout menu (layout-snap.ts); `columns` is the auto grid's, as for resize. */
  snap: (groupId: string, snap: SnapId, columns: number) => void
  /** Splits a pane to the right for the Split right command (layout-snap.ts splitRightLayout): `room` is what the split has to fit. */
  splitRight: (groupId: string, columns: number, room: SplitRoom) => void
}

/**
 * The chat the route puts in front: the committed one, or the URL's while the pane is held on the chat before it
 * (`heldId`, selection-commit.ts) when the layout already holds it. That hold keeps a chat's transcript on screen
 * until the next can paint, which is for a chat the layout has yet to open; one already a tab was chosen there
 * (its tab, the list, a New chat tab's first send), and holding the chat before it in front puts another tab over
 * the one chosen for as long as the transcript takes to load.
 */
export function routeChatShown(layout: SplitLayout, committedId: string | null, heldId: string | null): string | null {
  return heldId && groupOfSession(layout, heldId) ? heldId : committedId
}

/**
 * The layout as shown: the URL's chat opened in it, ahead of the effect that commits that. A focused
 * pane showing no chat (a document-only pane, a new chat) may leave the route on another chat while
 * it holds focus: the chat the URL names is already in the layout, and is not focused over it.
 */
function useProjection(committedId: string | null, heldId: string | null, hydratedRef: { current: boolean }, deadRef: { current: ReadonlySet<string> }, releasedRef: { current: string | null }) {
  return useCallback((current: SplitLayout) => {
    const routeChat = routeChatShown(current, committedId, heldId)
    if (!hydratedRef.current || !routeChat || deadRef.current.has(routeChat) || releasedRef.current === routeChat) return current
    return chatlessFocused(current) && groupOfSession(current, routeChat) ? current : openInFocusedGroup(current, routeChat)
  }, [committedId, deadRef, heldId, hydratedRef])
}

/** A new chat tab's draft goes with the tab: closing it abandons the draft, as closing a browser tab
 * would, and a later tab minted with the same id (ids restart with an emptied layout) starts blank. */
function useForgetClosedNewChats(layout: SplitLayout) {
  const previous = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const open = new Set(groupsOf(layout).flatMap((group) => group.tabs).filter(isNewChatTabId))
    for (const tabId of previous.current) if (!open.has(tabId)) forgetNewChatDraft(tabId)
    previous.current = open
  }, [layout])
}

/**
 * Hydrates the layout once the session list is known: in the same commit when every chat it stores is on the
 * list, else after the gateway has been asked about the ones that are not (withOffListChats). Until then the
 * layout stays as it was, unhydrated, so nothing opens into a layout hydration is about to replace.
 */
function useHydrateOnSessionList(
  committedId: string | null,
  sessions: Array<{ id?: unknown }> | undefined,
  refs: { loadedOnRef: { current: string | null }; hydratedRef: { current: boolean }; deadRef: { current: ReadonlySet<string> } },
  setLayout: Dispatch<SetStateAction<SplitLayout>>,
  store: LayoutStore,
) {
  const { loadedOnRef, hydratedRef, deadRef } = refs
  const knownChatsRef = useRef(new Map<string, 'exists' | 'gone'>())
  useEffect(() => {
    if (!sessions || hydratedRef.current || typeof window === 'undefined') return
    let cancelled = false
    const listed = new Set(sessions.map((session) => String(session.id ?? '')).filter(Boolean))
    if (loadedOnRef.current) listed.add(loadedOnRef.current)
    const hydrate = (liveIds: ReadonlySet<string>) => {
      deadRef.current = deletedWhileClosed(store, liveIds)
      let restored = hydrateSplitLayout(store, liveIds, viewportCap())
      if (committedId && !deadRef.current.has(committedId)) {
        restored = groupsOf(restored).length === 0
          ? createPreviewLayout(committedId)
          : openInFocusedGroup(restored, committedId)
      }
      hydratedRef.current = true
      setLayout(restored)
    }
    // Nothing off the list to look up: hydrate in this commit, as before.
    if (offListChats(store, listed).length === 0) {
      hydrate(listed)
      return
    }
    void withOffListChats(store, listed, undefined, knownChatsRef.current).then((liveIds) => {
      if (!cancelled && !hydratedRef.current) hydrate(liveIds)
    })
    return () => { cancelled = true }
  }, [committedId, deadRef, hydratedRef, loadedOnRef, sessions, setLayout, store])
}

/** Hydrates once the session list is known, then lets the URL drive the focused pane, exactly
 * as use-chat-working-set.ts does; persists both keys from then on. */
function useLayoutSync(
  committedId: string | null,
  heldId: string | null,
  sessions: Array<{ id?: unknown }> | undefined,
  [layout, setLayout]: [SplitLayout, Dispatch<SetStateAction<SplitLayout>>],
  store: LayoutStore,
) {
  const hydratedRef = useRef(false)
  // The open-chats list (use-chat-tabs) restores before the session list loads and can put a chat
  // deleted while the page was closed in the URL; opening it would lay that dead chat over the
  // survivor of its group. It is ignored until the URL moves on, so a later deliberate open works.
  // The chat the page was loaded on is always opened: the session list holds only the newest chats,
  // so an old one the operator reloaded on is missing from it without being deleted.
  const deadRef = useRef(NO_IDS)
  const loadedOnRef = useRef(committedId)
  useHydrateOnSessionList(committedId, sessions, { loadedOnRef, hydratedRef, deadRef }, setLayout, store)

  const adoptRouteChat = useFollowCommitted(committedId, hydratedRef, deadRef, setLayout)

  // The URL selection lands in the layout from an effect, a commit after the grid already
  // shows it (use-chat-grid-state.ts substitutes it synchronously). Rendering from the
  // projected layout keeps that one commit from laying the newcomer out as a stray column.
  useForgetClosedNewChats(layout)
  const { releasedRef, releaseCommitted } = useReleasedCommitted(committedId)
  const project = useProjection(committedId, heldId, hydratedRef, deadRef, releasedRef)
  const shown = useMemo(() => project(layout), [layout, project])
  const state = useMemo(() => workingSetFromLayout(shown), [shown])
  useEffect(() => {
    if (!hydratedRef.current || typeof window === 'undefined') return
    persistSplitLayout(store, layout)
    persistWorkingSet(store, workingSetFromLayout(layout))
  }, [layout, store])
  return { shown, state, project, hydrated: hydratedRef.current, adoptRouteChat, releaseCommitted }
}

/**
 * The page's chat, closed while the page still names it: the pane holds a chat it leaves until the next one can
 * paint (selection-commit.ts), and projecting the chat it still has committed would put the closed tab back in front. Released, it
 * stays out of the shown layout until the page names another chat.
 */
function useReleasedCommitted(committedId: string | null) {
  const releasedRef = useRef<string | null>(null)
  useEffect(() => {
    if (releasedRef.current !== committedId) releasedRef.current = null
  }, [committedId])
  const releaseCommitted = useCallback((sessionId: string) => { releasedRef.current = sessionId }, [])
  return { releasedRef, releaseCommitted }
}

/**
 * The URL's chat, once the layout has loaded, opened where the operator is looking (focused) as it changes. A chat
 * the page adopted as its own while a page tab is in front (the returned `adoptRouteChat`) is already where it
 * belongs: focusing it would take focus from the tab the address just opened.
 */
function useFollowCommitted(
  committedId: string | null,
  hydratedRef: { current: boolean },
  deadRef: { current: ReadonlySet<string> },
  setLayout: Dispatch<SetStateAction<SplitLayout>>,
) {
  const adoptedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!hydratedRef.current || !committedId || deadRef.current.has(committedId)) return
    deadRef.current = NO_IDS
    if (adoptedRef.current === committedId) { adoptedRef.current = null; return }
    setLayout((current) => openInFocusedGroup(current, committedId))
  }, [committedId, deadRef, hydratedRef, setLayout])
  return useCallback((sessionId: string | null) => { adoptedRef.current = sessionId }, [])
}

/** Remembers the tabs `after` no longer holds, oldest first and the one in front last, as a close one by one would have. */
function rememberClosedBy(before: SplitLayout, after: SplitLayout): void {
  const front = focusedGroup(before)?.activeTab
  const rank = (id: string) => (id === front ? Number.MAX_SAFE_INTEGER : before.focusHistory.lastIndexOf(id))
  groupsOf(before).flatMap((group) => group.tabs)
    .filter((id) => !groupOfSession(after, id))
    .sort((a, b) => rank(a) - rank(b))
    .forEach((id) => closedTabs.remember(id))
}

function useSplitControls(
  layout: SplitLayout,
  setLayout: Dispatch<SetStateAction<SplitLayout>>,
  project: (layout: SplitLayout) => SplitLayout,
  /** Keeps a closed route chat out of the shown layout until the route moves on (useReleasedCommitted). */
  release: (sessionId: string) => void,
): SplitLayoutControls {
  const resize = useCallback((columns: number, splitId: string, childIds: string[], sizes: number[]) => {
    setLayout((current) => setVisibleSplitSizes(materializeLayout(current, columns), splitId, childIds, sizes))
  }, [setLayout])
  const equalize = useCallback((columns: number, splitId: string) => {
    setLayout((current) => equalizeSplit(materializeLayout(current, columns), splitId))
  }, [setLayout])
  // On the layout as shown, which the strip predicted the placement on (pane-tab-ops place).
  const place = useCallback((groupId: string, sessionId: string, index: number) => {
    setLayout((current) => placeTab(project(current), groupId, sessionId, index))
  }, [project, setLayout])
  const close = useCallback((sessionId: string) => {
    if (groupOfSession(layout, sessionId) && !isPinned(layout, sessionId)) {
      closedTabs.remember(sessionId)
      release(sessionId)
    }
    setLayout((current) => closeUserTab(current, sessionId))
  }, [layout, release, setLayout])
  // A bulk close remembers what it took out, the tab in front last, so reopening brings that one back first.
  const closeWith = useCallback((close: (layout: SplitLayout) => SplitLayout) => {
    rememberClosedBy(layout, close(layout))
    setLayout((current) => close(current))
  }, [layout, setLayout])
  const closeAll = useCallback(() => closeWith(closeAllUnpinned), [closeWith])
  const closeOthers = useCallback(() => closeWith(closeOtherUnpinned), [closeWith])
  const keep = useCallback((sessionId: string) => setLayout((current) => keepTab(current, sessionId)), [setLayout])
  const pin = useCallback((tabId: string) => setLayout((current) => pinTab(current, tabId)), [setLayout])
  const unpin = useCallback((tabId: string) => setLayout((current) => unpinTab(claimCallPin(current, tabId), tabId)), [setLayout])
  const duplicate = useCallback((tabId: string) => setLayout((current) => duplicateAppTab(project(current), tabId)), [project, setLayout])
  const show = useCallback((tabId: string) => setLayout((current) => showTab(current, tabId)), [setLayout])
  const focusPane = useCallback((tabId: string) => setLayout((current) => focusGroupOfTab(current, tabId)), [setLayout])
  const snap = useCallback((groupId: string, kind: SnapId, columns: number) => {
    setLayout((current) => snapLayout(project(current), groupId, kind, columns))
  }, [project, setLayout])
  const splitRight = useCallback((groupId: string, columns: number, room: SplitRoom) => {
    setLayout((current) => splitRightLayout(project(current), groupId, columns, room))
  }, [project, setLayout])
  return useMemo(() => ({ layout, resize, equalize, place, close, closeAll, closeOthers, keep, pin, unpin, duplicate, show, focusPane, snap, splitRight }), [close, closeAll, closeOthers, duplicate, equalize, focusPane, layout, keep, pin, place, resize, show, snap, splitRight, unpin])
}

/** A document opened as the layout op leaves it. */
const asOpened = (_before: SplitLayout, after: SplitLayout): SplitLayout => after

/**
 * Opens a document as a tab beside `ownerSessionId`'s chat (else the focused one), on the layout as shown (the
 * URL's chat in it); `settle` adds what the open records (a view's `openedFrom`). False when there is no chat on
 * screen to open it beside, or the stored layout has yet to load over this one, so the caller can fall back:
 * until the session list first loads (or if it never does) links open in a browser tab, as they did before file
 * tabs, rather than land in a layout hydration is about to replace.
 */
function useDocOpener(shown: SplitLayout, hydrated: boolean, project: (layout: SplitLayout) => SplitLayout, setLayout: Dispatch<SetStateAction<SplitLayout>>) {
  return useCallback((ownerSessionId: string | null, tabId: string, settle: (before: SplitLayout, after: SplitLayout) => SplitLayout = asOpened) => {
    if (!hydrated || (openDocTab(shown, ownerSessionId, tabId) === shown && !groupOfSession(shown, tabId))) return false
    setLayout((current) => {
      const before = project(current)
      return settle(before, openDocTab(before, ownerSessionId, tabId))
    })
    return true
  }, [hydrated, project, setLayout, shown])
}

/** The page's openers for tabs other than the route's chat: a file or a Todo beside a chat, a new chat. */
function useTabOpeners(
  shown: SplitLayout,
  hydrated: boolean,
  project: (layout: SplitLayout) => SplitLayout,
  setLayout: Dispatch<SetStateAction<SplitLayout>>,
) {
  const openDoc = useDocOpener(shown, hydrated, project, setLayout)
  const openFile = useCallback((ownerSessionId: string | null, file: FileTabRef) => openDoc(ownerSessionId, fileTabId(file)), [openDoc])
  /** A file the gateway holds (a picture, an attachment) as a tab beside the chat that showed it, as openFile does for a path.
   *  One opened from a Todo's tab records that Todo, which groups it with the Todo's other tabs (tab-groups.ts). */
  const openView = useCallback((ownerSessionId: string | null, file: ViewTabRef) => {
    const tabId = viewTabId(file)
    return openDoc(ownerSessionId, tabId, (before, after) => withOpenedFrom(before, after, tabId, ownerSessionId))
  }, [openDoc])
  /** A Todo opened as a tab beside the chat that linked it, as openFile does for a file. */
  const openTodo = useCallback((ownerSessionId: string | null, todoId: string) => openDoc(ownerSessionId, todoTabId(todoId)), [openDoc])
  /** A background sub-agent's conversation as a tab beside the chat that launched it: always, held until the layout loads. */
  const openSubagent = useSubagentTabOpener(hydrated, project, setLayout)
  /** A new chat (addressed to `employee`, if given) as a tab of the focused pane, or a pane of its own
   *  beside standalone tabs. False when the layout holds nothing to open it beside, or has yet to load,
   *  so the caller falls back to the route's own composer. */
  const openNewChat = useCallback((employee: string | null, fromEmpty = false) => {
    if (!hydrated || (!fromEmpty && !canOpenNewChatTab(shown))) return false
    setLayout((current) => openNewChatTab(project(current), employee, { fromEmpty }))
    return true
  }, [hydrated, project, shown])
  const openTodosTab = useTodosTabOpener(hydrated, project, setLayout)
  /** A Todo's sub-board, opened and pinned as a tab. */
  const openTodoBoard = useTodoBoardTabOpener(hydrated, project, setLayout)
  /** A board in a tab of its own, and that tab changing board (split-layout.ts replaceDocTab). */
  const openBoardTab = useCallback((tabId: string) => {
    setLayout((current) => openDocTab(project(current), null, tabId))
  }, [project, setLayout])
  const replaceBoardTab = useCallback((fromId: string, toId: string) => {
    setLayout((current) => replaceDocTab(project(current), fromId, toId))
  }, [project, setLayout])
  /** The tab an address names (route-tab.ts), opened or focused with the state it carries. */
  const openRoute = useCallback((tab: RouteTab) => {
    setLayout((current) => openRouteTab(project(current), tab))
  }, [project, setLayout])
  /** A tab's inner state set where it is, focusing nothing: a page behind another settling its own address. */
  const setTabState = useCallback((tabId: string, state: unknown) => {
    setLayout((current) => withTabState(project(current), tabId, state))
  }, [project, setLayout])

  return { openFile, openView, openTodo, openSubagent, openNewChat, openTodosTab, openTodoBoard, openBoardTab, replaceBoardTab, openRoute, setTabState }
}

/** What bringing a closed tab back asks of the page: a chat is the route's to open, any other tab is already shown. */
export type ReopenResult = { kind: 'chat'; sessionId: string } | { kind: 'tab'; tabId: string }

/**
 * The closed-tab history's two ends: a tab closed by the operator goes on it (`noteClosed`, for the closes that
 * do not pass through `split.close`), and `reopenClosed` takes the newest back off. `canOpenChat` says which chats
 * still exist. A chat is handed back for the page to open as it opens any chat (the route and the layout follow);
 * a document is put back beside the chat in view, or in a pane of its own when no chat is.
 */
function useClosedTabControls(shown: SplitLayout, project: (layout: SplitLayout) => SplitLayout, setLayout: Dispatch<SetStateAction<SplitLayout>>) {
  const noteClosed = useCallback((tabId: string) => {
    if (groupOfSession(shown, tabId) && !isPinned(shown, tabId)) closedTabs.remember(tabId)
  }, [shown])
  const reopenClosed = useCallback((canOpenChat: (sessionId: string) => boolean): ReopenResult | null => {
    const tabId = closedTabs.take((id) => !groupOfSession(shown, id) && (!isChatTabId(id) || canOpenChat(id)))
    if (!tabId) return null
    if (isChatTabId(tabId)) {
      setLayout((current) => reopenChatTab(project(current), tabId))
      return { kind: 'chat', sessionId: tabId }
    }
    setLayout((current) => {
      const before = project(current)
      const beside = openDocTab(before, null, tabId)
      return beside === before ? openStandaloneTab(before, tabId) : beside
    })
    return { kind: 'tab', tabId }
  }, [project, setLayout, shown])
  return { noteClosed, reopenClosed }
}

/**
 * How a tab leaves the layout: a close the user asked for (`remove`), or a chat that is gone (`vanish`). Either
 * releases the route's chat when it moves the route off it (`release`, which the tab strip's close uses too).
 */
function useCloseControls(
  committedId: string | null,
  shown: SplitLayout,
  releaseCommitted: (sessionId: string) => void,
  setLayout: Dispatch<SetStateAction<SplitLayout>>,
) {
  // The route's chat, closed: until the route names the chat that takes over, projecting it would open it again in the
  // focused group for a commit, laying the closed chat over the survivor and remounting the survivor after (MAR-734).
  // Only a close that moves the route off it: one that leaves the route on it (it was not the chat in front) releases
  // nothing, or the address would go on naming a chat the layout never opens again, and choosing it would do nothing.
  const release = useCallback((sessionId: string) => {
    const owner = groupOfSession(shown, sessionId)
    if (sessionId === committedId && owner && isRouteChat(shown, owner, sessionId)) releaseCommitted(sessionId)
  }, [committedId, releaseCommitted, shown])
  /** A close the user asked for, that tab alone; or, with `replacementId`, a new chat's tab handing its slot to the
   *  chat its first send created. */
  const remove = useCallback((sessionId: string, replacementId?: string | null) => {
    release(sessionId)
    setLayout((current) => (replacementId ? replaceSession(current, sessionId, replacementId) : closeSession(current, sessionId)))
  }, [release, setLayout])
  /** A chat that is gone (deleted, archived): it leaves with the documents beside it, as hydration drops them
   *  (closeVanishedChat), or gives its slot to `replacementId`. */
  const vanish = useCallback((sessionId: string, replacementId?: string | null) => {
    release(sessionId)
    setLayout((current) => (replacementId ? replaceSession(current, sessionId, replacementId) : closeVanishedChat(current, sessionId)))
  }, [release, setLayout])
  return { release, remove, vanish }
}

/**
 * useChatWorkingSet's contract ({ state, add, focus, remove }) over the split layout, plus its
 * own controls, so the page's URL sync, eviction and phone path keep reading a working set
 * while the layout owns it.
 */
export function useSplitWorkingSet(
  committedId: string | null,
  sessions: Array<{ id?: unknown }> | undefined,
  /** The URL's selection while the pane is held on the chat before it (selection-commit.ts). */
  heldId: string | null = null,
  /** Where the layout is kept, for a workspace that keeps its own; the same object on every render. */
  store: LayoutStore = BROWSER_STORE,
) {
  const [layout, setLayout] = useState<SplitLayout>(() => (
    committedId ? createPreviewLayout(committedId) : emptySplitLayout()
  ))
  const { shown, state, project, hydrated, adoptRouteChat, releaseCommitted } = useLayoutSync(committedId, heldId, sessions, [layout, setLayout], store)
  const { release, remove, vanish } = useCloseControls(committedId, shown, releaseCommitted, setLayout)
  const split = useSplitControls(shown, setLayout, project, release)

  const add = useCallback((sessionId: string) => {
    setLayout((current) => evictToCap(appendSession(current, sessionId), viewportCap()))
  }, [])
  const focus = useCallback((sessionId: string) => {
    setLayout((current) => focusSession(current, sessionId))
  }, [])
  const drop = useCallback((sessionId: string, hit: SplitDropHit, context: SplitDropContext) => {
    setLayout((current) => applySplitDrop(current, sessionId, hit, context))
  }, [])
  /** The working set once `sessionId` closes, for the page to follow focus. The upstream
   * prediction (removeWorkingSetSession on `state`) cannot see a group's hidden tabs, which is
   * what the pane falls back to. */
  const afterRemove = useCallback((sessionId: string) => workingSetFromLayout(closeSession(shown, sessionId)), [shown])
  const { openFile, openView, openTodo, openSubagent, openNewChat, openTodosTab, openTodoBoard, openBoardTab, replaceBoardTab, openRoute, setTabState } = useTabOpeners(shown, hydrated, project, setLayout)
  useForgetClosedTabs(layout)
  useCallPin(layout, hydrated, setLayout)
  /** Tabs brought in from outside the layout (the phone's old list of chats), by an edit that adds them and moves nothing. */
  const adoptTabs = useCallback((edit: (layout: SplitLayout) => SplitLayout) => setLayout(edit), [])
  const { noteClosed, reopenClosed } = useClosedTabControls(shown, project, setLayout)

  return { state, add, focus, remove, vanish, drop, split, afterRemove, openFile, openView, openTodo, openSubagent, openNewChat, openTodosTab, openTodoBoard, openBoardTab, replaceBoardTab, openRoute, setTabState, adoptRouteChat, adoptTabs, noteClosed, reopenClosed, releaseCommitted, hydrated }
}
