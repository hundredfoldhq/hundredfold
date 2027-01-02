import type { ChatWorkingSet } from '../working-set'
import { customAppTabId, parseCustomAppDragId, parseCustomAppTabId } from '@/apps/app-tabs'
import { NEW_CHAT_DRAG_TAB_ID, isBoardTabId, isCalendarTabId, isChatTabId, isDocTabId, isTodoBoardTabId, isTodosTabId, newChatTabId, parseNewChatTabId } from './tab-kind'
import { evictionVictim, isPreviewIn, isStandaloneTab, normalizeGroup, pinnedAfterReplace, pinnedFirst, withoutPreview } from './pinned-order'
import { isAppTabId } from '@/components/shell/tabs/registry'
import { isSubagentTabId } from './subagent-tab'

/**
 * The editor-group layout: a tree of row/column splits whose leaves are groups, each holding an
 * ordered tab list and the tab it shows. It is the source of truth for the multi-pane surface;
 * the flat working set the rest of the page reads (URL sync, eviction, the phone path) is
 * projected from it by workingSetFromLayout, one member per group.
 *
 * `auto` marks a layout the operator has not arranged yet. Its root is a flat row of groups and
 * its geometry is the upstream auto grid (grid-layout.ts / grid-cells.ts), so a working set that
 * was never split looks and drops exactly as it did before this model existed. The first split
 * or resize materializes it into real rows and columns and clears the flag.
 *
 * A tab is a session id, a new chat's composer, or a document — a file preview or a Todo (tab-kind.ts).
 * A group usually holds a chat, which is the pane's chat whichever tab it shows (paneSessionOf), and
 * the documents opened beside it. A new chat is a pane of its own in the same way a chat is, and
 * becomes that chat, in place, when its first send creates it (replaceSession). A document dragged
 * out to its own pane makes a document-only group, whose pane key is its shown tab (paneKeyOf). Every
 * tab anchors the layout: it lives in the app shell, which needs no chat, so it empties only when its last
 * tab closes (and the shell then shows the new-chat empty pane). Closing a tab closes that tab alone: the
 * documents opened beside a group's only chat stay in its group (now a document pane), as does every
 * standalone tab (the Todos board, an app page, a pinned tab: pinned-order.ts) and every other pane. The working set only ever
 * sees chats (workingSetFromLayout), and feeds session pruning; the URL follows the focused tab, whatever
 * its kind (components/shell/tabs/registry.ts). The grid sees every pane (paneKeysFromLayout).
 */

export type SplitDirection = 'row' | 'column'
export type SplitSide = 'left' | 'right' | 'top' | 'bottom'

export interface LayoutGroup {
  type: 'group'
  id: string
  /** Presentation order of the group's tabs. Never empty: an emptied group is removed. */
  tabs: string[]
  activeTab: string
  /** The tab opened by ordinary navigation and not yet kept (VS Code's italic preview tab): one of
   * `tabs`, at most one per group. The next ordinary open replaces it; placing, moving, keeping or
   * working in it makes it an ordinary tab. */
  previewTab?: string
  /** The notes' preview, kept apart from the chats' (`previewTab`) so that neither ever takes the other's place:
   * the note ordinary navigation opened here and nobody has kept. The next note opened replaces it. */
  previewNote?: string
}

export interface LayoutSplit {
  type: 'split'
  id: string
  /** 'row' lays children out side by side, 'column' stacks them. */
  direction: SplitDirection
  /** At least two, and never a split of the same direction (those are flattened). */
  children: LayoutNode[]
  /** One per child, each positive, summing to 1. */
  sizes: number[]
}

export type LayoutNode = LayoutGroup | LayoutSplit

export interface SplitLayout {
  root: LayoutNode | null
  auto: boolean
  focusedGroupId: string | null
  /** Every tab, least to most recently focused. Drives eviction and tab fallback. */
  focusHistory: string[]
  /** The pinned tabs, of any kind (pinned-tabs.ts). Each group keeps its pinned tabs first. */
  pinned: string[]
  /** The tab a voice call is holding pinned (call-pin.ts). `added` is false for a pin that is the person's own. */
  callPin?: { tabId: string; added: boolean }
  /** Next id suffix. Ids are allocated from the layout so the ops stay pure and replayable. */
  nextId: number
  /** Each tab's inner state (a Settings section, a cron job), by tab id. Dropped with its tab. */
  tabState: Record<string, unknown>
}

export function emptySplitLayout(): SplitLayout {
  return { root: null, auto: true, focusedGroupId: null, focusHistory: [], pinned: [], nextId: 1, tabState: {} }
}

export function groupsOf(layout: SplitLayout): LayoutGroup[] {
  const groups: LayoutGroup[] = []
  const walk = (node: LayoutNode) => {
    if (node.type === 'group') groups.push(node)
    else node.children.forEach(walk)
  }
  if (layout.root) walk(layout.root)
  return groups
}

export function findGroup(layout: SplitLayout, groupId: string): LayoutGroup | null {
  return groupsOf(layout).find((group) => group.id === groupId) ?? null
}

export function groupOfSession(layout: SplitLayout, sessionId: string): LayoutGroup | null {
  return groupsOf(layout).find((group) => group.tabs.includes(sessionId)) ?? null
}

export function findSplit(layout: SplitLayout, splitId: string): LayoutSplit | null {
  let found: LayoutSplit | null = null
  const walk = (node: LayoutNode) => {
    if (found || node.type === 'group') return
    if (node.id === splitId) found = node
    else node.children.forEach(walk)
  }
  if (layout.root) walk(layout.root)
  return found
}

/** The focused group's tabs and shown tab, else null when no group has focus: the list the tab
 * shortcuts (Cmd+Opt+1-9, Cmd+Shift+[ / ], Cmd+W) act on, which is the strip its pane shows. */
export function focusedGroupTabs(layout: SplitLayout): { tabs: string[]; active: string } | null {
  const group = focusedGroup(layout)
  return group && group.tabs.length > 0 ? { tabs: group.tabs, active: group.activeTab } : null
}

/** Whether the layout holds a group with a tab: every such group's pane shows a tab strip, whether it holds one tab or several. */
export function hasPaneGroup(layout: SplitLayout): boolean {
  return groupsOf(layout).some((group) => group.tabs.length > 0)
}

export function focusedGroup(layout: SplitLayout): LayoutGroup | null {
  return layout.focusedGroupId ? findGroup(layout, layout.focusedGroupId) : null
}

/**
 * The chat a group's pane belongs to: its shown tab when that is a chat (or a new chat), else (a
 * document is shown) its most recently focused one. Empty for a document-only group, which has no
 * chat: ask paneKeyOf for what identifies its pane. A new chat is no session: the route asks
 * routeSessionOf.
 */
