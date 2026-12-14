import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type RefObject } from 'react'
import { CloseAllTabsButton } from '@/components/chat/close-all-tabs-button'
import { activeChatSessionDrag, hasChatSessionDrag, readChatSessionDrop } from '../chat-session-dnd'
import { useInlineRename } from './tab-rename'
import { PaneTabFace } from './pane-tab-face'
import { PaneTabMenu, TabControls, endsPinnedRun, menuActions, sidewaysWheel, tabClassName, tabTooltip } from './pane-tab-controls'
import type { PaneTabKind } from './tab-kind'
import {
  activePaneTabDrag,
  clearPaneTabDrag,
  hasPaneTabDrag,
  insertionIndexForPointer,
  paneTabDragProps,
  readPaneTabDrop,
  reorderTarget,
} from './pane-tab-dnd'

export interface PaneTabItem {
  id: string
  title: string
  employee?: string
  status?: 'running' | 'error' | 'waiting'
  /** VS Code preview tab: italic, replaced by the next preview open until kept. */
  preview?: boolean
  /** Set on a tab that is no chat: what it is, which picks its glyph. */
  kind?: Exclude<PaneTabKind, 'chat'>
  /** Set on a file preview tab: the path it shows, in full. */
  filePath?: string
  /** False for a tab that cannot be closed: no close button, and middle-click and Delete do nothing. */
  closable?: boolean
  /** A pinned tab: full width like the rest, its pin glyph (which unpins) shown on hover or touch, and never closed by the user. */
  pinned?: boolean
  /** The tooltip, when it says more than the title (a chat's, with its employee). */
  tooltip?: string
}

export interface PaneTabStripProps {
  /** Identifies this strip as a drag source and drop target. */
  groupId: string
  tabs: readonly PaneTabItem[]
  activeId: string | null
  onActivate: (tabId: string) => void
  onClose: (tabId: string) => void
  /** A tab of this strip was dropped at `toIndex` in this same strip (already adjusted for its own removal). */
  onReorder: (tabId: string, toIndex: number) => void
  /** A tab of another strip was dropped here; `toIndex` is the insertion slot. */
  onMoveIn: (fromGroupId: string, tabId: string, toIndex: number) => void
  /** A chat dragged from the sidebar was dropped here; `toIndex` is the insertion slot. */
  onDropSession?: (sessionId: string, toIndex: number) => void
  /** Double-click keeps a preview tab (it stops being replaced by the next preview open). */
  onKeep?: (tabId: string) => void
  /** Pin or unpin a tab: the buttons on it and its context menu. Without them the strip offers neither. */
  onPin?: (tabId: string) => void
  onUnpin?: (tabId: string) => void
  /** Saves a new title for a chat tab (its session's); documents and new chats have none to change. Without it the strip offers no Rename. */
  onRename?: (tabId: string, title: string) => void
  /** Whether this strip's group is the focused one; only its shown tab carries the top marker. */
  focused?: boolean
  /** Closes every open tab. Offered by the focused strip only: one bar carries the action. */
  onCloseAll?: () => void
}

type TabKeyAction = { kind: 'focus'; index: number } | { kind: 'reorder'; index: number } | { kind: 'close' }

function arrowAction(step: number, index: number, count: number, alt: boolean): TabKeyAction | null {
  if (!alt) return { kind: 'focus', index: (index + step + count) % count }
  const to = index + step
  return to < 0 || to >= count ? null : { kind: 'reorder', index: to }
}

/** Keyboard result for a key on the tab at `index`; null when the key is not ours. */
export function tabKeyAction(key: string, index: number, count: number, alt: boolean): TabKeyAction | null {
  if (count === 0) return null
  if (key === 'ArrowRight') return arrowAction(1, index, count, alt)
  if (key === 'ArrowLeft') return arrowAction(-1, index, count, alt)
  if (key === 'Home') return { kind: 'focus', index: 0 }
  if (key === 'End') return { kind: 'focus', index: count - 1 }
  return key === 'Delete' || key === 'Backspace' ? { kind: 'close' } : null
}

function tabNodes(list: HTMLElement | null): HTMLElement[] {
  return Array.from(list?.querySelectorAll<HTMLElement>('[data-pane-tab-id]') ?? [])
}

type DropHandlers = Pick<PaneTabStripProps, 'groupId' | 'tabs' | 'onReorder' | 'onMoveIn' | 'onDropSession'>

function acceptsDrag(event: DragEvent, onDropSession: DropHandlers['onDropSession']): boolean {
  return hasPaneTabDrag(event.dataTransfer) || (!!onDropSession && hasChatSessionDrag(event.dataTransfer))
}

