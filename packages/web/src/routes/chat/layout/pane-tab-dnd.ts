import type { DragEvent } from 'react'
import { clearChatSessionDrag, writeChatSessionDrag } from '../chat-session-dnd'
import { isChatTabId } from './tab-kind'

/** Carries a tab being dragged between (or within) pane tab strips. */
export const PANE_TAB_DND_MIME = 'application/x-hundredfold-pane-tab'

export interface PaneTabDragPayload {
  groupId: string
  tabId: string
}

// dataTransfer.getData is unreadable during dragover, so the in-flight payload also lives here.
let activeDrag: PaneTabDragPayload | null = null

export function hasPaneTabDrag(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes(PANE_TAB_DND_MIME)
}

/**
 * A chat tab's drag is also a chat-session drag (the tab's id is its session id), so the split layout's
 * pane drop surface takes it with no knowledge of tabs: the middle of a pane adds the tab there, an edge
 * splits the pane. The tab MIME rides along for the strips, which need to know where it came from.
 * The drag of any other tab (a document, a new chat) is a tab drag only: it is no session, and the
 * chat-session MIME is what every other chat-drag consumer routes by, so it must not carry that. The
 * pane drop surface reads it from this MIME instead (tabOnlyDragId), where an edge splits it out as
 * a pane of its own.
 */
export function writePaneTabDrag(dataTransfer: DataTransfer, payload: PaneTabDragPayload): void {
  if (isChatTabId(payload.tabId)) writeChatSessionDrag(dataTransfer, payload.tabId)
  activeDrag = payload
  dataTransfer.setData(PANE_TAB_DND_MIME, JSON.stringify(payload))
  dataTransfer.effectAllowed = 'copyMove'
}

/**
 * The tab that is no chat being dragged (a document, a new chat), if the drag in flight is one. The
 * pane surface asks on dragenter and dragover, where the payload is unreadable, so this is read from
 * the in-flight copy.
 */
export function tabOnlyDragId(dataTransfer: DataTransfer): string | null {
  const tabId = hasPaneTabDrag(dataTransfer) ? activeDrag?.tabId : undefined
  return tabId !== undefined && !isChatTabId(tabId) ? tabId : null
}

export function activePaneTabDrag(): PaneTabDragPayload | null {
  return activeDrag
}

export function clearPaneTabDrag(): void {
  activeDrag = null
  clearChatSessionDrag()
}

export function readPaneTabDrop(dataTransfer: DataTransfer): PaneTabDragPayload | null {
  if (!hasPaneTabDrag(dataTransfer)) return null
  try {
    const parsed = JSON.parse(dataTransfer.getData(PANE_TAB_DND_MIME)) as Partial<PaneTabDragPayload>
    return typeof parsed.groupId === 'string' && typeof parsed.tabId === 'string'
      ? { groupId: parsed.groupId, tabId: parsed.tabId }
      : null
  } catch {
    return null
  }
}

/** The drag half of a tab: start writes the payload, end clears it (mirrors chatSessionDragProps). */
export function paneTabDragProps(payload: PaneTabDragPayload) {
  return {
    onDragStart: (event: DragEvent) => writePaneTabDrag(event.dataTransfer, payload),
    onDragEnd: clearPaneTabDrag,
  }
}

/**
 * The drag half of a control that opens a tab where it is let go: a rail item, a sidebar's New chat button, the calendar's
 * View all. It comes from no strip (the group it names is nobody's), so every strip takes it as a tab moved in, and
 * the pane drop surface takes it by its id like any tab that is no chat. A plain click is untouched: a drag starts only
 * once the pointer moves. `draggable` is for a button, which is no drag source of its own; a link is one already.
 */
export function openTabDragProps(tabId: string) {
  return {
    draggable: true as const,
    onDragStart: (event: DragEvent) => {
      // A link brings its own address as text: left on the drag it is typed into a composer the pointer lets go over.
      event.dataTransfer.clearData?.()
      writePaneTabDrag(event.dataTransfer, { groupId: '', tabId })
    },
    onDragEnd: clearPaneTabDrag,
  }
}

/** True for a drag event that is over a tab strip, which handles its own drops. */
export function isTabStripDropTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-pane-tab-group]') !== null
}

/** Slot (0..rects.length) a pointer at `x` would insert into: before the first tab whose midpoint is right of it. */
export function insertionIndexForPointer(rects: readonly { left: number; width: number }[], x: number): number {
  const index = rects.findIndex((rect) => x < rect.left + rect.width / 2)
  return index < 0 ? rects.length : index
}

/** Final index of a tab moved within its own strip when dropped on insertion slot `insertion`. */
export function reorderTarget(from: number, insertion: number): number {
  return insertion > from ? insertion - 1 : insertion
}
