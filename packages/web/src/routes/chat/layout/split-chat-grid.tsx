import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import type { ChatGrid } from '../chat-grid'
import { focusedGroup, groupIdsByPaneKey, paneKeyOf, paneSessionForTab, setVisibleSplitSizes } from './split-layout'
import { isBoardTabId, isChatTabId, isDocTabId } from './tab-kind'
import { usePaneTabsDocPane } from '@/components/chat/pane-tabs-context'
import { splitGeometry, type Rect, type SplitHandle } from './split-geometry'
import { PaneTabsProvider } from './pane-tabs-provider'
import { useTabSwitchedIn } from './pane-tab-switch'
import './pane-tab-switch.css'
import { SplitHandleBar } from './split-handle'
import type { SplitLayoutControls } from './use-split-working-set'
import type { SplitLayout } from './split-layout'

type ChatGridProps = ComponentProps<typeof ChatGrid>

export interface SplitGridBinding {
  split: SplitLayoutControls
  sessionForKey: (key: string) => string | null
  /** The route's chat closed with only standalone tabs left: the page leaves the route, which names no chat now. */
  onLeaveRoute?: () => void
  /** The last tab of the last pane closed: the page shows the empty workspace (use-empty-workspace.ts). */
  onEmptied?: () => void
  /** A close left its pane with only documents: the page moves to this chat without focusing its pane. */
  onAdoptRoute?: (sessionId: string, after: SplitLayout) => void
}

/** How the page hands the layout to the grid MultiChatGrid mounts, which only passes
 * ChatGrid's own props through. */
export const SplitGridContext = createContext<SplitGridBinding | null>(null)

interface PaneCorners { topRight: boolean; topLeft: boolean }

interface PaneFrameProps {
  paneKey: string
  active: boolean
  singlePane: boolean
  rect: Rect
  /** The corners of the window the pane's top row reaches: where the desktop shell's window controls (top right, see
   * touchesTopRight) or macOS window buttons (top left) sit. */
  corners: PaneCorners
  folded: boolean
  /** The pane mounts because its group switched to a tab it already held. */
  byTabSwitch: boolean
  onFocus: (paneKey: string) => void
  children: ReactNode
}

/** The attributes window-chrome.css finds a pane in a window corner by. */
const cornerAttrs = (corners: PaneCorners) => ({
  'data-pane-top-right': corners.topRight ? '' : undefined,
  'data-pane-top-left': corners.topLeft ? '' : undefined,
})

/** chat-grid.tsx's PaneFrame, placed by geometry instead of by CSS grid flow. Like it, a pane that mounts beside others
 *  is marked still for its whole life (data-pane-still, globals.css). */
