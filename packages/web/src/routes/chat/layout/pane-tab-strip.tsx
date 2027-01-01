import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { useScrollEdgeFade } from '@/hooks/use-scroll-edge-fade'
import { handKeyboardOn } from '@/components/chat/strip-keyboard-focus'
import { activeChatSessionDrag, hasChatSessionDrag, readChatSessionDrop } from '../chat-session-dnd'
import { focusAfterKeyboardEdit, useInlineRename } from './tab-rename'
import { PaneTabFace } from './pane-tab-face'
import type { NoteLook } from '@/routes/notes/note-address'
import { PaneTabMenu, TAB_FACE_CLASS, TabControls, endsPinnedRun, menuActions, sidewaysWheel, tabClassName, tabTooltip } from './pane-tab-controls'
import type { PaneTabKind } from './tab-kind'
import { isAppTabId } from '@/components/shell/tabs/registry'
import { dragRegionProps } from '@/components/shell/window-chrome/window-chrome'
import { QUIET_TAB_STATUS, tabStatusPhrases, type TabStatus } from './tab-status'
import { TabPreview, TabPreviewTrigger } from './tab-preview'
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
  /** A chat's running, waiting or failed state, queue and unread count (tab-status.ts). */
  state?: TabStatus
  /** VS Code preview tab: italic, replaced by the next preview open until kept. */
  preview?: boolean
  /** Set on a tab that is no chat: what it is, which picks its glyph. */
  kind?: Exclude<PaneTabKind, 'chat'>
  /** Set on a file preview tab: the path it shows, in full. */
  filePath?: string
  /** Set on a note's tab: what the note is, which picks its icon (routes/notes/note-icon.ts). */
  noteLook?: NoteLook
  /** False for a tab that cannot be closed: no close button, and middle-click and Delete do nothing. */
  closable?: boolean
  /** A pinned tab: full width like the rest, its pin mark at rest turning into the unpin X on hover or focus (the X
   *  shown outright on touch), and never closed by the user. */
  pinned?: boolean
  /** The chat a voice call is on now: it wears the voice mark. */
  voice?: boolean
  /** The tooltip, when it says more than the title (a chat's, with its employee). */
  tooltip?: string
  /** The Todo whose run the tab is drawn in (tab-groups.ts): consecutive tabs with the same one share a tint. */
  group?: string
  /** The Todo's own tab, heading its run. */
  groupHead?: boolean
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
  /** Pin or unpin a tab: its context menu pins and unpins, and a pinned tab also carries the unpin X button. Without them the strip offers neither. */
  onPin?: (tabId: string) => void
  onUnpin?: (tabId: string) => void
  onDuplicate?: (tabId: string) => void
  /** Saves a new title for a chat tab (its session's); documents and new chats have none to change. Without it the strip offers no Rename. */
  onRename?: (tabId: string, title: string) => void
  /** Whether this strip's group is the focused one; only its shown tab carries the marker, in the accent. */
  focused?: boolean
  /** The layout menu (layout-menu.tsx), at the end of the focused strip only. */
  layoutMenu?: ReactNode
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
  // A tab's slot is its whole pill, buttons included.
  const slotAt = (event: DragEvent) => insertionIndexForPointer(tabNodes(listRef.current).map((tab) => (tab.closest('[data-pane-tab-cell]') ?? tab).getBoundingClientRect()), event.clientX)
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

/**
 * Focus a strip owes after a key moved it, held outside the strip. The strip sits in the title bar of the pane that
 * draws its shown tab, and a chat the arrows move to is drawn by a pane of its own, with a new strip: the strip that
 * took the key is then gone before the keyboard can land. A strip of the same group drawn after it takes the focus
 * over, and Tab or Shift+Tab within the second goes where the strip places it. A pointer press anywhere, a click on a
 * tab, a second going by or a second Tab drops what is owed.
 */
