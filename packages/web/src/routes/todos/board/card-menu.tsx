import { useCallback, useEffect, useRef, useState } from "react"
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  PointMenu,
  type MenuPoint,
} from "@/components/ui/context-menu"
import { Layers } from "@/components/ui/icon"
import type { WorkItemCompactWire, WorkItemStatusWire } from "@/lib/api"
import { STATUS_LABEL } from "@/lib/todos"
import { MENU_ITEM_CLASS, MENU_LABEL_CLASS, SprintCardItems, type CardSprints } from "../sprints/sprint-card-menu"
import { StatusCircle } from "../state-glyph"
import { autoDispatchApplies, autoDispatchOff } from "../auto-dispatch-mark"
import { cardDispatchRow } from "./dispatch-row"
import { useTimeZone } from "@/hooks/use-time-zone"
import { preloadSubBoardDialog } from "./sub-board-dialog-lazy"
import { moveOptionsOf, moveRows, type MoveOptions } from "./move-menu"
import { AssignMenu, AssignMenuItems, AssignSheet, type CardAssign } from "./assign-menu"
import { canAssignFromBoard } from "./assign-triggers"
import { DispatchLaterDialog, DispatchLaterItems, type CardDispatchLater } from "./dispatch-later-menu"

/* Right-click a board card for the actions the board has, without dragging it
 * or opening it: Open, Dispatch (the Todo page's own button, for a Todo that can
 * start), Dispatch later (a flyout of quick times and a picker, for a Todo in the backlog), Turn auto-dispatch on/off (for a Todo the board walk could start), View as board (its sub-Todos in a pop-up, when it has any), a move to
 * any column the card can legally go to, keep on Home, and, on a desktop, a move
 * between sprints. "Assign to" gives the Todo an employee or a person from a flyout of each (assign-menu.tsx), and the assignee circle
 * on a card or row opens just those two, under the circle; on a phone both are one sheet.
 *
 * The moves are the "Move to…" menu's own rows (moveRows, off the same
 * legalTargets() map the drag, the pickers and the Needs-you menu read), and a
 * choice goes through the board's own move, so a gated move shows with its
 * reason and cannot be chosen, a Done over open sub-tasks says it also closes
 * them and sends the cascade (as the task page's status picker does), and a
 * refusal says why in the board's callout.
 * The menu is the one the tab right-click menus use (ui/context-menu).
 *
 * ONE menu for the whole board, opened at the pointer, rather than a context
 * menu wrapped around each card: a per-card wrapper re-rendered every card on
 * unrelated page state, which the board's render-cost budget forbids. */

/** The data attributes a card wears for this menu: `card` holds the Todo id on the element a right-click lands in, `open` the same id on its title, the one focus stop. */
export interface CardAnchors {
  card: string
  open: string
}
const BOARD_ANCHORS: CardAnchors = { card: "data-board-card", open: "data-board-card-open" }
/** A row of the Todo list (list/list-row.tsx): the same two anchors under their own names, so a list row is never taken for a board card. */
export const LIST_ROW_ANCHORS: CardAnchors = { card: "data-todo-row", open: "data-todo-row-open" }

const MENU_CLASS = "min-w-[220px] rounded-[var(--radius-xl)] p-1.5"

interface MenuTarget {
  item: WorkItemCompactWire
  point: MenuPoint
  /** Bumped per open: each one mounts a fresh menu, measured at its own
   *  point, rather than reusing the one still anchored where the last one was. */
  seq: number
  /** The whole card menu, only the two assign entries (from the circle), or the phone's assign sheet. */
  view: "card" | "assign" | "sheet"
  /** The circle that opened an assign menu, which takes the focus back when the keyboard opened it. */
  trigger?: HTMLElement
}