export function paneSessionOf(target: LayoutGroup, focusHistory: readonly string[]): string {
  return shownOrRecent(target, focusHistory, (id) => !isDocTabId(id))
}

/**
 * The chat the route follows for a group's pane: its shown tab when that is a chat, else (a document
 * or a new chat is shown over it) its most recently focused chat. Empty for a group with no chat (a
 * document-only pane, a lone new chat's).
 */
export function routeSessionOf(target: LayoutGroup, focusHistory: readonly string[]): string {
  return shownOrRecent(target, focusHistory, isChatTabId)
}

/** Whether `sessionId` (a tab of `owner`) is the chat the route is on: its pane's, when that pane has
 * focus, or the working set's when a pane with no chat has it instead. Closing it moves the route. */
export function isRouteChat(layout: SplitLayout, owner: LayoutGroup, sessionId: string): boolean {
  const shownInFocused = layout.focusedGroupId === owner.id
    && (owner.activeTab === sessionId || paneSessionOf(owner, layout.focusHistory) === sessionId)
  return shownInFocused || workingSetFromLayout(layout).focusedId === sessionId
}

/** Whether the pane of `groupId` is still in `layout` with no chat in it: a close took its only chat and left the
 * documents beside it. The pane keeps the focus, so the route must move without refocusing another pane. */
export function keepsChatlessPane(layout: SplitLayout, groupId: string): boolean {
  const pane = findGroup(layout, groupId)
  return pane !== null && !routeSessionOf(pane, layout.focusHistory)
}

/** The group's shown tab when `kind` accepts it, else its most recently focused tab that it accepts. */
function shownOrRecent(target: LayoutGroup, focusHistory: readonly string[], kind: (tabId: string) => boolean): string {
  if (kind(target.activeTab)) return target.activeTab
  const tabs = target.tabs.filter(kind)
  return [...focusHistory].reverse().find((id) => tabs.includes(id)) ?? tabs[0] ?? ''
}

/**
 * What identifies a group's pane in the grid: its chat (or new chat) for a group that holds one, else
 * its shown document (a document-only group). A tab id of another kind never collides with a session
 * id, and it is the id the drag that made the pane carried.
 */
export function paneKeyOf(target: LayoutGroup, focusHistory: readonly string[]): string {
  return paneSessionOf(target, focusHistory) || target.activeTab
}

/** Every pane's key, in tree order: the working set's chats plus the file-only panes. */
export function paneKeysFromLayout(layout: SplitLayout): string[] {
  return groupsOf(layout).map((group) => paneKeyOf(group, layout.focusHistory))
}

/** Each group's id by its pane's key: how a pane key (a session id, or a file tab id) finds its group. */
export function groupIdsByPaneKey(layout: SplitLayout): Map<string, string> {
  return new Map(groupsOf(layout).map((group) => [paneKeyOf(group, layout.focusHistory), group.id]))
}

/** The chat whose pane shows `tabId` once that tab is shown: the tab itself for a chat, the chat
 * it sits beside for a document or a new chat. Null for a tab not in the layout, and for one whose
 * pane holds no chat, which has no session for the route to move to. */
export function paneSessionForTab(layout: SplitLayout, tabId: string): string | null {
  if (isChatTabId(tabId)) return groupOfSession(layout, tabId) ? tabId : null
  const shown = showTab(layout, tabId)
  const owner = groupOfSession(shown, tabId)
  return owner ? routeSessionOf(owner, shown.focusHistory) || null : null
}

/** The flat working set the upstream surfaces consume: each chat group's chat, in tree order. A
 * document-only pane or a new chat's has no chat and is not in it, so the URL and the persisted set
 * only ever see chats. */
export function workingSetFromLayout(layout: SplitLayout): ChatWorkingSet {
  const sessionIds = groupsOf(layout).map((group) => routeSessionOf(group, layout.focusHistory)).filter(Boolean)
  const focused = focusedGroup(layout)
  return setOf(layout, sessionIds, focused ? routeSessionOf(focused, layout.focusHistory) : null)
}

/** workingSetFromLayout over every pane, document-only and new-chat ones included: the keys the grid
 * mounts, and the set its capacity and overflow are worked out on. */
export function paneSetFromLayout(layout: SplitLayout): ChatWorkingSet {
  const focused = focusedGroup(layout)
  return setOf(layout, paneKeysFromLayout(layout), focused ? paneKeyOf(focused, layout.focusHistory) : null)
}

function setOf(layout: SplitLayout, ids: string[], focusedKey: string | null): ChatWorkingSet {
  const members = new Set(ids)
  const known = layout.focusHistory.filter((id) => members.has(id))
  const history = [...ids.filter((id) => !known.includes(id)), ...known]
  const focusedId = focusedKey || history.at(-1) || null
  if (focusedId) {
    history.splice(history.indexOf(focusedId), 1)
    history.push(focusedId)
  }
  return { sessionIds: ids, focusedId, focusHistory: history }
}

function allocate(layout: SplitLayout, prefix: 'g' | 's'): [string, SplitLayout] {
  return [`${prefix}${layout.nextId}`, { ...layout, nextId: layout.nextId + 1 }]
}

function group(id: string, tabs: string[], activeTab = tabs[0]): LayoutGroup {
  return { type: 'group', id, tabs, activeTab }
}

export function normalizeSizes(sizes: readonly number[], count: number): number[] {
  const valid = sizes.length === count && sizes.every((size) => Number.isFinite(size) && size > 0)
  if (!valid) return Array.from({ length: count }, () => 1 / count)
  const total = sizes.reduce((sum, size) => sum + size, 0)
  return sizes.map((size) => size / total)
}

/** Restores the structural invariants after any edit: no empty groups, pinned tabs first in each group,
 * no single-child or same-direction-nested splits, sizes that sum to 1. */
function normalizeNode(node: LayoutNode, pinned: readonly string[]): LayoutNode | null {
  if (node.type === 'group') return normalizeGroup(node, pinned)
  const children: LayoutNode[] = []
  const sizes: number[] = []
  const inputSizes = normalizeSizes(node.sizes, node.children.length)
  node.children.forEach((child, index) => {
    const normalized = normalizeNode(child, pinned)
    if (!normalized) return
    if (normalized.type === 'split' && normalized.direction === node.direction) {
      normalized.children.forEach((grandchild, grandIndex) => {
        children.push(grandchild)
        sizes.push(inputSizes[index] * normalized.sizes[grandIndex])
      })
      return
    }
    children.push(normalized)
    sizes.push(inputSizes[index])
  })
  if (children.length === 0) return null
  if (children.length === 1) return children[0]
  return { ...node, children, sizes: normalizeSizes(sizes, children.length) }
}

