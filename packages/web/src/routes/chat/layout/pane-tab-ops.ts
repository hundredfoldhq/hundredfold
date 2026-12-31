import type { PaneTabItem, PaneTabStripProps } from './pane-tab-strip'
import { findGroup, paneSessionForTab, placeTab, resolveDragTab, type LayoutGroup, type SplitLayout } from './split-layout'
import { fileTabTitle, parseFileTabId } from './file-tab'
import { parseSubagentTabId, subagentTabTitle } from './subagent-tab'
import { parseViewTabId, viewTabTitle } from './view-tab'
import { CALENDAR_TAB_TITLE, isBoardTabId, isCalendarTabId, isNewChatTabId, isTodosTabId, parseTodoBoardTabId, parseTodoTabId, TODOS_TAB_TITLE } from './tab-kind'
import { isAppTabId, tabTitle } from '@/components/shell/tabs/registry'
import { isPreviewIn } from './pinned-order'
import { noteLook, parseNoteTabId } from '@/routes/notes/note-address'
import { displayOrder, groupStripTabs, runsOf, storedSlot, todoOfTab, type StripEntry } from './tab-groups'
import type { TabStatus } from './tab-status'

/** What the strip shows for one session; supplied by whoever knows the session list. */
export interface PaneTabSession {
  /** The session's own title; empty while it has none, which the tab shows as its employee's name. */
  title: string
  employee?: string
  /** The employee's display name, where the roster has it. */
  employeeName?: string
  /** Running, waiting or failed, queued and unread (tab-status.ts). */
  state?: TabStatus
  /** The Todo the session is linked to, which groups its tab with the Todo's (tab-groups.ts). */
  todoId?: string | null
}

export type PaneTabSessionLookup = (sessionId: string) => PaneTabSession | undefined

/** A chat's tab: its title, else its employee's name, else "Chat"; the tooltip adds the employee. */
function chatTabItem(sessionId: string, session: PaneTabSession | undefined, preview: boolean): PaneTabItem {
  const title = session?.title || session?.employeeName || 'Chat'
  return { id: sessionId, employee: session?.employee, state: session?.state, title, tooltip: chatTooltip(title, session?.employeeName), preview: preview || undefined }
}

/** "<title> — <employee>", or nothing to add when the title already is the employee's name. */
function chatTooltip(title: string, employeeName: string | undefined): string | undefined {
  return employeeName && employeeName !== title ? `${title} — ${employeeName}` : undefined
}

/** A group's tabs as the strip draws them (tab-groups.ts): app tabs, pinned tabs, then the rest with each Todo's tabs together. */
export function stripEntries(group: LayoutGroup, lookup: PaneTabSessionLookup, pinned: readonly string[] = [], tabState: Readonly<Record<string, unknown>> = {}): StripEntry[] {
  const inputs = { sessionTodo: (id: string) => lookup(id)?.todoId ?? null, tabState }
  return groupStripTabs(group.tabs, pinned, (id) => todoOfTab(id, inputs))
}

/** A group's tab list as strip items, in the order the strip draws them; the pinned ones are marked, and
 * none of them can be closed. A session the lookup does not know yet still gets a tab. */
export function paneTabItems(group: LayoutGroup, lookup: PaneTabSessionLookup, pinned: readonly string[] = [], tabState: Readonly<Record<string, unknown>> = {}): PaneTabItem[] {
  const entries = stripEntries(group, lookup, pinned, tabState)
  const runOf = runsOf(entries)
  const heads = new Set(entries.flatMap((entry) => (entry.type === 'group' && entry.head ? [entry.head] : [])))
  const byId = new Map(paneTabItemsOf(group, lookup).map((item) => [item.id, item]))
  return displayOrder(entries).map((id) => {
    const item: PaneTabItem = { ...byId.get(id)! }
    // The italic preview tabs are the group's, of whatever kind (FR-033): the chats' and the notes'.
    if (isPreviewIn(group, id)) item.preview = true
    const run = runOf(id)
    if (run) { item.group = run; if (heads.has(id)) item.groupHead = true }
    return pinned.includes(id) ? { ...item, pinned: true, closable: false } : item
  })
}

/** The boards' and the calendar's tabs. A board of its own is named by the strips, from the departments and projects
 *  (routes/todos/board/board-tab-name.ts). */
function screenTabItem(id: string): PaneTabItem | null {
  if (isTodosTabId(id)) return { id, kind: 'todos', title: TODOS_TAB_TITLE }
  if (isCalendarTabId(id)) return { id, kind: 'calendar', title: CALENDAR_TAB_TITLE }
  return isBoardTabId(id) ? { id, kind: 'board', title: 'Board' } : null
}