export interface BoardCardMenuOptions {
  /** The cards as the board shows them now (an optimistic move included), by column. */
  itemsByStatus: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>>
  enabled: boolean
  openChildrenOf: (id: string) => number
  onOpen: (id: string, item: WorkItemCompactWire) => void
  /** The element holding this board's cards, where a card is looked up to put focus back on it. Absent = the page. */
  scope?: () => ParentNode | null
  /** The data attributes that mark a card and its one focus stop. Absent = the board's own (`data-board-card`, `data-board-card-open`);
   *  the task page's sub-task rows carry their own, so a row takes no card styling and no board drag or scroll reads it. */
  anchors?: CardAnchors
  /** Opens the card's sub-Todos as a board. Absent = no row. */
  onViewAsBoard?: (id: string) => void
  /** Sub-Todos at any level, from the board's roll-up (0 until it lands): the row is only offered for a Todo that has some. */
  subTodosOf?: (id: string) => number
  onMove: (item: WorkItemCompactWire, to: WorkItemStatusWire, options?: MoveOptions) => void
  onKeep?: (vars: { id: string; kept: boolean }) => void
  /** Dispatch the Todo, as the Todo page's button does. Absent = no Dispatch row. `pending` lists the Todos being dispatched. */
  dispatch?: { run: (id: string, opts?: { refocus?: boolean; scope?: () => ParentNode | null }) => void; pending: ReadonlySet<string> }
  /** Schedule the Todo's dispatch for a later time, as the Todo page's Dispatch later does. Absent = no row. */
  dispatchLater?: CardDispatchLater
  /** Turn the Todo's auto-dispatch on or off (one row that reads its current state). Absent = no row. */
  autoDispatch?: (vars: { id: string; autoStart: boolean }) => void
  /** Sprints to offer, when the board has them in reach (not on a phone). */
  sprints?: CardSprints
  /** Assign the Todo to an employee or a person. Absent = no Assign to rows and no menu from the assignee circle. */
  assign?: CardAssign
}

/** The data attribute on the assignee circle that opens the assign menu (assignee-circles.tsx). */
const ASSIGN_TRIGGER = "data-assign-trigger"

type LatestOptions = React.RefObject<BoardCardMenuOptions>
type OpenMenu = (event: Event, card: HTMLElement | null, point: (card: HTMLElement) => MenuPoint, assign?: { trigger: HTMLElement }) => boolean

/** What a menu opened on a Todo shows: the card's own menu, or, from the assignee circle, the two assign entries (a sheet on a phone). */
function viewOf(assign: { trigger: HTMLElement } | undefined, options: CardAssign | undefined): MenuTarget["view"] {
  if (!assign) return "card"
  return options?.sheet ? "sheet" : "assign"
}

/** Opens the menu on the card `card` is, where the board has menus and the Todo is one it shows. False = leave the event to the browser. */
function useOpenMenu(latest: LatestOptions, setTarget: React.Dispatch<React.SetStateAction<MenuTarget | null>>): OpenMenu {
  return useCallback((event, card, point, assign) => {
    const { enabled, itemsByStatus, anchors = BOARD_ANCHORS, assign: assignOptions } = latest.current
    if (!enabled || !card) return false
    const item = findCard(itemsByStatus, card.getAttribute(anchors.card) ?? "")
    // Anywhere but a card keeps the browser's own menu.
    if (!item) return false
    // The circle opens the assign choice only, and only where one can be made.
    if (assign && !(assignOptions && canAssignFromBoard(item))) return false
    event.preventDefault()
    const view = viewOf(assign, assignOptions)
    setTarget((last) => ({ item, point: point(card), seq: (last?.seq ?? 0) + 1, view, trigger: assign?.trigger }))
    return true
  }, [latest, setTarget])
}

/** A press on a card's assignee circle (a button inside the card, so the card's own press to open the Todo skips it): the two
 *  assign entries under the circle, or on a phone the sheet. A keyboard press (Enter or Space on the focused circle has no
 *  pointer, `detail` 0) puts focus on the first entry. */
function useAssignCircleClick(latest: LatestOptions, open: OpenMenu) {
  return useCallback((event: React.MouseEvent) => {
    const { card: cardAttr } = latest.current.anchors ?? BOARD_ANCHORS
    const trigger = (event.target as HTMLElement).closest<HTMLElement>(`[${ASSIGN_TRIGGER}]`)
    if (!trigger) return
    const card = trigger.closest<HTMLElement>(`[${cardAttr}]`)
    const keyboard = event.detail === 0
    const point = () => {
      const rect = trigger.getBoundingClientRect()
      return { x: rect.left, y: rect.bottom + 4, ...(keyboard ? { keyboard: true } : {}) }
    }
    if (open(event.nativeEvent, card, point, { trigger })) event.stopPropagation()
  }, [latest, open])
}