export function mapNodes(node: LayoutNode, fn: (node: LayoutNode) => LayoutNode): LayoutNode {
  const mapped = fn(node)
  if (mapped !== node || mapped.type === 'group') return mapped
  const children = mapped.children.map((child) => mapNodes(child, fn))
  return children.every((child, index) => child === mapped.children[index])
    ? mapped
    : { ...mapped, children }
}

/** `settled` is false only mid-move: a tab in flight (detachForMove, detachForSplit) is on its way to a
 * group of the same layout, so its pin and its state stay until it lands. */
function withRoot(layout: SplitLayout, root: LayoutNode | null, settled = true): SplitLayout {
  const normalized = root ? normalizeNode(root, layout.pinned) : null
  const groupCount = normalized ? countGroups(normalized) : 0
  const groups = groupsOf({ ...layout, root: normalized })
  const focusedStillThere = groups.some((g) => g.id === layout.focusedGroupId)
  // A tab that is no chat and went with its group leaves history too: nothing will ever focus it again.
  const members = new Set(groups.flatMap((g) => g.tabs))
  // A single pane has no geometry worth keeping; dropping back to auto lets the next pane
  // arrive through the ordinary auto grid rather than a remembered 50/50 split.
  return {
    ...layout,
    root: normalized,
    // A tab in flight (settled false) is not in the tree yet, and keeps its pin and state until it lands.
    pinned: settled ? layout.pinned.filter((id) => members.has(id)) : layout.pinned,
    tabState: settled ? keptState(layout.tabState, members) : layout.tabState,
    auto: groupCount <= 1 ? true : layout.auto,
    focusedGroupId: focusedStillThere ? layout.focusedGroupId : null,
    focusHistory: layout.focusHistory.filter((id) => isChatTabId(id) || members.has(id)),
  }
}

/** `state` without the entries of tabs the layout no longer holds; `state` itself when it has none. */
function keptState(state: Record<string, unknown>, members: ReadonlySet<string>): Record<string, unknown> {
  const ids = Object.keys(state)
  if (ids.every((id) => members.has(id))) return state
  return Object.fromEntries(ids.filter((id) => members.has(id)).map((id) => [id, state[id]]))
}

/** Re-establishes every invariant on a layout from outside the ops (storage). */
export function normalizeLayout(layout: SplitLayout): SplitLayout {
  const normalized = refocus(withRoot(layout, layout.root))
  const members = new Set(groupsOf(normalized).flatMap((g) => g.tabs))
  return { ...normalized, focusHistory: [...new Set(normalized.focusHistory)].filter((id) => members.has(id)) }
}

function countGroups(node: LayoutNode): number {
  return node.type === 'group' ? 1 : node.children.reduce((sum, child) => sum + countGroups(child), 0)
}

function touch(history: readonly string[], sessionId: string): string[] {
  return [...history.filter((id) => id !== sessionId), sessionId]
}

/** When focus is lost (its group closed), it falls to the group of the most recent survivor. */
function refocus(layout: SplitLayout): SplitLayout {
  if (layout.focusedGroupId || !layout.root) return layout
  for (let index = layout.focusHistory.length - 1; index >= 0; index -= 1) {
    const owner = groupOfSession(layout, layout.focusHistory[index])
    if (owner) return { ...layout, focusedGroupId: owner.id }
  }
  return { ...layout, focusedGroupId: groupsOf(layout).at(-1)?.id ?? null }
}

/** Removes one tab without touching focus history. An emptied group disappears; a group that
 * loses its shown tab falls back to its most recently focused remaining tab. */
function detach(layout: SplitLayout, sessionId: string, settled = true): SplitLayout {
  const owner = groupOfSession(layout, sessionId)
  if (!owner || !layout.root) return layout
  const tabs = owner.tabs.filter((id) => id !== sessionId)
  let activeTab = owner.activeTab
  if (activeTab === sessionId) {
    const recent = [...layout.focusHistory].reverse().find((id) => tabs.includes(id))
    const index = owner.tabs.indexOf(sessionId)
    activeTab = recent ?? tabs[Math.min(index, tabs.length - 1)] ?? ''
  }
  const root = mapNodes(layout.root, (node) => (node === owner ? { ...owner, tabs, activeTab } : node))
  return withRoot(layout, root, settled)
}

/** An unarranged layout of one single-tab group per session, in the given order. */
export function createSplitLayout(sessionIds: readonly string[] = [], focusedId: string | null = null): SplitLayout {
  let layout = emptySplitLayout()
  const ids = [...new Set(sessionIds.map((id) => id.trim()).filter(Boolean))]
  const groups: LayoutGroup[] = []
  for (const sessionId of ids) {
    const [id, next] = allocate(layout, 'g')
    layout = next
    groups.push(group(id, [sessionId]))
  }
  let root: LayoutNode | null = groups[0] ?? null
  if (groups.length > 1) {
    const [id, next] = allocate(layout, 's')
    layout = next
    root = { type: 'split', id, direction: 'row', children: groups, sizes: normalizeSizes([], groups.length) }
  }
  layout = { ...withRoot(layout, root), focusHistory: ids }
  const focus = focusedId && ids.includes(focusedId) ? focusedId : ids.at(-1)
  return focus ? focusSession(layout, focus) : layout
}

/**
 * Turns an auto layout into real rows and columns: the grid the operator is looking at, row-major,
 * `columns` wide. A short last row keeps its panes at column width and hands the gap to its last
 * pane, since a split cannot hold an empty cell. Arranged layouts pass through untouched.
 */
export function materializeLayout(layout: SplitLayout, columns: number): SplitLayout {
  if (!layout.auto) return layout
  const groups = groupsOf(layout)
  const width = Math.max(1, Math.floor(columns))
  if (groups.length <= 1) return { ...layout, auto: false }
  let next = layout
  const rows: LayoutNode[] = []
  for (let start = 0; start < groups.length; start += width) {
    const chunk = groups.slice(start, start + width)
    if (chunk.length === 1) {
      rows.push(chunk[0])
      continue
    }
    const sizes = chunk.map((_, index) => (
      index < chunk.length - 1 ? 1 / width : (width - chunk.length + 1) / width
    ))
    const [id, allocated] = allocate(next, 's')
    next = allocated
    rows.push({ type: 'split', id, direction: 'row', children: chunk, sizes })
  }
  if (rows.length === 1) return { ...next, auto: false, root: normalizeNode(rows[0], layout.pinned) }
  const [id, allocated] = allocate(next, 's')
  const root: LayoutSplit = { type: 'split', id, direction: 'column', children: rows, sizes: normalizeSizes([], rows.length) }
  return { ...allocated, auto: false, root: normalizeNode(root, layout.pinned) }
}