let owedFocus: { groupId: string; tabId: string; from: object; at: number; tabbed: boolean; backed: boolean; paid: boolean } | null = null
const OWED_FOCUS_MS = 1000

function dropOwedFocus() {
  owedFocus = null
  window.removeEventListener('pointerdown', dropOwedFocus, true)
  window.removeEventListener('keydown', onKeyWhileOwed, true)
}

/**
 * Tab pressed while focus is owed. The browser has nowhere good to go from the strip the arrow is replacing: its tab
 * stops still name the old active tab, so a move lands on that tab (which the replacement then destroys), a control
 * of the strip that is about to go (its layout menu, after the tabs), or, once the old tab is already gone, starts from
 * the body or wherever it last navigated, even the composer. So the key is the strip's: it goes where the same key
 * from the newly shown tab goes, the first control after the tabs for Tab and the last control before them for
 * Shift+Tab, at once when a strip of the group is in the page, and again on the strip drawn after it (see
 * payOwedFocus). A second Tab, or a pointer press, ends it and leaves the browser to move; other keys change nothing.
 */
function onKeyWhileOwed(event: globalThis.KeyboardEvent) {
  // Only Tab says anything: a held or repeated arrow, a modifier or Escape in the gap leave what is owed alone.
  if (event.key !== 'Tab' || !owedFocus) return
  if (!owedStillStands(owedFocus)) return dropOwedFocus()
  const list = document.querySelector<HTMLElement>(`[data-pane-tab-group="${CSS.escape(owedFocus.groupId)}"]`)
  const control = event.shiftKey ? controlBeforeTabs(list) : controlAfterTabs(list)
  // A strip is there and nothing lies on that side of it: the key leaves the page or wraps, which is the browser's.
  if (list && !control) return dropOwedFocus()
  event.preventDefault()
  if (control) handKeyboardOn(control)
  // Still unpaid to any strip drawn after it, even where one has paid the tab already.
  owedFocus = event.shiftKey ? { ...owedFocus, backed: true, paid: false } : { ...owedFocus, tabbed: true, paid: false }
}

/**
 * Whether what is owed still stands for a Tab now. It does not after an earlier Tab (the user is on their own), once the
 * window has gone by, or when focus went elsewhere in it (a dialog, a menu, the composer by script, a click into another
 * pane): the browser's move then.
 */
function owedStillStands(owed: NonNullable<typeof owedFocus>): boolean {
  return !owed.tabbed && !owed.backed && Date.now() - owed.at <= OWED_FOCUS_MS && focusInStripOrNowhere(owed.groupId)
}

/** Whether focus is still where an arrow left it: on a tab of the group's strip, or nowhere (the page body, or an element that went with the strip). */
function focusInStripOrNowhere(groupId: string): boolean {
  const active = document.activeElement
  if (!active || active === document.body || active === document.documentElement || !active.isConnected) return true
  return active.closest(`[data-pane-tab-group="${CSS.escape(groupId)}"]`) !== null
}

function oweFocus(groupId: string, tabId: string, from: object) {
  owedFocus = { groupId, tabId, from, at: Date.now(), tabbed: false, backed: false, paid: false }
  window.addEventListener('pointerdown', dropOwedFocus, true)
  // Capture, before the browser's own Tab move and before any handler of the strip that is about to be replaced.
  window.addEventListener('keydown', onKeyWhileOwed, true)
}

/** Whether focus is somewhere other than the strip and the page body: it left the strip, and a deferred move must not take it back. */
function focusLeftStrip(list: HTMLElement | null): boolean {
  const active = document.activeElement
  return Boolean(list && active && active !== document.body && !list.contains(active))
}

const TABBABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

/** Whether a control can take the keyboard: not disabled, not taken out of the tab order, and drawn (when the page can say). */
function reachable(node: HTMLElement): boolean {
  // Document order is taken for the tab order: a positive tabindex, which sorts ahead of the rest, is not modelled.
  if (node.tabIndex < 0 || node.matches(':disabled')) return false
  if (node.closest('[aria-hidden="true"], [inert], [hidden]')) return false
  return typeof node.checkVisibility === 'function' ? node.checkVisibility({ visibilityProperty: true }) : true
}

