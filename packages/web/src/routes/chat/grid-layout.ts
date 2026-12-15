import { DEFAULT_TAB_MIN_WIDTH } from '@/components/shell/tabs/registry'
import { isTabLayoutWidth } from '@/lib/tab-layout-width'
import { NAV_RIBBON_WIDTH, navRibbonWidth } from './sidebar-width'
import { applyWorkingSetCap, type ChatWorkingSet } from './working-set'

export interface GridLayout {
  columns: number
  rows: number
}

export interface WorkingSetOverflow {
  visible: ChatWorkingSet
  foldedIds: string[]
}

// The fewest panes a window holds: two on a desktop window (stacked where two columns do not fit at the
// pane minimum), four below it, where the phone shows one at a time and the rest wait as its tabs.
const DESKTOP_PANE_FLOOR = 2
const PHONE_PANE_FLOOR = 4
const MAX_DESKTOP_PANES = 12
// The rail at its own width (56px; navRibbonWidth() adds what the macOS window buttons widen it by) and the
// chat list at its default width (280px) beside the grid, and the grid's own inset (8px each side) and gutters (8px).
const THREAD_CHROME = 336
const GRID_INSET = 8
const GRID_GUTTER = 8
const GRID_VERTICAL_CHROME = 120
// Plan D11: no desktop pane is narrower than 360px, whatever it holds (split-geometry.ts MIN_PANE_WIDTH).
// Two such columns fit beside the chrome at 1440px, so that window holds four panes, not six.
const MIN_PANE_WIDTH = DEFAULT_TAB_MIN_WIDTH
const MIN_PANE_HEIGHT = 340
const IDEAL_PANE_ASPECT = 1.25

function finiteFloor(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

/** Pure grid geometry. Counts alone never smuggle layout breakpoints into JSX. */
export function layoutFor(count: number, width: number, height: number): GridLayout {
  const paneCount = finiteFloor(count)
  if (paneCount === 0) return { columns: 0, rows: 0 }

  const safeWidth = Math.max(1, finiteFloor(width))
  const safeHeight = Math.max(1, finiteFloor(height))
  const columns = Math.min(
    paneCount,
    columnsThatFit(safeWidth),
    Math.max(1, Math.round(Math.sqrt(
      (paneCount * safeWidth) / (safeHeight * IDEAL_PANE_ASPECT),
    ))),
  )
  return { columns, rows: Math.ceil(paneCount / columns) }
}

/** The most columns a window's thread holds with every pane at its minimum width; one whatever the window. */
export function columnsThatFit(width: number): number {
  const thread = finiteFloor(width) - THREAD_CHROME - (navRibbonWidth() - NAV_RIBBON_WIDTH) - GRID_INSET * 2
  return Math.max(1, Math.floor((thread + GRID_GUTTER) / (MIN_PANE_WIDTH + GRID_GUTTER)))
}

/** The desktop working-set capacity derived from usable pane area. Mobile owns
 * a separate four-chip awareness surface and does not mount this grid. */
export function capForViewport(width: number, height: number): number {
  const usableHeight = Math.max(0, finiteFloor(height) - GRID_VERTICAL_CHROME)
  const columns = columnsThatFit(width)
  const rows = Math.max(1, Math.floor(usableHeight / MIN_PANE_HEIGHT))
  const floor = isTabLayoutWidth(width) ? DESKTOP_PANE_FLOOR : PHONE_PANE_FLOOR
  return Math.min(MAX_DESKTOP_PANES, Math.max(floor, columns * rows))
}

/** Applies viewport capacity while retaining presentation order. Folded ids are
 * reported in that same stable order so the list can absorb them without a jump. */
export function overflowForViewport(
  state: ChatWorkingSet,
  width: number,
  height: number,
  reservedSlots = 0,
): WorkingSetOverflow {
  const reserved = finiteFloor(reservedSlots)
  const visible = applyWorkingSetCap(state, Math.max(0, capForViewport(width, height) - reserved))
  const visibleIds = new Set(visible.sessionIds)
  return {
    visible,
    foldedIds: state.sessionIds.filter((id) => !visibleIds.has(id)),
  }
}