/**
 * Focuses the group holding the session and shows that tab in it — unless the group is showing a tab
 * that is no chat (a document, a new chat) over this very chat, its most recent: focusing a pane, or
 * the route landing on the chat it already holds, keeps that tab in view. Only showTab switches away
 * from it.
 */
export function focusSession(layout: SplitLayout, sessionId: string): SplitLayout {
  const owner = groupOfSession(layout, sessionId)
  if (!owner) return layout
  const keepsShown = !isChatTabId(owner.activeTab) && routeSessionOf(owner, layout.focusHistory) === sessionId
  return keepsShown ? focusGroupOn(layout, owner, owner.activeTab, sessionId) : showTab(layout, sessionId)
}

/**
 * Focuses the group holding the tab, leaving whichever tab it shows shown: a click anywhere in a pane
 * with no chat, which must not undo the tab its own strip just switched to.
 */
export function focusGroupOfTab(layout: SplitLayout, tabId: string): SplitLayout {
  const owner = groupOfSession(layout, tabId)
  return owner ? focusGroupOn(layout, owner, owner.activeTab, owner.activeTab) : layout
}

/** Focuses the group holding the tab and shows that tab in it, file or chat. */
export function showTab(layout: SplitLayout, tabId: string): SplitLayout {
  const owner = groupOfSession(layout, tabId)
  return owner ? focusGroupOn(layout, owner, tabId, tabId) : layout
}

/** `owner` focused, showing `activeTab`, with `touched` the most recent tab. */
function focusGroupOn(layout: SplitLayout, owner: LayoutGroup, activeTab: string, touched: string): SplitLayout {
  if (!layout.root) return layout
  if (owner.activeTab === activeTab && layout.focusedGroupId === owner.id && layout.focusHistory.at(-1) === touched) {
    return layout
  }
  const root = owner.activeTab === activeTab
    ? layout.root
    : mapNodes(layout.root, (node) => (node === owner ? { ...owner, activeTab } : node))
  return { ...layout, root, focusedGroupId: owner.id, focusHistory: touch(layout.focusHistory, touched) }
}

/**
 * Opens a document (a file preview, a Todo) as a tab beside a chat: in the group holding
 * `ownerSessionId`, else the focused group, just after its shown tab, and shows it. A document
 * already open anywhere is shown where it is. With no group to hold it the layout is returned
 * unchanged, except for the Todos board, the calendar, a Todo's sub-board, a board of its own and an app page, which make a group of their own.
 */
export function openDocTab(layout: SplitLayout, ownerSessionId: string | null, docTabId: string): SplitLayout {
  if (!isDocTabId(docTabId)) return layout
  if (groupOfSession(layout, docTabId)) return showTab(layout, docTabId)
  // The linking chat is shown first, so the document lands beside it and it is the chat it covers.
  const base = ownerSessionId && groupOfSession(layout, ownerSessionId) ? showTab(layout, ownerSessionId) : layout
  const owner = focusedGroup(base) ?? groupsOf(base).at(-1)
  if (owner) return placeTab(base, owner.id, docTabId)
  return opensAlone(docTabId) ? appendGroup(layout, docTabId) : layout
}

/** The tabs that need no chat to sit beside, and open a pane of their own with none on screen: the Todos board, the
 *  calendar, a Todo's sub-board, a board of its own, an app page, and a sub-agent's conversation, which has nowhere else to open (use-subagent-tab-opener.ts). */
function opensAlone(docTabId: string): boolean {
  return isTodosTabId(docTabId) || isCalendarTabId(docTabId) || isTodoBoardTabId(docTabId) || isBoardTabId(docTabId) || isAppTabId(docTabId) || isSubagentTabId(docTabId)
}

/**
 * Opens a new chat as a tab where ordinary navigation opens a chat (the focused group, just after its
 * shown tab) and shows it, as a browser opens a new tab: it covers the chat it opened over rather than
 * splitting the grid, and is dragged out to a pane of its own like any tab. A new chat for the same
 * employee already open is shown instead, so pressing New chat twice does not stack blank composers.
 * With no pane in the layout nothing changes: the route's own composer is the new chat then, unless the
 * workspace was emptied on purpose (`fromEmpty`), which opens it as the layout's first tab.
 */
export function openNewChatTab(layout: SplitLayout, employee: string | null = null, { fromEmpty = false }: { fromEmpty?: boolean } = {}): SplitLayout {
  // On the empty workspace (empty-workspace.ts) there is no pane because the operator closed the last one, and
  // the new chat is the first tab of the layout rather than the route's own composer.
  if (!canOpenNewChatTab(layout) && !fromEmpty) return layout
  const existing = newChatTabFor(layout, employee)
  if (existing) return showTab(layout, existing)
  const target = openTargetGroup(layout)
  const tabId = newChatTabId({ serial: layout.nextId, employee })
  const numbered = { ...layout, nextId: layout.nextId + 1 }
  // Beside standalone tabs only, with no chat to cover, the composer is a pane of its own.
  if (!target) return appendGroup(numbered, tabId)
  return placeTab(numbered, target.id, tabId)
}

/**
 * The tab a drag stands for, with the layout it is to be dropped into: a drag of a new chat (NEW_CHAT_DRAG_TAB_ID) is
 * the blank chat the layout already holds, which moves, else a tab minted here, which is where the layout hands out
 * its serials; a drag of an app's rail item is a new tab of the app. Any other id is itself. Pure: the same layout resolves the same way for the preview and the drop.
 */
export function resolveDragTab(layout: SplitLayout, tabId: string): { layout: SplitLayout; tabId: string } {
  const appId = parseCustomAppDragId(tabId)
  if (appId) return newAppTab(layout, appId)
  if (tabId !== NEW_CHAT_DRAG_TAB_ID) return { layout, tabId }
  const existing = newChatTabFor(layout, null)
  if (existing) return { layout, tabId: existing }
  return { layout: { ...layout, nextId: layout.nextId + 1 }, tabId: newChatTabId({ serial: layout.nextId, employee: null }) }
}

/** The id a new tab of `appId` takes: the app's own while no tab has it, else a further one, with the layout that
 *  has handed its serial out. */
export function newAppTab(layout: SplitLayout, appId: string): { layout: SplitLayout; tabId: string } {
  const first = customAppTabId(appId)
  if (!groupOfSession(layout, first)) return { layout, tabId: first }
  return { layout: { ...layout, nextId: layout.nextId + 1 }, tabId: customAppTabId(appId, layout.nextId) }
}

/** Another tab of the app a tab shows, just after it in its group, at the same path, and shown. Any other tab
 *  leaves the layout as it was. */
