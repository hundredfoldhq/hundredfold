import { findGroup, groupOfSession, groupsOf, materializeLayout, showTab, splitGroup, splitWithNewChat, type LayoutGroup, type SplitLayout, type SplitSide } from './split-layout'
import { MIN_PANE_HEIGHT, MIN_PANE_WIDTH, paneMinWidth } from './split-geometry'

/**
 * The layout menu's snaps (FR-034, plan D11): the focused pane split right, split down, or into a 2 × 2,
 * built from the same split op a drag to a pane's edge uses (split-layout.ts splitGroup). A tab can be in
 * one pane only, so splitting moves tabs out of the pane rather than copying them: the shown tab goes to
 * the new pane (top right, for 2 × 2), and a 2 × 2 fills its bottom row with the pane's next most recently
 * used tabs. An option the pane cannot hold at the 360px minimum width (or the minimum height, stacked) is
 * offered disabled, with the reason.
 */

export type SnapId = 'split-right' | 'split-down' | 'grid-2x2'

export interface SnapOption {
  id: SnapId
  label: string
  disabled: boolean
  /** Why a disabled option cannot be used here. */
  reason?: string
}

/** Each snap, the tabs the pane needs for it, and the panes it adds. */
const SNAPS: ReadonlyArray<{ id: SnapId; label: string; tabs: number; adds: number }> = [
  { id: 'split-right', label: 'Split right', tabs: 2, adds: 1 },
  { id: 'split-down', label: 'Split down', tabs: 2, adds: 1 },
  { id: 'grid-2x2', label: '2 × 2', tabs: 4, adds: 3 },
]

/** The pane's tabs in the order a snap takes them out: the shown one, then the most recently used. */
function byRecency(group: LayoutGroup, focusHistory: readonly string[]): string[] {
  const recent = [...focusHistory].reverse().filter((id) => group.tabs.includes(id) && id !== group.activeTab)
  const rest = group.tabs.filter((id) => id !== group.activeTab && !recent.includes(id))
  return [group.activeTab, ...recent, ...rest]
}

/** Moves the first of `candidates` that will go into a new pane on `side` of `targetId`; null when none will. */
function splitOne(layout: SplitLayout, targetId: string, side: SplitSide, candidates: readonly string[]): { layout: SplitLayout; moved: string } | null {
  for (const tabId of candidates) {
    if (!findGroup(layout, targetId)?.tabs.includes(tabId)) continue
    const next = splitGroup(layout, targetId, side, tabId)
    if (next !== layout && findGroup(next, targetId)) return { layout: next, moved: tabId }
  }
  return null
}

/**
 * The layout with the pane `groupId` snapped; `layout` itself when it cannot be (no such pane, too few
 * tabs, or every tab is one the split op will not move). `columns` is the auto grid's, so an unarranged
 * layout is first arranged as it is on screen.
 */
export function snapLayout(layout: SplitLayout, groupId: string, snap: SnapId, columns: number): SplitLayout {
  const group = findGroup(layout, groupId)
  if (!group || group.tabs.length < (SNAPS.find((option) => option.id === snap)?.tabs ?? 2)) return layout
  const arranged = materializeLayout(layout, columns)
  const order = byRecency(group, layout.focusHistory)
  if (snap === 'grid-2x2') return snapGrid(arranged, groupId, order) ?? layout
  return splitOne(arranged, groupId, snap === 'split-right' ? 'right' : 'bottom', order)?.layout ?? layout
}

/** The 2 × 2: the shown tab to a pane on the right, then a tab below each half. Null when any step cannot be made. */
function snapGrid(arranged: SplitLayout, groupId: string, order: readonly string[]): SplitLayout | null {
  const right = splitOne(arranged, groupId, 'right', order)
  if (!right) return null
  const rightId = groupOfSession(right.layout, right.moved)!.id
  const left = splitOne(right.layout, groupId, 'bottom', order.filter((id) => id !== right.moved))
  if (!left) return null
  // The top-right pane holds only the tab just moved, so its bottom half is filled from the left pane's next tab.
  const bottom = moveIntoNewPane(left.layout, groupId, rightId, order.filter((id) => id !== right.moved && id !== left.moved))
  return bottom ? showTab(bottom.layout, right.moved) : null
}