/** Closing the menu: from the assign circle focus goes back to the circle; from a card, to the card's title. */
function closeMenu(target: MenuTarget | null, latest: LatestOptions) {
  if (!target) return
  if (target.view !== "card" && target.trigger?.isConnected) {
    if (target.point.keyboard || target.view === "sheet") target.trigger.focus()
  } else if (target.point.keyboard) focusCardSoon(target.item.id, latest.current.scope, latest.current.anchors)
}

/** `onContextMenu`, `onKeyDown` and `onClick` go on the element holding the cards; `menu` renders anywhere. */
export function useBoardCardMenu(options: BoardCardMenuOptions) {
  const [target, setTarget] = useState<MenuTarget | null>(null)
  const latest = useRef(options)
  latest.current = options
  const open = useOpenMenu(latest, setTarget)
  const onClick = useAssignCircleClick(latest, open)

  const onContextMenu = useCallback((event: React.MouseEvent) => {
    const { card: cardAttr } = latest.current.anchors ?? BOARD_ANCHORS
    const card = (event.target as HTMLElement).closest<HTMLElement>(`[${cardAttr}]`)
    open(event.nativeEvent, card, () => ({ x: event.clientX, y: event.clientY }))
  }, [open])

  // Shift+F10 and the Menu key, on a focused card: the menu opens under the card, with its first row focused.
  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (!(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return
    // From the card's own title, the one focus stop the card is: not from the pin or the move menu inside it.
    const { card: cardAttr, open: openAttr } = latest.current.anchors ?? BOARD_ANCHORS
    const card = event.target instanceof HTMLElement && event.target.matches(`[${openAttr}]`) ? event.target.closest<HTMLElement>(`[${cardAttr}]`) : null
    open(event.nativeEvent, card, (el) => {
      const rect = el.getBoundingClientRect()
      return { x: rect.left + Math.min(rect.width / 2, 24), y: rect.bottom, keyboard: true }
    })
  }, [open])

  // The card as the board has it now: a move still in flight, or one refused and put back, changes it under the open menu.
  const live = target ? findCard(options.itemsByStatus, target.item.id) : undefined
  // A card the board no longer shows (filtered out, moved off it) has nothing left to act on.
  useEffect(() => {
    if (target && !live) setTarget(null)
  }, [target, live])

  const close = () => {
    setTarget(null)
    closeMenu(target, latest)
  }
  const onSheet = () => setTarget((last) => last && { ...last, view: "sheet" })
  const pick = useDispatchLaterDialog(options)
  const menu = (
    <>
      {target && live ? <CardMenuHost key={target.seq} target={{ ...target, item: live }} options={options} onClose={close} onSheet={onSheet} onPickTime={pick.open} /> : null}
      {pick.dialog}
    </>
  )
  return { onContextMenu, onKeyDown, onClick, menu }
}

/** The Dispatch later picker's dialog: a surface of its own, opened as the menu closes (not a view the menu swaps to), so the menu's
 *  close takes nothing down with it and the dialog keeps its own place and focus. */
function useDispatchLaterDialog({ itemsByStatus, dispatchLater }: BoardCardMenuOptions) {
  const [pickFor, setPickFor] = useState<string | null>(null)
  const item = pickFor ? findCard(itemsByStatus, pickFor) : undefined
  const dialog = item && dispatchLater ? <DispatchLaterDialog item={item} dispatchLater={dispatchLater} onClose={() => setPickFor(null)} /> : null
  return { open: setPickFor, dialog }
}

/** A menu opened from the circle by the keyboard (a click with no pointer) leaves focus on the menu's list, where Right and Enter do
 *  nothing: put it on the first entry, once the menu has loaded and drawn it. */
function useFocusFirstAssignEntry(wanted: boolean) {
  useEffect(() => {
    if (!wanted) return
    let frame = 0
    let tries = 0
    const focus = () => {
      const entry = document.querySelector<HTMLElement>('[data-testid="assign-employee"]')
      if (entry) entry.focus()
      else if (tries++ < 30) frame = requestAnimationFrame(focus)
    }
    frame = requestAnimationFrame(focus)
    return () => cancelAnimationFrame(frame)
  }, [wanted])
}

