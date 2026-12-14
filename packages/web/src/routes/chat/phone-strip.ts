import { groupOfSession, groupsOf, mapNodes, openStandaloneTab, type SplitLayout } from './layout/split-layout'
import { isChatTabId } from './layout/tab-kind'

/**
 * The phone's tab strip, read from the one layout every width shares (plan D12): every tab the layout holds, of
 * every kind, in reading order (the groups in tree order, each group's tabs as its strip shows them), with the
 * pinned tabs first, in the order they were pinned. The phone draws one pane, the focused tab's, and never
 * re-shapes the layout to fit it, so a desktop arrangement survives a visit at phone width.
 */
export function phoneStripIds(layout: SplitLayout): string[] {
  const all = groupsOf(layout).flatMap((group) => group.tabs)
  const pinned = layout.pinned.filter((id) => all.includes(id))
  return [...pinned, ...all.filter((id) => !layout.pinned.includes(id))]
}

/** The tab to show once `tabId` closes: the one before it in the strip, else the one after, else none. */
export function stripNeighbour(ids: readonly string[], tabId: string): string | null {
  const index = ids.indexOf(tabId)
  if (index < 0) return null
  return ids[index - 1] ?? ids[index + 1] ?? null
}

/**
 * The phone's own list of open chats, from before the phone read the layout. It is read once, its chats moved into
 * the layout (adoptLegacyPhoneTabs), and then removed.
 */
export const LEGACY_MOBILE_TABS_STORAGE_KEY = 'hundredfold-mobile-session-tabs'

/** The chats the old phone list held, and the key removed; empty when there was none or it was unreadable. */
export function takeLegacyPhoneTabs(storage: Pick<Storage, 'getItem' | 'removeItem'>): string[] {
  let raw: string | null = null
  try {
    raw = storage.getItem(LEGACY_MOBILE_TABS_STORAGE_KEY)
    if (raw !== null) storage.removeItem(LEGACY_MOBILE_TABS_STORAGE_KEY)
  } catch {
    return []
  }
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; sessionIds?: unknown }
    if (parsed.version !== 1 || !Array.isArray(parsed.sessionIds)) return []
    const ids = parsed.sessionIds.filter((id): id is string => typeof id === 'string').map((id) => id.trim()).filter(Boolean)
    return [...new Set(ids)].filter(isChatTabId)
  } catch {
    return []
  }
}

/**
 * The layout with the chats the old phone list held and the layout lacks: into the focused group, behind the tabs it
 * already holds, shown by nothing (the tab in front stays in front). With no group at all they make one, its first
 * chat in front. A chat already in the layout keeps its place.
 */
export function adoptLegacyPhoneTabs(layout: SplitLayout, sessionIds: readonly string[]): SplitLayout {
  const missing = sessionIds.filter((id) => isChatTabId(id) && !groupOfSession(layout, id))
  if (missing.length === 0) return layout
  const base = layout.root ? layout : openStandaloneTab(layout, missing[0]!)
  const rest = layout.root ? missing : missing.slice(1)
  const target = base.focusedGroupId ?? groupsOf(base).at(-1)?.id
  if (!base.root || !target || rest.length === 0) return base
  const root = mapNodes(base.root, (node) => (node.type === 'group' && node.id === target ? { ...node, tabs: [...node.tabs, ...rest] } : node))
  // Least recently focused: they were not in front, and eviction should take them before what the operator is using.
  return { ...base, root, focusHistory: [...rest, ...base.focusHistory.filter((id) => !rest.includes(id))] }
}