export function duplicateAppTab(layout: SplitLayout, tabId: string): SplitLayout {
  const app = parseCustomAppTabId(tabId)
  const owner = groupOfSession(layout, tabId)
  if (!app || !owner) return layout
  const added = newAppTab(layout, app.appId)
  const placed = placeTab(added.layout, owner.id, added.tabId, owner.tabs.indexOf(tabId) + 1)
  const state = layout.tabState[tabId]
  return state === undefined ? placed : { ...placed, tabState: { ...placed.tabState, [added.tabId]: state } }
}

/** Whether the layout has a pane to open a new chat's tab in (else the shell's own composer is the new chat). */
export function canOpenNewChatTab(layout: SplitLayout): boolean {
  return layout.root !== null
}

/** The new chat tab addressed to `employee` (or to no one) the layout holds, if any. */
function newChatTabFor(layout: SplitLayout, employee: string | null): string | null {
  return groupsOf(layout).flatMap((g) => g.tabs).find((id) => parseNewChatTabId(id)?.employee === (employee || null)) ?? null
}

/**
 * Puts a session into a group as a tab at `index` (default: after the shown tab), shows it and
 * focuses the group. A session already in the layout moves: out of its old group (which closes
 * if that empties it), or to the new index within the same group. A group's only chat takes its
 * file tabs with it rather than strand them.
 */
export function placeTab(layout: SplitLayout, groupId: string, rawSessionId: string, index?: number): SplitLayout {
  const dragged = resolveDragTab(layout, rawSessionId.trim())
  return placeResolvedTab(dragged.layout, groupId, dragged.tabId, index)
}

function placeResolvedTab(layout: SplitLayout, groupId: string, sessionId: string, index?: number): SplitLayout {
  const source = groupOfSession(layout, sessionId)
  if (source?.id === groupId && strandedFiles(layout, sessionId).length > 0) return reorderLoneChat(layout, source, sessionId, index)
  return keepingFiles(layout, sessionId, (current) => placeOnly(current, groupId, sessionId, index))
}

function placeOnly(layout: SplitLayout, groupId: string, sessionId: string, index?: number): SplitLayout {
  if (!sessionId || !findGroup(layout, groupId)) return layout
  const detached = detachForMove(layout, sessionId, groupId)
  const current = findGroup(detached, groupId)
  if (!current || !detached.root) return layout
  const tabs = [...current.tabs]
  tabs.splice(tabSlot(tabs, current.activeTab, index), 0, sessionId)
  const root = mapNodes(detached.root, (node) => (node === current ? withoutPreview({ ...current, tabs, activeTab: sessionId }, sessionId) : node))
  return showTab(withRoot(detached, root), sessionId)
}

/**
 * The file tabs a chat would strand by leaving its group: all of the group's when it is the group's
 * only chat. A move carries them along. A standalone tab (the Todos board, a pinned tab) belongs to
 * no chat and is never among them.
 */
function strandedFiles(layout: SplitLayout, sessionId: string): string[] {
  const owner = isDocTabId(sessionId) ? null : groupOfSession(layout, sessionId)
  if (!owner || owner.tabs.some((id) => id !== sessionId && !isDocTabId(id))) return []
  return owner.tabs.filter((id) => isDocTabId(id) && !isStandaloneTab(layout.pinned, id))
}

/** `move` applied to the layout, with any files the moving chat would strand put back beside it
 * where it lands, the chat shown. A move that does not happen changes nothing. */
export function keepingFiles(layout: SplitLayout, sessionId: string, move: (layout: SplitLayout) => SplitLayout): SplitLayout {
  const files = strandedFiles(layout, sessionId)
  const afterMove = move(layout)
  if (afterMove === layout || files.length === 0) return afterMove
  // Wherever the move left the files (their old group outlives the chat now), they leave it.
  const moved = files.reduce((current, id) => detach(current, id, false), afterMove)
  const owner = groupOfSession(moved, sessionId)
  if (!owner || !moved.root) return afterMove
  const tabs = owner.tabs.filter((id) => !files.includes(id))
  tabs.splice(tabs.indexOf(sessionId) + 1, 0, ...files)
  return showTab({ ...moved, root: mapNodes(moved.root, (node) => (node === owner ? { ...owner, tabs: pinnedFirst(tabs, moved.pinned) } : node)) }, sessionId)
}

/** A group's only chat re-ordered among its file tabs: in place, since detaching it would close the group. */
function reorderLoneChat(layout: SplitLayout, owner: LayoutGroup, sessionId: string, index?: number): SplitLayout {
  if (!layout.root) return layout
  const tabs = owner.tabs.filter((id) => id !== sessionId)
  const anchor = owner.activeTab === sessionId ? tabs[owner.tabs.indexOf(sessionId) - 1] : owner.activeTab
  tabs.splice(index === undefined && anchor === undefined ? 0 : tabSlot(tabs, anchor ?? '', index), 0, sessionId)
  return showTab({ ...layout, root: mapNodes(layout.root, (node) => (node === owner ? withoutPreview({ ...owner, tabs: pinnedFirst(tabs, layout.pinned) }, sessionId) : node)) }, sessionId)
}

function tabSlot(tabs: readonly string[], activeTab: string, index: number | undefined): number {
  if (index === undefined || !Number.isInteger(index)) return tabs.indexOf(activeTab) + 1
  return Math.max(0, Math.min(index, tabs.length))
}

/** Takes a moving tab out of its current group. If that closes the focused group, focus
 * follows the tab to its destination instead of falling back by recency. */
function detachForMove(layout: SplitLayout, sessionId: string, destinationGroupId: string): SplitLayout {
  const source = groupOfSession(layout, sessionId)
  if (!source) return layout
  const closesFocused = source.id !== destinationGroupId && source.tabs.length === 1 && source.id === layout.focusedGroupId
  return detach(closesFocused ? { ...layout, focusedGroupId: destinationGroupId } : layout, sessionId, false)
}

/** Closes one tab, and only that one. Its group closes with its last tab, and focus falls back by
 * recency. The file, Todo and other document tabs beside a group's only chat stay open: the group
 * is then a document pane, as one a document was dragged out into is. */
export function closeSession(layout: SplitLayout, sessionId: string): SplitLayout {
  if (!groupOfSession(layout, sessionId)) return layout
  const detached = detach(layout, sessionId)
  return refocus({ ...detached, focusHistory: detached.focusHistory.filter((id) => id !== sessionId) })
}

/** A chat that no longer exists (deleted, archived, or missing from the live session list at hydration) goes with
 * the documents beside it when it is its group's only chat: they were opened from it and have nothing left to sit
 * beside. Only a close the user asks for (closeSession) leaves them open. */
export function closeVanishedChat(layout: SplitLayout, sessionId: string): SplitLayout {
  const files = strandedFiles(layout, sessionId)
  return files.reduce((current, id) => closeSession(current, id), closeSession(layout, sessionId))
}

