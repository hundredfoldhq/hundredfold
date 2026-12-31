import type { LayoutGroup } from './split-layout'
import { isBoardTabId, isCalendarTabId, isNewChatTabId, isTodoBoardTabId, isTodosTabId } from './core-tab-ids'
import { parseNoteTabId } from '@/routes/notes/note-address'
import { isAppTabId } from '@/components/shell/tabs/registry'

/**
 * The parts of the pinned-tab model the layout's own normalisation needs, kept apart from the ops
 * (pinned-tabs.ts) so split-layout.ts can use them without importing what imports it.
 */

/** A tab that belongs to no chat: the Todos board, the calendar, a Todo's sub-board, a board of its own, an app page, a note, or any pinned tab. None is a
 * chat's to take along when the chat closes. */
export function isStandaloneTab(pinned: readonly string[], tabId: string): boolean {
  return isTodosTabId(tabId) || isCalendarTabId(tabId) || isTodoBoardTabId(tabId) || isBoardTabId(tabId) || isAppTabId(tabId) || parseNoteTabId(tabId) !== null || pinned.includes(tabId)
}

/** `tabs` with the app pages first (plan D9), then the pinned ones, each run in its existing order.
 * Returns `tabs` itself when it already reads that way, so an untouched group stays the same object. */
export function pinnedFirst(tabs: string[], pinned: readonly string[]): string[] {
  const apps = tabs.filter(isAppTabId)
  if (pinned.length === 0 && apps.length === 0) return tabs
  const first = tabs.filter((id) => !isAppTabId(id) && pinned.includes(id))
  const ordered = [...apps, ...first, ...tabs.filter((id) => !isAppTabId(id) && !pinned.includes(id))]
  return ordered.every((id, index) => id === tabs[index]) ? tabs : ordered
}

/** Whether `tabId` is a preview in its group: the chats' preview, or the notes'. */
export function isPreviewIn(group: LayoutGroup, tabId: string): boolean {
  return group.previewTab === tabId || group.previewNote === tabId
}

/** `group` with no preview mark on `tabId`, of either kind; `group` itself when it carries none. */
export function withoutPreview(group: LayoutGroup, tabId: string): LayoutGroup {
  if (!isPreviewIn(group, tabId)) return group
  const next = { ...group }
  if (next.previewTab === tabId) delete next.previewTab
  if (next.previewNote === tabId) delete next.previewNote
  return next
}

/** A group after an edit: its pinned tabs first, its shown tab and preview marks still among its tabs.
 * Null when it holds none. Returns `node` itself when nothing needed fixing. */
export function normalizeGroup(node: LayoutGroup, pinned: readonly string[]): LayoutGroup | null {
  if (node.tabs.length === 0) return null
  const tabs = pinnedFirst(node.tabs, pinned)
  const activeTab = tabs.includes(node.activeTab) ? node.activeTab : tabs[0]
  let next: LayoutGroup = tabs === node.tabs && activeTab === node.activeTab ? node : { ...node, tabs, activeTab }
  for (const marked of [node.previewTab, node.previewNote]) {
    if (marked !== undefined && !tabs.includes(marked)) next = withoutPreview(next, marked)
  }
  return next
}

/**
 * The group eviction closes next, from `open` (least recently focused first): one that is neither the
 * drop target (protected) nor holding a pinned tab, else one that merely holds none, else, with nothing
 * else left to close, a pane with a pinned tab.
 */
export function evictionVictim(open: readonly LayoutGroup[], protectedIds: readonly string[], pinned: readonly string[]): LayoutGroup | undefined {
  const holds = (g: LayoutGroup, ids: readonly string[]) => g.tabs.some((id) => ids.includes(id))
  return open.find((g) => !holds(g, protectedIds) && !holds(g, pinned)) ?? open.find((g) => !holds(g, pinned)) ?? open[0]
}

/** `pinned` once `removedId` is swapped for `replacementId`: the pin goes with the tab that left, except
 * a new chat that became that chat on its first send, which is the one tab and keeps it. */
export function pinnedAfterReplace(pinned: string[], removedId: string, replacementId: string): string[] {
  if (!pinned.includes(removedId)) return pinned
  const rest = pinned.filter((id) => id !== removedId)
  return isNewChatTabId(removedId) ? [...rest, replacementId] : rest
}