/** The controls of the page the keyboard can reach and that lie outside the strip's tab list, in document order, with the side of the list they are on. */
function controlsAround(list: HTMLElement): Array<{ node: HTMLElement; before: boolean }> {
  return Array.from(document.querySelectorAll<HTMLElement>(TABBABLE))
    .filter((node) => !node.contains(list) && !list.contains(node) && reachable(node))
    .map((node) => ({ node, before: Boolean(list.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) }))
}

/** The first control after the strip's tab list, which is where a Tab from the tabs goes. */
function controlAfterTabs(list: HTMLElement | null): HTMLElement | null {
  return (list && controlsAround(list).find((control) => !control.before)?.node) ?? null
}

/** The last control before the strip's tab list, which is where a Shift+Tab from the tabs goes. */
function controlBeforeTabs(list: HTMLElement | null): HTMLElement | null {
  return (list && controlsAround(list).filter((control) => control.before).at(-1)?.node) ?? null
}

/** Pays a Tab or Shift+Tab the strip took (see onKeyWhileOwed): it goes where that key from the shown tab goes. With no control on that side it goes nowhere, so the tab keeps the focus. */
function payKeyedFocus(list: HTMLElement | null, tab: HTMLElement, backwards: boolean) {
  const control = backwards ? controlBeforeTabs(list) : controlAfterTabs(list)
  if (control) handKeyboardOn(control)
  else tab.focus()
}

/** Pays focus owed to this strip's group: a strip other than the one that owed it is the one drawn after the move. */
function payOwedFocus(groupId: string, list: HTMLElement | null, self: object) {
  const owed = owedFocus
  if (!owed || owed.paid || owed.groupId !== groupId || owed.from === self) return
  if (Date.now() - owed.at > OWED_FOCUS_MS) return dropOwedFocus()
  const node = tabNodes(list).find((tab) => tab.dataset.paneTabId === owed.tabId)
  if (!node) return
  if (owed.tabbed || owed.backed) {
    payKeyedFocus(list, node, owed.backed)
    return dropOwedFocus()
  }
  if (!focusLeftStrip(list)) node.focus()
  // The tab has its focus back, and the window stays open: a Tab or Shift+Tab right after the arrow is still the strip's
  // to place (onKeyWhileOwed), the same in every browser (Firefox would stop on the scrollable list first).
  owedFocus = { ...owed, paid: true }
}

/**
 * A pointer click on a chat tab hands the focus to that chat's composer once it is mounted: the click leaves it on
 * the body otherwise, since the pane the tab opens is drawn after it. The keyboard keeps the strip's own focus.
 * What the user does next (another press or key) cancels the wait.
 */
let composerWait: { stop: () => void } | null = null