/** Routes one drop to the callback that owns it: a tab of this strip, of another, or a sidebar chat. */
function routeDrop(event: DragEvent, slot: number, { groupId, tabs, onReorder, onMoveIn, onDropSession }: DropHandlers): void {
  if (hasPaneTabDrag(event.dataTransfer)) {
    const tab = readPaneTabDrop(event.dataTransfer) ?? activePaneTabDrag()
    clearPaneTabDrag()
    if (!tab) return
    if (tab.groupId !== groupId) return onMoveIn(tab.groupId, tab.tabId, slot)
    const from = tabs.findIndex((item) => item.id === tab.tabId)
    if (from >= 0 && reorderTarget(from, slot) !== from) onReorder(tab.tabId, reorderTarget(from, slot))
    return
  }
  const sessionId = readChatSessionDrop(event.dataTransfer) ?? activeChatSessionDrag()
  if (sessionId) onDropSession?.(sessionId, slot)
}

function useStripDrop(listRef: RefObject<HTMLElement | null>, handlers: DropHandlers) {
  const [dropSlot, setDropSlot] = useState<number | null>(null)
  const slotAt = (event: DragEvent) => insertionIndexForPointer(tabNodes(listRef.current).map((tab) => tab.getBoundingClientRect()), event.clientX)
  return {
    dropSlot,
    onDragOver: (event: DragEvent) => {
      if (!acceptsDrag(event, handlers.onDropSession)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = hasPaneTabDrag(event.dataTransfer) ? 'move' : 'copy'
      setDropSlot(slotAt(event))
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropSlot(null)
    },
    onDrop: (event: DragEvent) => {
      if (!acceptsDrag(event, handlers.onDropSession)) return
      event.preventDefault()
      event.stopPropagation()
      setDropSlot(null)
      routeDrop(event, slotAt(event), handlers)
    },
  }
}

/** Keeps the active tab visible in an overflowing strip, and moves DOM focus after a keyboard reorder. */
function useTabVisibility(listRef: RefObject<HTMLElement | null>, activeId: string | null, tabs: readonly PaneTabItem[]) {
  const [focusId, setFocusId] = useState<string | null>(null)
  useEffect(() => {
    const node = tabNodes(listRef.current).find((tab) => tab.dataset.paneTabId === activeId)
    node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [listRef, activeId, tabs.length])
  useEffect(() => {
    if (!focusId) return
    tabNodes(listRef.current).find((tab) => tab.dataset.paneTabId === focusId)?.focus()
    setFocusId(null)
  }, [listRef, focusId, tabs])
  return setFocusId
}

interface PaneTabProps {
  tab: PaneTabItem
  groupId: string
  active: boolean
  focused: boolean
  tabStop: boolean
  dropEdge: 'before' | 'after' | null
  onActivate: () => void
  onClose: () => void
  onKeep?: () => void
  onPin?: () => void
  onUnpin?: () => void
  onRename?: (title: string) => void
  /** A pinned tab with an unpinned one after it carries the divider. */
  dividerAfter: boolean
  onKeyDown: (event: KeyboardEvent) => void
}

/** The presence flags a tab carries for styling and tests: set to "true" or absent, never "false". */
function tabFlags(tab: PaneTabItem, active: boolean, dropEdge: PaneTabProps['dropEdge']) {
  return {
    'data-active': active ? 'true' : undefined,
    'data-preview': tab.preview ? 'true' : undefined,
    'data-pinned': tab.pinned ? 'true' : undefined,
    'data-drop-before': dropEdge === 'before' ? 'true' : undefined,
    'data-drop-after': dropEdge === 'after' ? 'true' : undefined,
  }
}

function PaneTab({ tab, groupId, active, focused, tabStop, dropEdge, dividerAfter, onActivate, onClose, onKeep, onPin, onUnpin, onRename, onKeyDown }: PaneTabProps) {
  const tabRef = useRef<HTMLDivElement>(null)
  // Middle-click closes; suppress the browser's autoscroll on mousedown.
  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 1) return
    event.preventDefault()
    event.stopPropagation()
    if (tab.closable !== false) onClose()
  }
  const actions = menuActions(tab, { onPin, onUnpin, onClose, onRename })
  // Ending an edit hands focus back to the tab, whose arrows and menu key the keyboard goes on with.
  const edit = useInlineRename(actions?.rename, () => tabRef.current?.focus())
  const onTabKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'F2' && edit.start && event.target === event.currentTarget) { event.preventDefault(); edit.start() }
    else onKeyDown(event)
  }
  return (
    <PaneTabMenu actions={actions} onRename={edit.start}>
      <div
        ref={tabRef}
        role="tab"
        id={`pane-tab-${groupId}-${tab.id}`}
        aria-selected={active}
        tabIndex={tabStop ? 0 : -1}
        draggable={!edit.renaming}
        data-pane-tab-id={tab.id}
        data-pane-tab-kind={tab.kind}
        data-pinned-end={dividerAfter ? 'true' : undefined}
        {...tabFlags(tab, active, dropEdge)}
        title={tabTooltip(tab)}
        {...paneTabDragProps({ groupId, tabId: tab.id })}
        onClick={onActivate}
        onDoubleClick={tab.preview ? onKeep : undefined}
        onMouseDown={onMouseDown}
        onKeyDown={onTabKeyDown}
        className={tabClassName(tab, active, dividerAfter)}
      >
        {active && focused ? <span aria-hidden data-pane-tab-marker className="absolute inset-x-0 top-0 h-[2px] bg-[var(--text-primary)]" /> : null}
        <PaneTabFace tab={tab} active={active} rename={edit.input} />
        <TabControls tab={tab} active={active} onClose={onClose} onPin={onPin} onUnpin={onUnpin} />
      </div>
    </PaneTabMenu>
  )
}