function paneTabItemsOf(group: LayoutGroup, lookup: PaneTabSessionLookup): PaneTabItem[] {
  return group.tabs.map((sessionId) => {
    const file = parseFileTabId(sessionId)
    if (file) return { id: sessionId, kind: 'file', title: fileTabTitle(file.path), filePath: file.path }
    // The label reads the Todo's title from the mention preview cache (pane-kind-tab-label.tsx).
    const todoId = parseTodoTabId(sessionId)
    if (todoId) return { id: sessionId, kind: 'todo', title: todoId }
    // Its label reads the same title, and puts "Board ·" before it.
    const boardOf = parseTodoBoardTabId(sessionId)
    if (boardOf) return { id: sessionId, kind: 'todo-board', title: boardOf }
    const subagent = parseSubagentTabId(sessionId)
    if (subagent) return { id: sessionId, kind: 'subagent', title: subagentTabTitle(subagent) }
    const view = parseViewTabId(sessionId)
    if (view) return { id: sessionId, kind: 'view', title: viewTabTitle(view) }
    const screen = screenTabItem(sessionId)
    if (screen) return screen
    if (isNewChatTabId(sessionId)) return { id: sessionId, kind: 'new-chat', title: 'New chat' }
    if (isAppTabId(sessionId)) return { id: sessionId, kind: 'app', title: tabTitle(sessionId, undefined) }
    // Its title, and whether it has a canvas, are named by the strips from the notes lists (use-note-names.ts).
    const note = parseNoteTabId(sessionId)
    if (note) return { id: sessionId, kind: 'note', title: 'Note', noteLook: noteLook(note) }
    return chatTabItem(sessionId, lookup(sessionId), group.previewTab === sessionId)
  })
}

/** The tab list the strip of `groupId` renders, or empty once the group is gone. */
export function tabsOfGroup(layout: SplitLayout, groupId: string, lookup: PaneTabSessionLookup): PaneTabItem[] {
  const group = findGroup(layout, groupId)
  return group ? paneTabItems(group, lookup) : []
}

/**
 * Shows a tab, then moves the route to its pane's chat: the tab itself for a chat, the chat it sits
 * beside for a document or a new chat, and nowhere when its pane holds no chat. The chat is resolved
 * on `after`, the layout once the tab is where it is going, so a tab placed a moment ago (not yet
 * committed) is found where it landed. Showing comes first for every kind: focusing a chat whose pane
 * shows another tab over it would keep that tab.
 */
export function selectTab(after: SplitLayout, tabId: string, show: (tabId: string) => void, route: (sessionId: string) => void): void {
  const chat = paneSessionForTab(after, tabId)
  show(tabId)
  if (chat) route(chat)
}

/** The layout edits a strip can ask for, and the route move that follows a tab becoming the shown one. */
export interface PaneTabOps {
  /** The layout the strip was drawn from, which a placement is applied to. */
  layout: SplitLayout
  /** Puts a tab in a group at a slot: adds a new one, moves one between groups, or re-orders. */
  place: (groupId: string, sessionId: string, index: number) => void
  /** Closes a tab; when it was the shown one, the route moves to the chat that takes its place. */
  close: (sessionId: string) => void
  /** Makes a tab the shown one, and its group's chat the route's (resolved on `after`, if given). */
  select: (sessionId: string, after?: SplitLayout) => void
  keep: (sessionId: string) => void
  pin: (sessionId: string) => void
  unpin: (sessionId: string) => void
  /** Opens another tab of the app a tab shows. */
  duplicate?: (tabId: string) => void
  /** Saves a chat tab's new title to its session. A strip has nowhere to show a failed save: the list refetches and the tab shows the title the session has. */
  rename?: (sessionId: string, title: string) => void | Promise<void>
}

type StripHandlers = Pick<PaneTabStripProps, 'onActivate' | 'onClose' | 'onReorder' | 'onMoveIn' | 'onDropSession' | 'onKeep' | 'onPin' | 'onUnpin' | 'onDuplicate' | 'onRename'>

/**
 * The strip's callbacks for one group. Re-ordering, moving between groups and adding a sidebar chat
 * are all one placement; placing a tab shows it, so the route follows. `drawn` is the order the strip
 * drew the tabs in, with each tab's run (paneTabItems): the strip's drop index counts that order, and is
 * mapped back to the stored one (tab-groups.ts storedSlot).
 */
export function paneTabHandlers(groupId: string, ops: PaneTabOps, drawn?: readonly Pick<PaneTabItem, 'id' | 'group'>[]): StripHandlers {
  const runOf = new Map((drawn ?? []).map((item) => [item.id, item.group ?? null]))
  const storedIndex = (sessionId: string, index: number) => {
    const stored = findGroup(ops.layout, groupId)?.tabs
    return drawn && stored ? storedSlot(drawn.map((item) => item.id), stored, sessionId, index, (id) => runOf.get(id) ?? null) : index
  }
  const place = (draggedId: string, drawnIndex: number) => {
    // A new chat's drag names no tab yet: the tab it becomes is the one stored, placed and then selected, so the route follows it.
    const { tabId: sessionId } = resolveDragTab(ops.layout, draggedId)
    const index = storedIndex(sessionId, drawnIndex)
    const after = placeTab(ops.layout, groupId, sessionId, index)
    // The drag itself is handed on: the layout edit resolves it on its own layout, which is what takes the serial.
    ops.place(groupId, draggedId, index)
    ops.select(sessionId, after)
  }
  return {
    onActivate: (tabId) => ops.select(tabId),
    onClose: ops.close,
    onReorder: place,
    onMoveIn: (_fromGroupId, sessionId, index) => place(sessionId, index),
    onDropSession: place,
    onKeep: ops.keep,
    onPin: ops.pin,
    onUnpin: ops.unpin,
    onDuplicate: ops.duplicate,
    onRename: ops.rename ? (sessionId, title) => { void Promise.resolve(ops.rename?.(sessionId, title)).catch(() => {}) } : undefined,
  }
}