/** Closes a whole group, every tab in it. */
export function closeGroup(layout: SplitLayout, groupId: string): SplitLayout {
  const target = findGroup(layout, groupId)
  if (!target) return layout
  return target.tabs.reduce(closeSession, layout)
}

/**
 * Swaps a session for another in the same tab slot, and focuses it. The departing session is gone (deleted or
 * archived, with a fallback to show), or is a preview tab giving way. A replacement already in the layout keeps
 * its own slot and the departing chat closes as a vanished one, its group's documents with it (closeVanishedChat);
 * a replacement that takes the slot keeps them, since the group still has a chat.
 */
export function replaceSession(layout: SplitLayout, removedId: string, rawReplacementId: string): SplitLayout {
  const replacementId = rawReplacementId.trim()
  const owner = groupOfSession(layout, removedId)
  if (!owner || !layout.root) return layout
  if (!replacementId) return closeVanishedChat(layout, removedId)
  if (replacementId === removedId) return focusSession(layout, removedId)
  if (groupOfSession(layout, replacementId)) return focusSession(closeVanishedChat(layout, removedId), replacementId)
  const tabs = owner.tabs.map((id) => (id === removedId ? replacementId : id))
  const activeTab = owner.activeTab === removedId ? replacementId : owner.activeTab
  const previewTab = owner.previewTab === removedId ? replacementId : owner.previewTab
  const root = mapNodes(layout.root, (node) => (node === owner ? withPreview({ ...owner, tabs, activeTab }, previewTab) : node))
  const focusHistory = layout.focusHistory.filter((id) => id !== removedId)
  const pinned = pinnedAfterReplace(layout.pinned, removedId, replacementId)
  const replaced = { ...layout, root, focusHistory, pinned }
  return showTab(pinned === layout.pinned ? replaced : normalizeLayout(replaced), replacementId)
}

/**
 * Swaps a document tab for another in the same slot, with its pin and its inner state, and shows it: a board of its own
 * that changed board. A replacement already open is brought forward instead, and `removedId` stays as it was.
 */
export function replaceDocTab(layout: SplitLayout, removedId: string, replacementId: string): SplitLayout {
  if (groupOfSession(layout, replacementId)) return showTab(layout, replacementId)
  const owner = groupOfSession(layout, removedId)
  if (!owner || !layout.root) return openDocTab(layout, null, replacementId)
  const swap = (id: string) => (id === removedId ? replacementId : id)
  const replaced = withPreview({ ...owner, tabs: owner.tabs.map(swap), activeTab: swap(owner.activeTab) }, owner.previewTab && swap(owner.previewTab))
  const tabState = { ...layout.tabState }
  if (removedId in tabState) tabState[replacementId] = tabState[removedId]
  delete tabState[removedId]
  const root = mapNodes(layout.root, (node) => (node === owner ? replaced : node))
  return showTab({ ...layout, root, tabState, pinned: layout.pinned.map(swap), focusHistory: layout.focusHistory.map(swap) }, replacementId)
}

/** The group with `previewTab` set (or cleared when undefined). */
function withPreview(target: LayoutGroup, previewTab: string | undefined): LayoutGroup {
  const { previewTab: _dropped, ...rest } = target
  return previewTab === undefined ? rest : { ...rest, previewTab }
}

/** Keeps a preview tab: it becomes an ordinary one, no longer replaced by the next ordinary open. */
export function keepTab(layout: SplitLayout, sessionId: string): SplitLayout {
  const owner = groupOfSession(layout, sessionId)
  if (!owner || !isPreviewIn(owner, sessionId) || !layout.root) return layout
  return { ...layout, root: mapNodes(layout.root, (node) => (node === owner ? withoutPreview(owner, sessionId) : node)) }
}

/**
 * Ordinary navigation to a note, by the rule chats have (openInFocusedGroup): a note already open is shown where it is.
 * A newcomer becomes the focused group's note preview, taking the place of the note previewed there, or added after
 * the shown tab. It never takes a chat's place: the chats' preview is marked apart. With no group at all it gets one.
 */
export function openNoteTab(layout: SplitLayout, tabId: string): SplitLayout {
  if (groupOfSession(layout, tabId)) return showTab(layout, tabId)
  const target = focusedGroup(layout) ?? groupsOf(layout).at(-1)
  let opened: SplitLayout
  if (!target) opened = appendGroup(layout, tabId)
  else if (target.previewNote !== undefined) opened = replaceDocTab(layout, target.previewNote, tabId)
  else opened = placeTab(layout, target.id, tabId)
  const owner = groupOfSession(opened, tabId)
  if (!owner || !opened.root) return opened
  return { ...opened, root: mapNodes(opened.root, (node) => (node === owner ? { ...owner, previewNote: tabId } : node)) }
}

/**
 * Ordinary navigation: show the session where the operator is looking. A member is focused. A
 * newcomer becomes the focused group's preview tab: it replaces that group's existing preview tab
 * in its slot, or is added after the shown tab when there is none, so browsing the sidebar never
 * grows the layout by more than one tab per group.
 */
export function openInFocusedGroup(layout: SplitLayout, rawSessionId: string): SplitLayout {
  const sessionId = rawSessionId.trim()
  if (!sessionId || !isChatTabId(sessionId)) return layout
  if (groupOfSession(layout, sessionId)) return focusSession(layout, sessionId)
  const target = openTargetGroup(layout)
  if (!target) return groupsOf(layout).length === 0 ? createPreviewLayout(sessionId) : appendSession(layout, sessionId)
  if (target.previewTab !== undefined) return replaceSession(layout, target.previewTab, sessionId)
  return markPreview(placeTab(layout, target.id, sessionId), sessionId)
}

/** Where ordinary navigation opens a chat: the focused group, or the route's own when that pane has
 * no chat (a document-only pane, a new chat's): a chat does not belong in one. */
function openTargetGroup(layout: SplitLayout): LayoutGroup | null {
  const focused = focusedGroup(layout)
  if (!focused || focused.tabs.some(isChatTabId)) return focused
  const route = workingSetFromLayout(layout).focusedId
  const routeGroup = route ? groupOfSession(layout, route) : null
  if (routeGroup) return routeGroup
  // A pane of standalone tabs only (the Todos board, pinned documents) is not where a chat opens: it
  // takes a pane of its own beside it.
  return focused.tabs.every((id) => isStandaloneTab(layout.pinned, id)) ? null : focused
}

/**
 * A chat the operator closed, put back: a tab of its own in the focused group, shown, where `openInFocusedGroup`
 * would make it the preview that the next ordinary open replaces (and replace the preview already there).
 * Reopening is a deliberate act, so the tab it brings back is kept.
 */