function dropEdgeFor(slot: number | null, index: number, count: number): 'before' | 'after' | null {
  if (slot === index) return 'before'
  return slot === count && index === count - 1 ? 'after' : null
}

function handleTabKey(
  event: KeyboardEvent,
  index: number,
  { tabs, onActivate, onClose, onReorder }: PaneTabStripProps,
  setFocusId: (tabId: string) => void,
): void {
  const action = tabKeyAction(event.key, index, tabs.length, event.altKey)
  if (!action) return
  // Handled here and nowhere else: Delete and Backspace are also the app's delete-session keys, which
  // listen on window and would ask to delete the route's chat, not the tab being closed.
  event.preventDefault()
  event.stopPropagation()
  const tab = tabs[index]
  if (action.kind === 'close') return tab.closable === false ? undefined : onClose(tab.id)
  if (action.kind === 'reorder') { onReorder(tab.id, action.index); return setFocusId(tab.id) }
  onActivate(tabs[action.index].id)
  setFocusId(tabs[action.index].id)
}

export function PaneTabStrip(props: PaneTabStripProps) {
  const { groupId, tabs, activeId, onActivate, onClose, onKeep, onPin, onUnpin, onRename, onCloseAll } = props
  const listRef = useRef<HTMLDivElement>(null)
  const drop = useStripDrop(listRef, props)
  const setFocusId = useTabVisibility(listRef, activeId, tabs)

  const onKeyDown = (event: KeyboardEvent, index: number) => handleTabKey(event, index, props, setFocusId)

  const tabStop = Math.max(0, tabs.findIndex((tab) => tab.id === activeId))
  // The button is a sibling of the tablist, not a child: a tablist's children are its tabs.
  const showCloseAll = Boolean(onCloseAll && props.focused)
  return (
    <div className="flex h-full min-w-0 flex-1 items-stretch">
      <div
        ref={listRef}
        role="tablist"
        aria-orientation="horizontal"
        data-testid="pane-tab-strip"
        data-pane-tab-group={groupId}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
        onWheel={sidewaysWheel(listRef)}
        className="flex h-full min-w-0 flex-1 items-stretch overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab, index) => (
          <PaneTab
            key={tab.id}
            tab={tab}
            groupId={groupId}
            active={tab.id === activeId}
            focused={props.focused ?? false}
            tabStop={index === tabStop}
            dropEdge={dropEdgeFor(drop.dropSlot, index, tabs.length)}
            onActivate={() => onActivate(tab.id)}
            onClose={() => onClose(tab.id)}
            onKeep={onKeep ? () => onKeep(tab.id) : undefined}
            onPin={onPin ? () => onPin(tab.id) : undefined}
            onUnpin={onUnpin ? () => onUnpin(tab.id) : undefined}
            onRename={onRename ? (title) => onRename(tab.id, title) : undefined}
            dividerAfter={endsPinnedRun(tabs, index)}
            onKeyDown={(event) => onKeyDown(event, index)}
          />
        ))}
      </div>
      {showCloseAll && onCloseAll ? <CloseAllTabsButton onClick={onCloseAll} /> : null}
    </div>
  )
}