function composerOf(tabId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-chat-pane-session="${CSS.escape(tabId)}"] [data-chat-textarea]`)
}

function focusComposerWhenMounted(tabId: string) {
  composerWait?.stop()
  composerWait = null
  const take = () => {
    const composer = composerOf(tabId)
    if (!composer) return false
    composer.focus()
    return true
  }
  // Once the click's own render has settled, so a composer that was already there is not beaten by the strip's re-render.
  const settle = requestAnimationFrame(() => {
    if (take()) return wait.stop()
    const observer = new MutationObserver(() => { if (take()) wait.stop() })
    observer.observe(document.body, { childList: true, subtree: true })
    wait.observer = observer
  })
  const wait: { stop: () => void; observer?: MutationObserver } = {
    stop: () => {
      cancelAnimationFrame(settle)
      wait.observer?.disconnect()
      window.removeEventListener('pointerdown', wait.stop, true)
      window.removeEventListener('keydown', wait.stop, true)
      if (composerWait === wait) composerWait = null
    },
  }
  composerWait = wait
  window.addEventListener('pointerdown', wait.stop, { capture: true })
  window.addEventListener('keydown', wait.stop, { capture: true })
}

/** A click the pointer made (not a key's) on a chat's tab activates it, and its composer takes the focus. */
function usePointerActivation(tab: PaneTabItem, onActivate: () => void) {
  const pressed = useRef(false)
  return {
    onPointerDown: (event: PointerEvent) => { pressed.current = event.button === 0 },
    onClick: () => {
      const byPointer = pressed.current
      pressed.current = false
      onActivate()
      if (byPointer && !tab.kind) focusComposerWhenMounted(tab.id)
    },
  }
}

/** Keeps the active tab visible in an overflowing strip, and moves DOM focus after a keyboard move or reorder. */
function useTabVisibility(listRef: RefObject<HTMLElement | null>, groupId: string, activeId: string | null, tabs: readonly PaneTabItem[]) {
  const [focusId, setFocusId] = useState<string | null>(null)
  const self = useRef({}).current
  useEffect(() => {
    const node = tabNodes(listRef.current).find((tab) => tab.dataset.paneTabId === activeId)
    node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [listRef, activeId, tabs.length])
  useEffect(() => {
    if (!focusId) return
    if (!focusLeftStrip(listRef.current)) tabNodes(listRef.current).find((tab) => tab.dataset.paneTabId === focusId)?.focus()
    setFocusId(null)
  }, [listRef, focusId, tabs])
  useEffect(() => payOwedFocus(groupId, listRef.current, self), [listRef, groupId, self, activeId, tabs])
  const moveFocus = useCallback((tabId: string) => {
    oweFocus(groupId, tabId, self)
    setFocusId(tabId)
  }, [groupId, self])
  return moveFocus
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
  onDuplicate?: () => void
  onRename?: (title: string) => void
  /** A pinned tab with an unpinned one after it carries the divider. */
  dividerAfter: boolean
  /** The last app tab, which a divider sets apart from the rest (plan D9). */
  appLast: boolean
  onKeyDown: (event: KeyboardEvent) => void
}

/** A flag attribute's value: "true" (or the given mark) when set, absent otherwise, never "false". */
const flag = (on: boolean | undefined, mark = 'true') => (on ? mark : undefined)

/** The presence flags a tab carries for styling and tests. */
function tabFlags(tab: PaneTabItem, active: boolean, { dropEdge, dividerAfter, appLast, focused }: Pick<PaneTabProps, 'dropEdge' | 'dividerAfter' | 'appLast' | 'focused'>) {
  return {
    'data-active': flag(active),
    'data-preview': flag(tab.preview),
    'data-pinned': flag(tab.pinned),
    'data-group-head': flag(tab.groupHead),
    'data-pinned-end': flag(dividerAfter),
    'data-app-last': flag(appLast),
    // The focused strip's shown tab: drawn in the accent (pane-tab-face.tsx).
    'data-pane-tab-marker': flag(active && focused, ''),
    'data-drop-before': flag(dropEdge === 'before'),
    'data-drop-after': flag(dropEdge === 'after'),
  }
}

/** Named by its title and the states it is drawn in (pane-tab-face.tsx); while renamed, by its title alone. */
function tabName(tab: PaneTabItem, titleId: string, renaming: boolean) {
  return renaming ? { 'aria-label': tab.title } : { 'aria-labelledby': titleId }
}

/** Middle-click closes a tab that can be closed; the browser's autoscroll on that mousedown is suppressed. */
function middleClickCloses(tab: PaneTabItem, onClose: () => void) {
  return (event: MouseEvent) => {
    if (event.button !== 1) return
    event.preventDefault()
    event.stopPropagation()
    if (tab.closable !== false) onClose()
  }
}

/**
 * One tab of a strip. The pill is a presentational cell holding the tab and, beside it, its unpin and close buttons: a
 * tab's children are presentational, so a button inside one would be focusable and still unnamed to assistive tech
 * (as the mock-ups draw it). The cell takes the pointer (click, drag, middle-click, right-click) and carries the flags
 * it is drawn by; the tab takes the keyboard, the name and the tooltip.
 */
function PaneTab({ tab, groupId, active, focused, tabStop, dropEdge, dividerAfter, appLast, onActivate, onClose, onKeep, onPin, onUnpin, onDuplicate, onRename, onKeyDown }: PaneTabProps) {
  const tabRef = useRef<HTMLDivElement>(null)
  const actions = menuActions(tab, { onPin, onUnpin, onDuplicate, onClose, onRename })
  // Ending an edit hands focus back to the tab, whose arrows and menu key the keyboard goes on with.
  const edit = useInlineRename(actions?.rename, () => focusAfterKeyboardEdit(tabRef.current))
  const onTabKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'F2' && edit.start && event.target === event.currentTarget) { event.preventDefault(); edit.start() }
    else onKeyDown(event)
  }
  const pointer = usePointerActivation(tab, onActivate)
  const titleId = `pane-tab-${groupId}-${tab.id}-title`
  return (
    <TabPreview tab={tab}>
      <PaneTabMenu actions={actions} onRename={edit.start}>
        <div
          role="presentation"
          data-pane-tab-cell={tab.id}
          draggable={!edit.renaming}
          {...tabFlags(tab, active, { dropEdge, dividerAfter, appLast, focused })}
          {...paneTabDragProps({ groupId, tabId: tab.id })}
          onPointerDown={pointer.onPointerDown}
          onClick={pointer.onClick}
          onDoubleClick={tab.preview ? onKeep : undefined}
          onMouseDown={middleClickCloses(tab, onClose)}
          className={tabClassName(tab, active, dividerAfter, appLast)}
        >
          <TabPreviewTrigger>
            <div
              ref={tabRef}
              role="tab"
              id={`pane-tab-${groupId}-${tab.id}`}
              aria-selected={active}
              {...tabName(tab, titleId, edit.renaming)}
              tabIndex={tabStop ? 0 : -1}
              data-pane-tab-id={tab.id}
              data-pane-tab-kind={tab.kind}
              title={tabTooltip(tab)}
              onKeyDown={onTabKeyDown}
              className={TAB_FACE_CLASS}
            >
              <PaneTabFace tab={tab} active={active} focused={focused} rename={edit.input} titleId={titleId} nameSuffix={nameSuffixOf(tab)} pinFades={Boolean(tab.pinned && onUnpin)} />
            </div>
          </TabPreviewTrigger>
          <TabControls tab={tab} active={active} onClose={onClose} onUnpin={onUnpin} />
        </div>
      </PaneTabMenu>
    </TabPreview>
  )
}

/** What a tab's name says after its title: its states, pinned or preview, and the Todo run it is in (not for the run's head, which is that Todo). */
function nameSuffixOf(tab: PaneTabItem): string | undefined {
  const words = [
    ...(tab.voice ? ['in voice mode'] : []),
    ...tabStatusPhrases(tab.state ?? QUIET_TAB_STATUS),
    ...(tab.pinned ? ['pinned'] : []),
    ...(tab.preview ? ['preview'] : []),
    ...(tab.group && !tab.groupHead ? [`in ${tab.group}`] : []),
  ]
  return words.length > 0 ? words.join(', ') : undefined
}

/** The tabs as drawn: each run of tabs that share a Todo in its tinted wrapper, labelled by the Todo when its own tab is not there. */
function runsOfTabs(tabs: readonly PaneTabItem[]): Array<{ group: string | null; indexes: number[] }> {
  const runs: Array<{ group: string | null; indexes: number[] }> = []
  tabs.forEach((tab, index) => {
    const group = tab.group ?? null
    const last = runs.at(-1)
    if (group && last?.group === group) last.indexes.push(index)
    else runs.push({ group, indexes: [index] })
  })
  return runs
}

function TabRun({ todoId, headless, children }: { todoId: string; headless: boolean; children: ReactNode }) {
  return (
    <div role="presentation" data-tab-group={todoId} className="flex shrink-0 items-center gap-0.5 self-center rounded-[12px] bg-[color-mix(in_oklab,var(--accent)_10%,transparent)] p-0.5">
      {headless ? (
        <span aria-hidden data-tab-group-label title={todoId} className="px-1.5 font-[family-name:var(--font-code)] text-[11px] font-semibold text-[var(--accent-soft-foreground)]">
          {todoId}
        </span>
      ) : null}
      {children}
    </div>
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

/** The strip's tabs, each Todo's run in its tinted wrapper. */
function StripTabs(props: PaneTabStripProps & { tabStop: number; dropSlot: number | null; onKeyDown: (event: KeyboardEvent, index: number) => void }) {
  const { groupId, tabs, activeId, onActivate, onClose, onKeep, onPin, onUnpin, onDuplicate, onRename, tabStop, dropSlot, onKeyDown } = props
  return runsOfTabs(tabs).map((run) => {
    const drawn = run.indexes.map((index) => {
      const tab = tabs[index]
      return (
        <PaneTab
          key={tab.id}
          tab={tab}
          groupId={groupId}
          active={tab.id === activeId}
          focused={props.focused ?? false}
          tabStop={index === tabStop}
          dropEdge={dropEdgeFor(dropSlot, index, tabs.length)}
          onActivate={() => { dropOwedFocus(); onActivate(tab.id) }}
          onClose={() => onClose(tab.id)}
          onKeep={onKeep ? () => onKeep(tab.id) : undefined}
          onPin={onPin ? () => onPin(tab.id) : undefined}
          onUnpin={onUnpin ? () => onUnpin(tab.id) : undefined}
          onDuplicate={onDuplicate ? () => onDuplicate(tab.id) : undefined}
          onRename={onRename ? (title) => onRename(tab.id, title) : undefined}
          dividerAfter={endsPinnedRun(tabs, index)}
          appLast={isAppTabId(tab.id) && !isAppTabId(tabs[index + 1]?.id ?? '')}
          onKeyDown={(event) => onKeyDown(event, index)}
        />
      )
    })
    if (!run.group) return drawn
    const headless = !run.indexes.some((index) => tabs[index].groupHead)
    return <TabRun key={`run:${run.group}`} todoId={run.group} headless={headless}>{drawn}</TabRun>
  })
}

export function PaneTabStrip(props: PaneTabStripProps) {
  const { groupId, tabs, activeId } = props
  const listRef = useRef<HTMLDivElement>(null)
  const drop = useStripDrop(listRef, props)
  const setFocusId = useTabVisibility(listRef, groupId, activeId, tabs)
  useScrollEdgeFade(listRef)

  const onKeyDown = (event: KeyboardEvent, index: number) => handleTabKey(event, index, props, setFocusId)

  const tabStop = Math.max(0, tabs.findIndex((tab) => tab.id === activeId))
  return (
    <div {...dragRegionProps()} className="flex h-full min-w-0 flex-1 items-stretch">
      <div
        ref={listRef}
        {...dragRegionProps()}
        role="tablist"
        aria-orientation="horizontal"
        data-testid="pane-tab-strip"
        data-pane-tab-group={groupId}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
        onWheel={sidewaysWheel(listRef)}
        className="scroll-edge-fade flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overflow-y-hidden pl-2 pr-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <StripTabs {...props} tabStop={tabStop} dropSlot={drop.dropSlot} onKeyDown={onKeyDown} />
      </div>
      {props.focused && props.layoutMenu ? props.layoutMenu : null}
    </div>
  )
}