export function reopenChatTab(layout: SplitLayout, rawSessionId: string): SplitLayout {
  const sessionId = rawSessionId.trim()
  if (!sessionId || !isChatTabId(sessionId)) return layout
  if (groupOfSession(layout, sessionId)) return focusSession(layout, sessionId)
  const target = openTargetGroup(layout)
  if (!target) return groupsOf(layout).length === 0 ? createSplitLayout([sessionId], sessionId) : appendSession(layout, sessionId)
  return placeTab(layout, target.id, sessionId)
}

/**
 * The layout for a chat the route opened by itself (a deep link, the newest chat on a bare visit):
 * a lone preview tab, so the next ordinary open replaces it rather than growing a strip.
 */
export function createPreviewLayout(sessionId: string): SplitLayout {
  return markPreview(createSplitLayout([sessionId], sessionId), sessionId.trim())
}

function markPreview(layout: SplitLayout, sessionId: string): SplitLayout {
  const owner = groupOfSession(layout, sessionId)
  if (!owner || !layout.root) return layout
  return { ...layout, root: mapNodes(layout.root, (node) => (node === owner ? withPreview(owner, sessionId) : node)) }
}

/**
 * Adds a session as a new group without a drop position ("Open beside"). An unarranged layout
 * grows its flat row, which the auto grid reflows; an arranged one splits the focused group to
 * the right. A member is only focused.
 */
export function appendSession(layout: SplitLayout, rawSessionId: string): SplitLayout {
  const sessionId = rawSessionId.trim()
  if (!sessionId || !isChatTabId(sessionId)) return layout
  if (groupOfSession(layout, sessionId)) return focusSession(layout, sessionId)
  return appendGroup(layout, sessionId)
}

/** A tab of any kind in a pane of its own at the end of the layout, focused: a page a link opens with no
 * pane to open it in. A tab already in the layout is only shown. */
export function openStandaloneTab(layout: SplitLayout, tabId: string): SplitLayout {
  return groupOfSession(layout, tabId) ? showTab(layout, tabId) : appendGroup(layout, tabId)
}

/**
 * A tab beside the pane in front: one that is not open gets a pane of its own, one among that pane's tabs is moved
 * out to one, and one already in another pane is shown there.
 */
export function showBeside(layout: SplitLayout, tabId: string): SplitLayout {
  const owner = groupOfSession(layout, tabId)
  if (!owner) return openStandaloneTab(layout, tabId)
  return owner.id === layout.focusedGroupId ? appendTabPane(layout, tabId) : showTab(layout, tabId)
}

/** `sessionId` (a tab of any kind) as a new group at the end of the layout, focused. */
function appendGroup(layout: SplitLayout, sessionId: string): SplitLayout {
  const [groupId, allocated] = allocate(layout, 'g')
  const added = group(groupId, [sessionId])
  if (!allocated.root) return focusSession(withRoot(allocated, added), sessionId)
  if (!layout.auto) {
    const target = focusedGroup(layout) ?? groupsOf(layout).at(-1)!
    return splitGroup(layout, target.id, 'right', sessionId)
  }
  const root = allocated.root
  if (root.type === 'split') {
    return focusSession(withRoot(allocated, { ...root, children: [...root.children, added], sizes: [...root.sizes, root.sizes.at(-1)!] }), sessionId)
  }
  const [splitId, withSplit] = allocate(allocated, 's')
  return focusSession(withRoot(withSplit, { type: 'split', id: splitId, direction: 'row', children: [root, added], sizes: [0.5, 0.5] }), sessionId)
}

/**
 * Moves a tab of the layout, of any kind, out to a group of its own at the end of the layout, focused:
 * the auto grid's trailing cell ("last"). It is moved, never closed and re-added, so moving the
 * layout's only chat does not empty the layout of the panes beside it (withRoot). A group's only chat
 * takes its documents along.
 */
export function moveToEnd(layout: SplitLayout, tabId: string): SplitLayout {
  if (!groupOfSession(layout, tabId)) return layout
  return keepingFiles(layout, tabId, (current) => appendGroup(detach(current, tabId, false), tabId))
}

/**
 * Moves a tab of the layout that is no chat (a document, a new chat) out to a group of its own at the
 * end ("the empty end of the grid"), as appendSession does for a chat. A tab already alone in its
 * group is only shown. A new chat takes along the documents it would strand, as a chat does.
 */
export function appendTabPane(layout: SplitLayout, tabId: string): SplitLayout {
  const owner = isChatTabId(tabId) ? null : groupOfSession(layout, tabId)
  if (!owner) return layout
  if (owner.tabs.length === 1) return showTab(layout, tabId)
  return keepingFiles(layout, tabId, (current) => appendGroup(detach(current, tabId, false), tabId))
}

function parentOf(node: LayoutNode, childId: string): { parent: LayoutSplit; index: number } | null {
  if (node.type === 'group') return null
  const index = node.children.findIndex((child) => child.id === childId)
  if (index >= 0) return { parent: node, index }
  for (const child of node.children) {
    const found = parentOf(child, childId)
    if (found) return found
  }
  return null
}

/**
 * Splits a group on one side and puts the session in the new half, as a single-tab group that
 * takes focus. The target's share is halved, so the rest of the split keeps its proportions (it
 * gives up only its part of the new gutter). Along the parent's
 * own axis the new group becomes a sibling; across it, the target becomes a two-way split.
 * A session already in the layout moves here, taking along any file tabs it would strand (a group's
 * only chat); splitting a group with its own only tab is a no-op. A file tab in the layout splits
 * out as a file-only group. Materialize an auto layout first, or its flat row is split as a row.
 */
export function splitGroup(layout: SplitLayout, targetGroupId: string, side: SplitSide, rawSessionId: string): SplitLayout {
  const sessionId = rawSessionId.trim()
  return keepingFiles(layout, sessionId, (current) => splitOnly(current, targetGroupId, side, sessionId))
}

/**
 * Splits `targetGroupId` with a new chat's composer in the new pane, the focused one. A pane holding one tab
 * has none to give the new pane, so this is how it splits: the layout itself when there is no such pane.
 */
export function splitWithNewChat(layout: SplitLayout, targetGroupId: string, side: SplitSide): SplitLayout {
  if (!findGroup(layout, targetGroupId)) return layout
  const tabId = newChatTabId({ serial: layout.nextId, employee: null })
  return splitGroup({ ...layout, nextId: layout.nextId + 1 }, targetGroupId, side, tabId)
}