/** Splits `targetId` downward with a tab taken from `fromId` (splitGroup moves a tab from anywhere in the
 *  layout), leaving `fromId` at least one. */
function moveIntoNewPane(layout: SplitLayout, fromId: string, targetId: string, candidates: readonly string[]): { layout: SplitLayout; moved: string } | null {
  for (const tabId of candidates) {
    const from = findGroup(layout, fromId)
    if (!from || !from.tabs.includes(tabId) || from.tabs.length < 2) continue
    const next = splitGroup(layout, targetId, 'bottom', tabId)
    if (next !== layout && findGroup(next, fromId) && findGroup(next, targetId)) return { layout: next, moved: tabId }
  }
  return null
}

/** Whether `width` holds a row of panes holding `parts`, at their minimums, with gaps between. */
function fitsAcross(width: number, parts: readonly string[][], gap: number): boolean {
  return parts.reduce((sum, tabs) => sum + paneMinWidth(tabs), 0) + gap * (parts.length - 1) <= width
}

function fitsDown(height: number, count: number, gap: number): boolean {
  return MIN_PANE_HEIGHT * count + gap * (count - 1) <= height
}

const NARROW = `Too narrow: each pane needs ${MIN_PANE_WIDTH}px`
const SHORT = `Too short: each pane needs ${MIN_PANE_HEIGHT}px`

/** Why a snap does not fit a pane whose tabs, most recent first, are `order`; null when it does. */
function misfit(id: SnapId, order: readonly string[], box: { width: number; height: number }, gap: number): string | null {
  if (id === 'split-down') return fitsDown(box.height, 2, gap) ? null : SHORT
  if (id === 'split-right') return fitsAcross(box.width, [order.slice(1), order.slice(0, 1)], gap) ? null : NARROW
  const across = fitsAcross(box.width, [order.slice(3), order.slice(0, 1)], gap) && fitsAcross(box.width, [order.slice(1, 2), order.slice(2, 3)], gap)
  if (!across) return NARROW
  return fitsDown(box.height, 2, gap) ? null : SHORT
}

/**
 * What the menu offers for the pane `groupId`, drawn `box` big, with `gap` between panes, in a window that shows
 * `cap` panes at most (grid-layout.ts capForViewport): a snap that would make more is off, since the page would
 * push a pane out of view to show it.
 */
export function snapOptions(layout: SplitLayout, groupId: string, box: { width: number; height: number }, gap: number, cap = Infinity): SnapOption[] {
  const group = findGroup(layout, groupId)
  const order = group ? byRecency(group, layout.focusHistory) : []
  const panes = groupsOf(layout).length
  const noRoom = `No room: this window shows ${cap} pane${cap === 1 ? '' : 's'} at most`
  return SNAPS.map(({ id, label, tabs, adds }): SnapOption => {
    const reason = !group ? 'No pane is focused' : group.tabs.length < tabs ? `Needs ${tabs} tabs in this pane` : panes + adds > cap ? noRoom : misfit(id, order, box, gap)
    return reason ? { id, label, disabled: true, reason } : { id, label, disabled: false }
  })
}

/** What a split has to fit: the pane as drawn, the gap between panes, and how many panes the window shows at most. */
export interface SplitRoom {
  box: { width: number; height: number }
  gap: number
  cap: number
}

/**
 * The layout with the pane `groupId` split right, as the Split right command does it: a pane with two tabs or more
 * snaps as the layout menu does (the shown tab moves to the new pane); a pane with one has none to move, so the new
 * pane gets a new chat's composer. The layout itself when the pane cannot be split here (no such pane, no room for
 * another pane, or it would be under the minimum width).
 */
export function splitRightLayout(layout: SplitLayout, groupId: string, columns: number, { box, gap, cap }: SplitRoom): SplitLayout {
  const group = findGroup(layout, groupId)
  if (!group) return layout
  if (group.tabs.length >= 2) {
    const option = snapOptions(layout, groupId, box, gap, cap).find((candidate) => candidate.id === 'split-right')
    return option && !option.disabled ? snapLayout(layout, groupId, 'split-right', columns) : layout
  }
  if (groupsOf(layout).length + 1 > cap || !fitsAcross(box.width, [group.tabs, []], gap)) return layout
  return splitWithNewChat(materializeLayout(layout, columns), groupId, 'right')
}