/** The menu for the target's view: the card's, the assign entries under a circle, or the phone's sheet. */
function CardMenuHost({ target, options, onClose, onSheet, onPickTime }: { target: MenuTarget; options: BoardCardMenuOptions; onClose: () => void; onSheet: () => void; onPickTime: (id: string) => void }) {
  const { item } = target
  const { assign } = options
  useFocusFirstAssignEntry(target.view === "assign" && target.point.keyboard === true)
  if (target.view === "sheet" && assign) return <AssignSheet item={item} assign={assign} onClose={onClose} />
  if (target.view === "assign" && assign) {
    return (
      <PointMenu point={target.point} onOpenChange={(open) => { if (!open) onClose() }}>
        <AssignMenu item={item} assign={assign} label={`Assign ${item.id}`} />
      </PointMenu>
    )
  }
  return <BoardCardMenu target={target} options={options} onClose={onClose} onSheet={onSheet} onPickTime={onPickTime} />
}

/** The menu was opened from a card by the keyboard: focus goes back to that card's title, which a move has by now put in
 *  another column. (A pointer open leaves focus where it was.) A dispatch is not optimistic, so its card changes column
 *  when the board next reads, and the dispatch asks for the focus again then. */
export function focusCardSoon(id: string, scope?: () => ParentNode | null, anchors: CardAnchors = BOARD_ANCHORS) {
  // Looked up in the board that has the card, not the page: the same Todo can be on two boards at once (a pop-up's flat
  // board under another pop-up), and the first copy in the document is not always the one the person came from.
  window.setTimeout(() => (scope?.() ?? document).querySelector<HTMLElement>(`[${anchors.open}="${CSS.escape(id)}"]`)?.focus(), 0)
}

function findCard(itemsByStatus: BoardCardMenuOptions["itemsByStatus"], id: string): WorkItemCompactWire | undefined {
  for (const items of Object.values(itemsByStatus)) {
    const found = items?.find((candidate) => candidate.id === id)
    if (found) return found
  }
  return undefined
}

function ViewAsBoardRow({ onSelect }: { onSelect: () => void }) {
  // The pop-up is a chunk of its own: fetch it while the menu is open, so the press that chooses the row finds it loaded.
  useEffect(preloadSubBoardDialog, [])
  return (
    <ContextMenuItem className={MENU_ITEM_CLASS} data-testid="board-card-view-board" onSelect={onSelect}>
      <Layers size={14} aria-hidden />
      View as board
    </ContextMenuItem>
  )
}

function BoardCardMenu({ target, options, onClose, onSheet, onPickTime }: { target: MenuTarget; options: BoardCardMenuOptions; onClose: () => void; onSheet: () => void; onPickTime: (id: string) => void }) {
  const { item } = target
  const { sprints, onKeep, onOpen, onMove, onViewAsBoard, dispatch, assign } = options
  // The current column is where the card already is: only the others are moves.
  const moves = moveRows(item, options.openChildrenOf(item.id)).filter((row) => row.status !== item.status)
  return (
    <PointMenu point={target.point} onOpenChange={(open) => { if (!open) onClose() }}>
      <ContextMenuContent aria-label={`${item.id} actions`} className={MENU_CLASS} data-testid="board-card-menu">
        <ContextMenuLabel className={MENU_LABEL_CLASS}>{item.id}</ContextMenuLabel>
        <ContextMenuItem className={MENU_ITEM_CLASS} data-testid="board-card-open" onSelect={() => onOpen(item.id, item)}>
          Open
        </ContextMenuItem>
        {dispatch && <DispatchItem item={item} dispatch={dispatch} keyboard={target.point.keyboard === true} scope={options.scope} />}
        {options.dispatchLater && <DispatchLaterItems item={item} dispatchLater={options.dispatchLater} onPick={() => onPickTime(item.id)} />}
        <AutoDispatchItem item={item} onToggle={options.autoDispatch} />
        {onViewAsBoard && (options.subTodosOf?.(item.id) ?? 0) > 0 && <ViewAsBoardRow onSelect={() => onViewAsBoard(item.id)} />}
        <KeepItem item={item} onKeep={onKeep} />
        {assign && canAssignFromBoard(item) && (
          <>
            <ContextMenuSeparator />
            <AssignMenuItems item={item} assign={assign} onSheet={onSheet} />
          </>
        )}
        <MoveItems item={item} moves={moves} onMove={onMove} />
        {sprints && (
          <>
            <ContextMenuSeparator />
            <SprintCardItems item={item} sprints={sprints.sprints} onMove={(sprint) => sprints.move(item, sprint)} />
          </>
        )}
      </ContextMenuContent>
    </PointMenu>
  )
}

