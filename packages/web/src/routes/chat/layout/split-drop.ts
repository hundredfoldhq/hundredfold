import { overflowForViewport } from '../grid-layout'
import {
  appendTabPane,
  appendSession,
  evictToCap,
  findGroup,
  groupOfSession,
  groupsOf,
  moveToEnd,
  openStandaloneTab,
  resolveDragTab,
  materializeLayout,
  paneSessionOf,
  paneSetFromLayout,
  placeTab,
  focusSession,
  showTab,
  splitGroup,
  type LayoutGroup,
  type SplitLayout,
  type SplitSide,
} from './split-layout'
import { splitGeometry, type Rect, type SplitDropHit, type SplitMetrics } from './split-geometry'
import { isChatTabId, opensFromOutside } from './tab-kind'

export interface SplitDropContext {
  /** Columns the auto grid is showing, so an edge drop materializes what the operator sees. */
  columns: number
  cap: number
}

function dropAtEnd(layout: SplitLayout, sessionId: string): SplitLayout {
  // The auto grid's trailing cell means "last", as it did in the flat grid: a member moves there.
  return layout.auto && groupOfSession(layout, sessionId) ? moveToEnd(layout, sessionId) : appendSession(layout, sessionId)
}

/**
 * The cap a drop spends capacity against: the viewport's, but never below the panes there already
 * are. A drop that adds no pane (a move, a tab into a strip) closes none; one that adds a pane closes
 * at most one. Otherwise a window already over its cap would close an unrelated pane on any drop,
 * and a document or new chat pane, unlike a chat, has nowhere it can be reopened from.
 */
function dropCap(layout: SplitLayout, context: SplitDropContext): number {
  return Math.max(context.cap, groupsOf(layout).length)
}

/**
 * What a sidebar or pane drag does on release. An edge splits the group under the pointer in that
 * direction, the middle adds the session to that group as a tab, and the empty end of an auto
 * grid appends. Capacity is spent afterwards, never on the group that was dropped onto.
 */
export function applySplitDrop(layout: SplitLayout, sessionId: string, hit: SplitDropHit, context: SplitDropContext): SplitLayout {
  if (!isChatTabId(sessionId)) return applyTabDrop(layout, sessionId, hit, context)
  const target = hit.groupId ? findGroup(layout, hit.groupId) : null
  if (!target || hit.region === 'end') return evictToCap(dropAtEnd(layout, sessionId), dropCap(layout, context))
  if (hit.region === 'center') {
    // A pane dropped back onto itself (its chat, though a file of its group may be shown) only focuses.
    const own = target.activeTab === sessionId || paneSessionOf(target, layout.focusHistory) === sessionId
    const next = own ? focusSession(layout, sessionId) : placeTab(layout, target.id, sessionId)
    return evictToCap(next, dropCap(layout, context), target.tabs)
  }
  return splitAt(layout, target, hit.region, sessionId, context)
}

/**
 * The drag of a tab that is no chat (a document, a new chat: pane-tab-dnd.ts) released on the grid,
 * the same three ways: an edge splits it out as a pane of its own, the middle moves it into that
 * group as a tab, and the empty end moves it out to a group at the end. Such a tab not in the layout
 * is no drop: it came from a tab. The tabs that need not have are those a drag can open (tab-kind.ts opensFromOutside): a
 * rail item, the calendar's View all, a New chat button, dragged here before their tab is open.
 */
function applyTabDrop(layout: SplitLayout, draggedId: string, hit: SplitDropHit, context: SplitDropContext): SplitLayout {
  const { layout: resolved, tabId } = resolveDragTab(layout, draggedId)
  return dropTab(resolved, tabId, hit, context)
}

function dropTab(layout: SplitLayout, tabId: string, hit: SplitDropHit, context: SplitDropContext): SplitLayout {
  const fresh = !groupOfSession(layout, tabId)
  if (fresh && !opensFromOutside(tabId)) return layout
  const target = hit.groupId ? findGroup(layout, hit.groupId) : null
  if (!target || hit.region === 'end') return evictToCap(fresh ? openStandaloneTab(layout, tabId) : appendTabPane(layout, tabId), dropCap(layout, context))
  // Dropped back onto the pane showing it: it only focuses, as a chat's own pane does.
  if (hit.region === 'center' && target.activeTab === tabId) return showTab(layout, tabId)
  if (hit.region === 'center') return evictToCap(placeTab(layout, target.id, tabId), dropCap(layout, context), target.tabs)
  return splitAt(layout, target, hit.region, tabId, context)
}

/**
 * An edge drop. Dropping onto a pane counts as using it, so the target becomes the most recent
 * pane before the new one: when the split leaves a row too narrow for its minimums, fitToBox
 * (split-geometry.ts) folds the other panes before the one just dropped beside. A refused split
 * (a lone pane onto its own edge) returns the layout untouched, still unarranged if it was.
 */
function splitAt(layout: SplitLayout, target: LayoutGroup, side: SplitSide, sessionId: string, context: SplitDropContext): SplitLayout {
  const materialized = materializeLayout(focusSession(layout, target.activeTab), context.columns)
  const next = splitGroup(materialized, target.id, side, sessionId)
  return next === materialized ? layout : evictToCap(next, dropCap(layout, context), target.tabs)
}

export interface SplitDropPreviewInput {
  layout: SplitLayout
  sessionId: string
  hit: SplitDropHit
  context: SplitDropContext
  gridRect: Rect
  viewport: { width: number; height: number }
  metrics: SplitMetrics
  pickerPaneKey: string | null
}

/**
 * The rectangle the dropped pane will occupy, found by laying out the layout the drop produces
 * with the keys the grid will then mount. The dropped session becomes the route's pane, so every
 * key is its own session (a pane with no chat, its shown tab's id), and the picker (if open) keeps its
 * reserved trailing slot, as in chat-grid-drop.tsx simulateChatGridDrop.
 */
export function previewSplitDrop(input: SplitDropPreviewInput): { layout: SplitLayout; rect: Rect } | null {
  // A new chat's drag names no tab yet: preview the drop of the one it becomes, which the release makes the same.
  const { layout: base, tabId: sessionId } = resolveDragTab(input.layout, input.sessionId)
  const next = applySplitDrop(base, sessionId, input.hit, input.context)
  const visible = overflowForViewport(
    paneSetFromLayout(next),
    input.viewport.width,
    input.viewport.height,
    Number(Boolean(input.pickerPaneKey)),
  ).visible.sessionIds
  const keys = input.pickerPaneKey ? [...visible, input.pickerPaneKey] : visible
  const geometry = splitGeometry({
    layout: next,
    keys,
    sessionForKey: (key) => (key === input.pickerPaneKey ? null : key),
    box: input.gridRect,
    viewport: input.viewport,
    metrics: input.metrics,
  })
  // A document dropped on the middle of a chat's pane joins that group, whose pane is keyed by its chat.
  const holder = groupOfSession(next, sessionId)
  const pane = geometry.panes.find((entry) => entry.key === sessionId)
    ?? geometry.panes.find((entry) => holder !== null && entry.groupId === holder.id)
  return pane ? { layout: next, rect: pane.rect } : null
}