function splitOnly(layout: SplitLayout, targetGroupId: string, side: SplitSide, sessionId: string): SplitLayout {
  const detached = detachForSplit(layout, targetGroupId, sessionId)
  if (!detached?.root) return layout

  const direction: SplitDirection = side === 'left' || side === 'right' ? 'row' : 'column'
  const before = side === 'left' || side === 'top'
  const [groupId, allocated] = allocate(detached, 'g')
  const added = group(groupId, [sessionId])
  const found = parentOf(detached.root, targetGroupId)
  const [next, root] = found && found.parent.direction === direction
    ? [allocated, insertSibling(detached.root, found, added, before)]
    : wrapTarget(allocated, targetGroupId, added, direction, before)
  const arranged = { ...withRoot(next, root), auto: false }
  return isDocTabId(sessionId) ? showTab(arranged, sessionId) : focusSession(arranged, sessionId)
}

/** The layout with the session taken out of wherever it was, or null when the split cannot
 * happen: no such group, or a group split with its own only chat (and its files, if it has any). */
function detachForSplit(layout: SplitLayout, targetGroupId: string, sessionId: string): SplitLayout | null {
  const target = findGroup(layout, targetGroupId)
  if (!sessionId || !target || (target.tabs.length === 1 && target.activeTab === sessionId)) return null
  // A group's only chat split onto its own edge would leave its files nowhere to go but beside it.
  if (strandedFiles(layout, sessionId).length > 0 && groupOfSession(layout, sessionId)?.id === targetGroupId) return null
  const detached = detach(layout, sessionId, false)
  return findGroup(detached, targetGroupId) ? detached : null
}

/** Along the parent's axis: the new group becomes the target's sibling and takes half its share. */
function insertSibling(root: LayoutNode, { parent, index }: { parent: LayoutSplit; index: number }, added: LayoutGroup, before: boolean): LayoutNode {
  const half = parent.sizes[index] / 2
  const children = [...parent.children]
  const sizes = [...parent.sizes]
  const slot = before ? index : index + 1
  sizes[index] = half
  children.splice(slot, 0, added)
  sizes.splice(slot, 0, half)
  return mapNodes(root, (node) => (node === parent ? { ...parent, children, sizes } : node))
}

/** Across the parent's axis: the target becomes a two-way split of itself and the new group. */
function wrapTarget(layout: SplitLayout, targetGroupId: string, added: LayoutGroup, direction: SplitDirection, before: boolean): [SplitLayout, LayoutNode] {
  const [splitId, next] = allocate(layout, 's')
  const current = findGroup(layout, targetGroupId)!
  const split: LayoutSplit = {
    type: 'split',
    id: splitId,
    direction,
    children: before ? [added, current] : [current, added],
    sizes: [0.5, 0.5],
  }
  return [next, mapNodes(layout.root!, (node) => (node === current ? split : node))]
}

/** Sets a split's child sizes (normalized). Arranges the layout. */
export function setSplitSizes(layout: SplitLayout, splitId: string, sizes: readonly number[]): SplitLayout {
  const split = findSplit(layout, splitId)
  if (!split || !layout.root || sizes.length !== split.children.length) return layout
  const normalized = normalizeSizes(sizes, split.children.length)
  if (!layout.auto && normalized.every((size, index) => Math.abs(size - split.sizes[index]) < 1e-9)) return layout
  const root = mapNodes(layout.root, (node) => (node === split ? { ...split, sizes: normalized } : node))
  return { ...layout, root, auto: false }
}

/**
 * setSplitSizes for a split some of whose children are folded off screen: `childIds` are the
 * ones shown, `sizes` their new shares of the space they hold between them. Folded children
 * keep their stored share, so they come back where they were.
 */
export function setVisibleSplitSizes(layout: SplitLayout, splitId: string, childIds: readonly string[], sizes: readonly number[]): SplitLayout {
  const split = findSplit(layout, splitId)
  if (!split || childIds.length !== sizes.length) return layout
  const indices = childIds.map((id) => split.children.findIndex((child) => child.id === id))
  if (indices.some((index) => index < 0)) return layout
  const held = indices.reduce((sum, index) => sum + split.sizes[index], 0)
  const shown = normalizeSizes(sizes, sizes.length)
  const next = [...split.sizes]
  indices.forEach((index, position) => { next[index] = shown[position] * held })
  return setSplitSizes(layout, splitId, next)
}

export function equalizeSplit(layout: SplitLayout, splitId: string): SplitLayout {
  const split = findSplit(layout, splitId)
  return split ? setSplitSizes(layout, splitId, normalizeSizes([], split.children.length)) : layout
}

/**
 * Moves the handle between children `index` and `index + 1` by `delta` (a fraction of the
 * split), clamped so neither falls below its minimum fraction. Pure size arithmetic for
 * setSplitSizes; the other children never move.
 */
export function moveHandle(sizes: readonly number[], index: number, delta: number, minimums: readonly number[] = []): number[] {
  if (index < 0 || index >= sizes.length - 1 || !Number.isFinite(delta)) return [...sizes]
  const pair = sizes[index] + sizes[index + 1]
  const minBefore = Math.min(minimums[index] ?? 0, pair / 2)
  const minAfter = Math.min(minimums[index + 1] ?? 0, pair / 2)
  const before = Math.max(minBefore, Math.min(pair - minAfter, sizes[index] + delta))
  const next = [...sizes]
  next[index] = before
  next[index + 1] = pair - before
  return next
}

/** Keeps only the sessions `keep` accepts (hydration against the live session list). Tabs of other
 * kinds are not sessions and always stay, unless the chat a document sat beside is pruned. */
export function pruneSessions(layout: SplitLayout, keep: (sessionId: string) => boolean): SplitLayout {
  const doomed = groupsOf(layout).flatMap((g) => g.tabs).filter((id) => isChatTabId(id) && !keep(id))
  const pruned = doomed.reduce(closeVanishedChat, layout)
  return { ...pruned, focusHistory: pruned.focusHistory.filter((id) => !isChatTabId(id) || keep(id)) }
}

/**
 * Closes least-recently-focused groups until at most `cap` remain, never the focused group or
 * one holding a protected session (the drop target, so a drop cannot evict the pane it split).
 * A group's recency is that of its most recently focused tab. Mirrors applyWorkingSetCap, per
 * group: tabs share their group's pane, so only groups spend viewport capacity.
 */
export function evictToCap(layout: SplitLayout, cap: number, protectedIds: readonly string[] = []): SplitLayout {
  const limit = Math.max(0, Math.floor(cap))
  let next = layout
  const recency = (g: LayoutGroup) => Math.max(...g.tabs.map((id) => next.focusHistory.indexOf(id)))
  while (groupsOf(next).length > limit) {
    const open = groupsOf(next).filter((g) => g.id !== next.focusedGroupId).sort((a, b) => recency(a) - recency(b))
    const victim = evictionVictim(open, protectedIds, next.pinned) ?? (limit === 0 ? groupsOf(next)[0] : undefined)
    if (!victim) break
    next = closeGroup(next, victim.id)
  }
  return next
}