/** Keep on Home, or take it off, from the card's menu. */
function KeepItem({ item, onKeep }: { item: WorkItemCompactWire; onKeep: BoardCardMenuOptions["onKeep"] }) {
  if (!onKeep) return null
  return (
    <ContextMenuItem className={MENU_ITEM_CLASS} data-testid="board-card-keep" onSelect={() => onKeep({ id: item.id, kept: item.kept !== true })}>
      {item.kept === true ? "Remove from Home" : "Keep on Home"}
    </ContextMenuItem>
  )
}

/** Dispatch, from the card's menu: the Todo page's button, shown only where it can be pressed or explained (cardDispatchRow). */
function DispatchItem({ item, dispatch, keyboard, scope }: { scope?: () => ParentNode | null; item: WorkItemCompactWire; dispatch: NonNullable<BoardCardMenuOptions["dispatch"]>; keyboard: boolean }) {
  const zone = useTimeZone()
  const row = cardDispatchRow(item, dispatch.pending.has(item.id), Date.now(), zone)
  if (!row) return null
  return (
    <ContextMenuItem
      className={`${MENU_ITEM_CLASS} ${row.reason ? "items-start py-2" : ""}`}
      disabled={row.disabled}
      data-testid="board-card-dispatch"
      title={row.reason}
      onSelect={() => dispatch.run(item.id, { refocus: keyboard, scope })}
    >
      <span className="flex flex-col items-start">
        {row.label ?? "Dispatch"}
        {row.reason && <span className="text-[11px] font-normal text-[var(--text-tertiary)]">{row.reason}</span>}
      </span>
    </ContextMenuItem>
  )
}

/** Auto-dispatch on or off, from the card's or the list row's menu: one row that reads the Todo's state, shown only for a
 *  Todo the board walk could start (auto-dispatch-mark.tsx). */
function AutoDispatchItem({ item, onToggle }: { item: WorkItemCompactWire; onToggle: BoardCardMenuOptions["autoDispatch"] }) {
  if (!onToggle || !autoDispatchApplies(item)) return null
  const off = autoDispatchOff(item)
  return (
    <ContextMenuItem className={MENU_ITEM_CLASS} data-testid="board-card-auto-dispatch" onSelect={() => onToggle({ id: item.id, autoStart: off })}>
      {off ? "Turn auto-dispatch on" : "Turn auto-dispatch off"}
    </ContextMenuItem>
  )
}

/** The card's moves: a row for each column it can go to, with the reason one is gated. */
function MoveItems({ item, moves, onMove }: { item: WorkItemCompactWire; moves: ReturnType<typeof moveRows>; onMove: BoardCardMenuOptions["onMove"] }) {
  if (moves.length === 0) return null
  return (
    <>
      <ContextMenuSeparator />
      {moves.map((row) => (
        <ContextMenuItem
          key={row.status}
          className={`${MENU_ITEM_CLASS} items-start py-2`}
          disabled={row.disabled}
          data-testid={`board-card-move-${row.status}`}
          onSelect={() => onMove(item, row.status, moveOptionsOf(row))}
        >
          <StatusCircle status={row.status} size={18} decorative />
          <span className="flex flex-col items-start">
            Move to {STATUS_LABEL[row.status]}
            {row.reason && <span className="text-[11px] font-normal text-[var(--text-tertiary)]">{row.reason}</span>}
          </span>
        </ContextMenuItem>
      ))}
    </>
  )
}
