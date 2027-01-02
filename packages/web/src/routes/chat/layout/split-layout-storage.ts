import {
  emptySplitLayout,
  normalizeLayout,
  normalizeSizes,
  type LayoutGroup,
  type LayoutNode,
  type SplitLayout,
} from './split-layout'
import { isUnknownTabId } from '@/components/shell/tabs/registry'
import { parseNoteTabId } from '@/routes/notes/note-address'

/** Its own key: the upstream working set keeps `hundredfold-chat-working-set`, which this layout also
 * writes (as its projection) so the two never disagree about membership.
 *
 * Format v2 is v1 plus `tabState` (each tab's inner state, by tab id); every v1 field keeps its meaning,
 * so a v1 payload is read as v2 with no tab state. A build that only knows v1 discards a v2 payload: a
 * downgrade loses the stored layout and nothing else. */
export const SPLIT_LAYOUT_STORAGE_KEY = 'hundredfold-chat-split-layout'

const LAYOUT_VERSION = 2
const READABLE_VERSIONS: readonly unknown[] = [1, LAYOUT_VERSION]

interface PersistedSplitLayout extends SplitLayout {
  version: typeof LAYOUT_VERSION
}

type LayoutStorage = Pick<Storage, 'getItem' | 'setItem'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A preview mark survives only when it names one of the group's tabs, and the notes' only a note's. */
function withRevivedPreview(group: LayoutGroup, previewTab: unknown, previewNote: unknown): LayoutGroup {
  const held = (id: unknown): id is string => typeof id === 'string' && group.tabs.includes(id)
  return {
    ...group,
    ...(held(previewTab) ? { previewTab } : {}),
    ...(held(previewNote) && parseNoteTabId(previewNote) ? { previewNote } : {}),
  }
}

function reviveGroup(value: Record<string, unknown>, id: string, seenSessions: Set<string>): LayoutNode | null {
  const tabs: string[] = []
  for (const tab of Array.isArray(value.tabs) ? value.tabs : []) {
    const sessionId = typeof tab === 'string' ? tab.trim() : ''
    if (!sessionId || seenSessions.has(sessionId) || isUnknownTabId(sessionId)) continue
    seenSessions.add(sessionId)
    tabs.push(sessionId)
  }
  if (tabs.length === 0) return null
  const activeTab = typeof value.activeTab === 'string' && tabs.includes(value.activeTab) ? value.activeTab : tabs[0]
  return withRevivedPreview({ type: 'group', id, tabs, activeTab }, value.previewTab, value.previewNote)
}

function reviveSplit(value: Record<string, unknown>, id: string, seenSessions: Set<string>, seenIds: Set<string>): LayoutNode | null {
  if (value.direction !== 'row' && value.direction !== 'column') return null
  const rawSizes = Array.isArray(value.sizes) ? value.sizes : []
  const children: LayoutNode[] = []
  const sizes: number[] = []
  ;(Array.isArray(value.children) ? value.children : []).forEach((child, index) => {
    const revived = reviveNode(child, seenSessions, seenIds)
    if (!revived) return
    children.push(revived)
    sizes.push(typeof rawSizes[index] === 'number' ? rawSizes[index] : Number.NaN)
  })
  if (children.length <= 1) return children[0] ?? null
  return { type: 'split', id, direction: value.direction, children, sizes: normalizeSizes(sizes, children.length) }
}

/**
 * Rebuilds a node from untrusted JSON. A session may appear in only one tab across the whole
 * tree (it mounts once), so later duplicates are dropped; malformed nodes are dropped with
 * them, and sizes that do not add up are evened out. normalizeLayout then restores the
 * structural invariants the ops rely on.
 */
function reviveNode(value: unknown, seenSessions: Set<string>, seenIds: Set<string>): LayoutNode | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || seenIds.has(value.id)) return null
  seenIds.add(value.id)
  if (value.type === 'group') return reviveGroup(value, value.id, seenSessions)
  return value.type === 'split' ? reviveSplit(value, value.id, seenSessions, seenIds) : null
}

function maxIdSuffix(node: LayoutNode | null): number {
  if (!node) return 0
  const own = Number.parseInt(node.id.slice(1), 10)
  const mine = Number.isFinite(own) ? own : 0
  return node.type === 'group' ? mine : Math.max(mine, ...node.children.map(maxIdSuffix))
}

export function serializeSplitLayout(layout: SplitLayout): string {
  const persisted: PersistedSplitLayout = { version: LAYOUT_VERSION, ...layout }
  return JSON.stringify(persisted)
}

function revivePinned(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id !== ''))] : []
}

function revivePin(value: unknown): Pick<SplitLayout, 'callPin'> {
  if (!isRecord(value) || typeof value.tabId !== 'string' || typeof value.added !== 'boolean') return {}
  return { callPin: { tabId: value.tabId, added: value.added } }
}

export function restoreSplitLayout(raw: string | null): SplitLayout {
  if (!raw) return emptySplitLayout()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !READABLE_VERSIONS.includes(parsed.version)) return emptySplitLayout()
    const root = reviveNode(parsed.root, new Set(), new Set())
    const layout: SplitLayout = {
      root,
      auto: parsed.auto !== false,
      focusedGroupId: typeof parsed.focusedGroupId === 'string' ? parsed.focusedGroupId : null,
      focusHistory: Array.isArray(parsed.focusHistory)
        ? parsed.focusHistory.filter((id): id is string => typeof id === 'string')
        : [],
      // Ids the revived tree does not hold are dropped by normalizeLayout.
      pinned: revivePinned(parsed.pinned),
      ...revivePin(parsed.callPin),
      // Never below what the tree already uses, or a new group could reuse a live id.
      nextId: Math.max(
        typeof parsed.nextId === 'number' && Number.isInteger(parsed.nextId) ? parsed.nextId : 1,
        maxIdSuffix(root) + 1,
      ),
      // Entries of tabs the revived tree does not hold are dropped by normalizeLayout.
      tabState: isRecord(parsed.tabState) ? { ...parsed.tabState } : {},
    }
    return normalizeLayout(layout)
  } catch {
    return emptySplitLayout()
  }
}

export function persistSplitLayout(storage: LayoutStorage, layout: SplitLayout): void {
  try {
    storage.setItem(SPLIT_LAYOUT_STORAGE_KEY, serializeSplitLayout(layout))
  } catch {
    // Private browsing and quota failures must not make chat navigation fail.
  }
}

export function loadSplitLayout(storage: Pick<Storage, 'getItem'>): SplitLayout {
  try {
    return restoreSplitLayout(storage.getItem(SPLIT_LAYOUT_STORAGE_KEY))
  } catch {
    return emptySplitLayout()
  }
}