function PaneFrame({ paneKey, active, singlePane, rect, corners, folded, byTabSwitch, onFocus, children }: PaneFrameProps) {
  // Latched at mount: how the pane arrived does not change while it is showing.
  const [arrival] = useState(byTabSwitch ? 'tab-switch' : undefined)
  const [still] = useState(!singlePane)
  return (
    <section
      data-pane-arrival={arrival}
      data-pane-still={still ? '' : undefined}
      data-testid={`pane-${paneKey}`}
      data-chat-grid-pane={paneKey}
      data-grid-active={String(active)}
      data-grid-motion="idle"
      data-chat-grid-folded={folded ? '' : undefined}
      {...cornerAttrs(corners)}
      hidden={folded}
      aria-current={!singlePane && active ? 'true' : undefined}
      onClick={() => onFocus(paneKey)}
      className={`absolute ${folded ? 'hidden' : 'flex'} min-h-0 min-w-0 origin-top-left overflow-hidden ${singlePane ? '' : `rounded-[var(--radius-lg)] ${active ? 'shadow-[var(--shadow-card)]' : 'shadow-none'}`}`}
      style={singlePane ? { inset: 0 } : { left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
    >
      {children}
    </section>
  )
}

function useBox(node: HTMLDivElement | null): { box: Rect; spacing: number; measured: boolean } {
  const [measured, setMeasured] = useState<{ width: number; height: number; spacing: number } | null>(null)
  useLayoutEffect(() => {
    if (!node) return
    const read = () => {
      const spacing = Number.parseFloat(getComputedStyle(node).getPropertyValue('--space-2')) || 0
      const { width, height } = node.getBoundingClientRect()
      setMeasured((current) => (
        current && current.width === width && current.height === height && current.spacing === spacing ? current : { width, height, spacing }
      ))
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  const width = measured?.width ?? 0
  const height = measured?.height ?? 0
  const box = useMemo(() => ({ left: 0, top: 0, width, height }), [height, width])
  // Any measurement counts, 0x0 included: jsdom measures everything at 0x0, and on desktop the
  // grid is never display:none (page.tsx keeps the thread column lg:flex).
  return { box, spacing: measured?.spacing ?? 0, measured: measured !== null }
}

/**
 * Whether a placed pane's top row reaches the grid's top-right corner. The desktop shell draws the window's controls
 * there, so that pane's bar leaves room for them (window-chrome.css). Outer panes sit flush with the grid's edges
 * (split-geometry.ts has no inset); a pane up to `spacing` in from them still counts, as an inset grid places its
 * corner pane there. A lone pane fills the grid.
 */
export function touchesTopRight(rect: Rect, box: Rect, spacing: number, singlePane: boolean): boolean {
  if (singlePane) return true
  const edge = 1.5
  const within = (offset: number) => offset >= -edge && offset <= spacing + edge
  return within(rect.top - box.top) && within(box.left + box.width - (rect.left + rect.width))
}

/** The same for the top-left corner, where the macOS window buttons are (window-chrome.css). */
export function touchesTopLeft(rect: Rect, box: Rect, spacing: number, singlePane: boolean): boolean {
  if (singlePane) return true
  const edge = 1.5
  const within = (offset: number) => offset >= -edge && offset <= spacing + edge
  return within(rect.top - box.top) && within(rect.left - box.left)
}

/** Which window corners a placed pane's top row reaches. A folded pane is hidden, so it holds neither. */
function paneCorners(placed: { rect: Rect; folded: boolean } | undefined, grid: { box: Rect; spacing: number }, singlePane: boolean): PaneCorners {
  const rect = placed?.rect ?? grid.box
  const shown = !(placed?.folded ?? false)
  return {
    topRight: shown && touchesTopRight(rect, grid.box, grid.spacing, singlePane),
    topLeft: shown && touchesTopLeft(rect, grid.box, grid.spacing, singlePane),
  }
}

interface DragOverride {
  splitId: string
  childIds: string[]
  sizes: number[]
}

/**
 * The split-layout counterpart of chat-grid.tsx ChatGrid, with the same props and the same pane
 * DOM contract (data-chat-grid-pane, data-grid-motion, the grid's test id), so MultiChatGrid,
 * the drop surface and the e2e suite drive it unchanged. Panes are siblings positioned from
 * split-geometry.ts: moving one through the tree changes its style, never its parent, so a
 * split or a resize never remounts a live chat.
 */
export function SplitChatGrid(props: ChatGridProps) {
  const binding = useContext(SplitGridContext)
  if (!binding) throw new Error('SplitChatGrid needs a SplitGridContext provider (routes/chat/page.tsx)')
  return (
    <PaneTabsProvider split={binding.split} onSelect={props.onFocus} onAdoptRoute={binding.onAdoptRoute} onLeaveRoute={binding.onLeaveRoute} onEmptied={binding.onEmptied}>
      <SplitLayoutGrid {...props} {...binding} />
    </PaneTabsProvider>
  )
}

/**
 * Focuses a pane by its key, as clicking it does: a chat's pane through the page's focus handler, any other pane
 * (a document, a new chat) by focusing its group, with the route moving to a chat the group holds under it.
 */
export function focusPaneByKey(split: SplitLayoutControls, key: string, onFocus: (sessionId: string) => void): void {
  if (isChatTabId(key)) return onFocus(key)
  // The key is the pane's tab when it was drawn; its strip may have just shown another one.
  split.focusPane(key)
  // A new chat or document shown over a chat makes that chat the route's, as the chat's own pane does.
  const chat = paneSessionForTab(split.layout, key)
  if (chat) onFocus(chat)
}

/**
 * The grid's props with the panes that have no chat handled here: a document-only pane's key is its
 * document's tab id and a new chat's is its own, neither a session, so the page's focus handler never
 * sees one. Focusing such a pane focuses its group, keeping the tab it shows; the route moves to a
 * chat the group holds under it, else stays on the last chat, and while it holds focus it is the active pane, which the page's focused chat is not. A
 * document pane is rendered here; a new chat's is a composer, which the page renders.
 */
function useChatlessPaneProps(props: ChatGridProps, split: SplitLayoutControls): Pick<ChatGridProps, 'focusedId' | 'onFocus' | 'renderPane'> {
  const renderDocPane = usePaneTabsDocPane()
  const focused = focusedGroup(split.layout)
  const focusedPaneKey = focused ? paneKeyOf(focused, split.layout.focusHistory) : null
  const { onFocus, renderPane } = props
  return {
    focusedId: focusedPaneKey && !isChatTabId(focusedPaneKey) ? focusedPaneKey : props.focusedId,
    onFocus: (key) => focusPaneByKey(split, key, onFocus),
    renderPane: (key, active) => (isDocTabId(key) ? renderDocPane(key) : renderPane(key, active)),
  }
}

/** The grid element, measured. */
function useGridNode() {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  return { ref: setNode, ...useBox(node) }
}

/** Geometry for the committed layout, and for the live sizes while a splitter is dragged. */
function useSplitGridGeometry(props: ChatGridProps & SplitGridBinding, box: Rect, spacing: number, drag: DragOverride | null) {
  const { sessionIds, sessionForKey, width, height, split } = props
  const input = useMemo(() => ({
    keys: sessionIds,
    sessionForKey,
    box,
    viewport: { width, height },
    metrics: { gap: spacing },
  }), [box, height, sessionForKey, sessionIds, spacing, width])
  const base = useMemo(() => splitGeometry({ ...input, layout: split.layout }), [input, split.layout])
  // A drag whose handle went away mid-gesture (a pane landed, folded, or the picker opened)
  // must not keep steering the grid: its handle can no longer end it.
  const live = drag && base.handles.some((handle) => handle.splitId === drag.splitId) ? drag : null
  const geometry = useMemo(() => (
    live ? splitGeometry({ ...input, layout: setVisibleSplitSizes(base.handleLayout, live.splitId, live.childIds, live.sizes) }) : base
  ), [base, input, live])
  return { base, geometry }
}

function SplitHandles({ handles, columns, split, setDrag }: {
  handles: SplitHandle[]
  columns: number
  split: SplitLayoutControls
  setDrag: (drag: DragOverride | null) => void
}) {
  return handles.map((handle) => (
    <SplitHandleBar
      key={`${handle.splitId}:${handle.index}`}
      handle={handle}
      onDrag={(sizes) => setDrag({ splitId: handle.splitId, childIds: handle.childIds, sizes })}
      onCommit={(sizes) => {
        setDrag(null)
        split.resize(columns, handle.splitId, handle.childIds, sizes)
      }}
      onCancel={() => setDrag(null)}
      onReset={() => {
        setDrag(null)
        split.equalize(columns, handle.splitId)
      }}
    />
  ))
}

/**
 * Each pane's React key: its pane key, except for a board's own tab. A pane with no chat is keyed by the tab it shows,
 * and that tab's id changes under it when it changes board (replaceDocTab), so it is keyed by its group instead: the
 * board is drawn on, and what is open in it stays open.
 */
function frameKeys(layout: SplitLayout): (paneKey: string) => string {
  const groups = groupIdsByPaneKey(layout)
  return (paneKey) => (isBoardTabId(paneKey) ? `board-pane:${groups.get(paneKey)}` : paneKey)
}

function SplitLayoutGrid(binding: ChatGridProps & SplitGridBinding) {
  const props = { ...binding, ...useChatlessPaneProps(binding, binding.split) }
  const { sessionIds, focusedId, onFocus, renderPane, split } = props
  const grid = useGridNode()
  const [drag, setDrag] = useState<DragOverride | null>(null)
  const { base, geometry } = useSplitGridGeometry(props, grid.box, grid.spacing, drag)
  const dragAlive = !drag || base.handles.some((handle) => handle.splitId === drag.splitId)
  useEffect(() => { if (!dragAlive) setDrag(null) }, [dragAlive])
  const singlePane = sessionIds.length <= 1
  const switchedIn = useTabSwitchedIn(split.layout)
  const paneFor = new Map(geometry.panes.map((pane) => [pane.key, pane]))
  const frameKey = frameKeys(split.layout)

  return (
    <div
      ref={grid.ref}
      data-testid="chat-grid"
      data-split-layout={split.layout.auto ? 'auto' : 'arranged'}
      data-columns={geometry.columns || undefined}
      data-rows={geometry.rows || undefined}
      data-single-pane={String(singlePane)}
      // Split panes are panels on the canvas (globals.css): nothing here may clip their rings and shadows.
      className={`relative min-h-0 flex-1 ${singlePane ? 'overflow-hidden' : ''}`}
    >
      {/* Split panes wait for the first measurement (a layout effect, so still before paint):
          mounted into a 0x0 box, a composer sizes its textarea to a zero-width wrap and keeps
          it. A lone pane fills the grid by CSS and mounts at once — the phone remounts the grid
          on every switch (MultiChatGrid's crossfade), and must never commit a frame without it. */}
      {(grid.measured || singlePane) && sessionIds.map((paneKey) => (
        <PaneFrame
          key={frameKey(paneKey)}
          paneKey={paneKey}
          active={paneKey === focusedId}
          singlePane={singlePane}
          rect={paneFor.get(paneKey)?.rect ?? grid.box}
          corners={paneCorners(paneFor.get(paneKey), grid, singlePane)}
          folded={paneFor.get(paneKey)?.folded ?? false}
          byTabSwitch={switchedIn.has(paneKey)}
          onFocus={onFocus}
        >
          {renderPane(paneKey, paneKey === focusedId)}
        </PaneFrame>
      ))}
      <SplitHandles handles={geometry.handles} columns={base.columns} split={split} setDrag={setDrag} />
    </div>
  )
}
