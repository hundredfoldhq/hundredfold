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
import { AssignMenuItems, AssignSheet, OwnAssignSheet, type CardAssign } from "./assign-menu"
import { AssignPopover } from "./assign-popover"
import { ParentPopover } from "./parent-popover"
import { StatusPopover } from "./status-popover"
import type { AssignSlot } from "../assignee-circles"
import { canAssignFromBoard } from "./assign-triggers"
import { heldByNoCompanyEmployee, mayGive } from "../own-employees"
import { ProjectMenuItems, ProjectSheet, type CardProjects } from "./project-menu"
import { useCardCloseGate } from "../pickers/close-gate"
import type { CloseGateCounts } from "@/lib/legal-targets"
import { useViewer } from "../attribution"
import { DispatchLaterDialog, DispatchLaterItems, type CardDispatchLater } from "./dispatch-later-menu"

/* Right-click a board card for the actions the board has, without dragging it
 * or opening it: Open, Dispatch (the Todo page's own button, for a Todo that can
 * start), Dispatch later (a flyout of quick times and a picker, for a Todo in the backlog), Turn auto-dispatch on/off (for a Todo the board walk could start), View as board (its sub-Todos in a pop-up, when it has any), a move to
 * any column the card can legally go to, keep on Home, and, on a desktop, a move
 * between sprints. "Assign to" gives the Todo an employee or a person from a flyout of each (assign-menu.tsx), and on a phone both are
 * one sheet. Each assignee circle on a card or row opens its own picker directly, with no menu between (assign-popover.tsx), and so
 * does a sub-Todo card's parent chip (parent-popover.tsx) and a card's status circle (status-popover.tsx).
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
  /** The whole card menu, one slot's picker (from a circle), the parent picker (from the parent chip), the status picker (from the
   *  status circle), or the phone's assign or project sheet (from the card menu's "Assign to…" and "Move to project…"). */
  view: "card" | "slot" | "parent" | "status" | "sheet" | "projects"
  /** The circle's slot, for the slot view. */
  slot?: AssignSlot
  /** The circle or chip that opened a picker, which takes the focus back when the picker closes. */
  trigger?: HTMLElement
}

export interface BoardCardMenuOptions {
  /** The cards as the board shows them now (an optimistic move included), by column. */
  itemsByStatus: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>>
  enabled: boolean
  /** A member's menu on their own personal board: a card there offers Open, Start and the Employee choice, and a card anywhere else offers no menu. */
  ownOnly?: boolean
  /** The close gate's counts, where this surface holds the card's tree. Undefined = the menu reads the Todo's own when it opens. */
  closeGateOf: (id: string) => CloseGateCounts | undefined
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
  /** Put the Todo in one of its department's projects, or in none. Absent = no row. */
  projects?: CardProjects
}

/** The data attribute on each assignee circle that opens its picker; its value is the slot (assignee-circles.tsx). */
const ASSIGN_TRIGGER = "data-assign-trigger"
/** The data attribute on a sub-Todo card's parent chip, which opens the parent picker (card.tsx). */
const PARENT_TRIGGER = "data-parent-trigger"
/** The data attribute on a card's status circle, which opens the status picker (card-status.tsx). */
const STATUS_TRIGGER = "data-status-trigger"

/** A control inside a card that opens a picker of its own. */
type CardTrigger = { trigger: HTMLElement; view: "slot"; slot: AssignSlot } | { trigger: HTMLElement; view: "parent" | "status" }

type LatestOptions = React.RefObject<BoardCardMenuOptions>
type OpenMenu = (event: Event, card: HTMLElement | null, point: (card: HTMLElement) => MenuPoint, from?: CardTrigger) => boolean

/** Where the menu stays shut. The parent chip and the status circle are the operator's alone, as the Todo page's Parent and Status rows are. An assignee circle opens the assign choice only, and only where one can be made. A member's menu is for their own
 *  personal board alone (a card on a shared board keeps the browser's), and their circle opens the employee choice only, where one
 *  can be made: the person of a personal Todo is the board's owner. */
function menuRefused(options: BoardCardMenuOptions, item: WorkItemCompactWire, from?: CardTrigger): boolean {
  return from && from.view !== "slot" ? options.ownOnly === true : cardMenuRefused(options, item, from)
}

function cardMenuRefused(options: BoardCardMenuOptions, item: WorkItemCompactWire, circle?: { slot: AssignSlot }): boolean {
  if (circle && !(options.assign && canAssignFromBoard(item))) return true
  if (!options.ownOnly) return false
  if (item.personalBoard !== true) return true
  return circle !== undefined && !(circle.slot === "employee" && mayGive(options.assign?.employees ?? [], item, "member"))
}

/** Opens the menu on the card `card` is, where the board has menus and the Todo is one it shows. False = leave the event to the browser. */
function useOpenMenu(latest: LatestOptions, setTarget: React.Dispatch<React.SetStateAction<MenuTarget | null>>): OpenMenu {
  return useCallback((event, card, point, from) => {
    const { enabled, itemsByStatus, anchors = BOARD_ANCHORS } = latest.current
    if (!enabled || !card) return false
    const item = findCard(itemsByStatus, card.getAttribute(anchors.card) ?? "")
    // Anywhere but a card keeps the browser's own menu.
    if (!item) return false
    if (menuRefused(latest.current, item, from)) return false
    event.preventDefault()
    const slot = from?.view === "slot" ? from.slot : undefined
    setTarget((last) => ({ item, point: point(card), seq: (last?.seq ?? 0) + 1, view: from?.view ?? "card", slot, trigger: from?.trigger }))
    return true
  }, [latest, setTarget])
}

/** The parent picker at its fullest (search, "Move to top level", eight Todos, a note), and the gap under it. */
const PARENT_PICKER_ROOM = 410

/** The picker a press on `trigger` asks for. */
function triggerOf(trigger: HTMLElement): CardTrigger | null {
  if (trigger.hasAttribute(PARENT_TRIGGER)) return { trigger, view: "parent" }
  if (trigger.hasAttribute(STATUS_TRIGGER)) return { trigger, view: "status" }
  const slot = trigger.getAttribute(ASSIGN_TRIGGER)
  return slot === "employee" || slot === "person" ? { trigger, view: "slot", slot } : null
}

/** A press on one of a card's assignee circles, its status circle or its parent chip (buttons inside the card, so the card's own press to open the Todo
 *  skips them): that picker at the control, or on a phone as a sheet. Enter or Space on the focused control is a click with no pointer. */
function useCardTriggerClick(latest: LatestOptions, open: OpenMenu, lastClosed: React.RefObject<ClosedPicker | null>) {
  return useCallback((event: React.MouseEvent) => {
    const { card: cardAttr } = latest.current.anchors ?? BOARD_ANCHORS
    const trigger = (event.target as HTMLElement).closest<HTMLElement>(`[${ASSIGN_TRIGGER}], [${PARENT_TRIGGER}], [${STATUS_TRIGGER}]`)
    const from = trigger && triggerOf(trigger)
    if (!trigger || !from) return
    // A press on the control of the picker that is open closes it (the outside press does, as the press begins); the click that ends
    // that press must not open it again.
    const closed = lastClosed.current
    lastClosed.current = null
    if (event.detail > 0 && endsClosingPress(closed, trigger)) {
      event.stopPropagation()
      return
    }
    const card = trigger.closest<HTMLElement>(`[${cardAttr}]`)
    const keyboard = event.detail === 0
    const point = () => {
      // The popover is drawn 7px above its anchor and 6px left of it (picker-shell): a circle's anchor puts its edge just under the
      // circle, and the chip's lays it over the chip, as the Todo page's picker lies over its row. The parent list arrives after the
      // popover has measured itself, so a chip low in the window anchors it higher, with room for the whole list.
      const rect = trigger.getBoundingClientRect()
      const y = from.view === "parent" ? Math.min(rect.top + 7, Math.max(15, window.innerHeight - PARENT_PICKER_ROOM)) : rect.bottom + 11
      return { x: rect.left + 6, y, ...(keyboard ? { keyboard: true } : {}) }
    }
    if (open(event.nativeEvent, card, point, from)) event.stopPropagation()
  }, [latest, open, lastClosed])
}

/** The picker a press just closed, and when: the click that ends the same press reads it. */
interface ClosedPicker {
  trigger: HTMLElement
  at: number
}
/** A press and its click are further apart than this only for a long hold, which opens the picker again. */
const PRESS_REOPEN_MS = 500

/** Whether a click on `trigger` ends the press that has just closed that control's own picker. */
function endsClosingPress(closed: ClosedPicker | null, trigger: HTMLElement): boolean {
  return closed !== null && closed.trigger === trigger && performance.now() - closed.at < PRESS_REOPEN_MS
}

/** Closing the menu: from a circle's or the chip's picker focus goes back to it; from a card, to the card's title. */
function closeMenu(target: MenuTarget | null, latest: LatestOptions) {
  if (!target) return
  // Without `preventScroll`, the scroll that closes a picker is undone by the focus going back to its control.
  if (target.trigger?.isConnected) target.trigger.focus({ preventScroll: true })
  else if (target.point.keyboard) focusCardSoon(target.item.id, latest.current.scope, latest.current.anchors)
}

/** The two ways what is open goes away: dismissed, or after its picker moved the Todo. */
function useCloseMenu(target: MenuTarget | null, setTarget: React.Dispatch<React.SetStateAction<MenuTarget | null>>, latest: LatestOptions, lastClosed: React.RefObject<ClosedPicker | null>) {
  const close = () => {
    lastClosed.current = target?.trigger ? { trigger: target.trigger, at: performance.now() } : null
    setTarget(null)
    closeMenu(target, latest)
  }
  // A move takes the chip off the card (or the card off the board), so focus goes to the card's title, not the chip.
  const moved = () => {
    setTarget(null)
    if (target?.point.keyboard) focusCardSoon(target.item.id, latest.current.scope, latest.current.anchors)
  }
  return { close, moved }
}

/** `onContextMenu`, `onKeyDown` and `onClick` go on the element holding the cards; `menu` renders anywhere. */
export function useBoardCardMenu(options: BoardCardMenuOptions) {
  const [target, setTarget] = useState<MenuTarget | null>(null)
  const latest = useRef(options)
  latest.current = options
  const open = useOpenMenu(latest, setTarget)
  const lastClosed = useRef<ClosedPicker | null>(null)
  const onClick = useCardTriggerClick(latest, open, lastClosed)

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

  const { close, moved } = useCloseMenu(target, setTarget, latest, lastClosed)
  const onSheet = () => setTarget((last) => last && { ...last, view: "sheet" })
  const onProjectSheet = () => setTarget((last) => last && { ...last, view: "projects" })
  const pick = useDispatchLaterDialog(options)
  const menu = (
    <>
      {target && live ? <CardMenuHost key={target.seq} target={{ ...target, item: live }} options={options} onClose={close} onMoved={moved} onSheet={onSheet} onProjectSheet={onProjectSheet} onPickTime={pick.open} /> : null}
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

/** What the target's view shows: the card's menu, the picker of a circle's slot, or the phone's assign sheet. */
function CardMenuHost({ target, options, onClose, onMoved, onSheet, onProjectSheet, onPickTime }: { target: MenuTarget; options: BoardCardMenuOptions; onClose: () => void; onMoved: () => void; onSheet: () => void; onProjectSheet: () => void; onPickTime: (id: string) => void }) {
  const { item } = target
  const { assign } = options
  if (target.view === "sheet" && assign) return options.ownOnly ? <OwnAssignSheet item={item} assign={assign} onClose={onClose} /> : <AssignSheet item={item} assign={assign} onClose={onClose} />
  if (target.view === "projects") return <ProjectSheet item={item} projects={options.projects} onClose={onClose} />
  const picker = controlPicker({ target, options, onClose, onMoved })
  if (picker) return picker
  if (target.view === "slot" && assign && target.slot) return <AssignPopover item={item} slot={target.slot} assign={assign} point={target.point} onClose={onClose} />
  if (options.ownOnly) return <OwnMenu target={target} options={options} onClose={onClose} onSheet={onSheet} onProjectSheet={onProjectSheet} />
  return <BoardCardMenu target={target} options={options} onClose={onClose} onSheet={onSheet} onProjectSheet={onProjectSheet} onPickTime={onPickTime} />
}

/** The parent picker (from a card's parent chip) or the status picker (from its status circle); null for the other views. */
function controlPicker({ target, options, onClose, onMoved }: { target: MenuTarget; options: BoardCardMenuOptions; onClose: () => void; onMoved: () => void }) {
  const { item, point, view } = target
  const sheet = options.assign?.sheet === true
  if (view === "parent") return <ParentPopover item={item} sheet={sheet} point={point} onClose={onClose} onMoved={onMoved} />
  if (view !== "status") return null
  const move = (to: WorkItemStatusWire, moveOptions?: MoveOptions) => {
    options.onMove(item, to, moveOptions)
    onMoved()
  }
  return <StatusPopover item={item} sheet={sheet} point={point} onClose={onClose} onMove={move} />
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

function BoardCardMenu({ target, options, onClose, onSheet, onProjectSheet, onPickTime }: { target: MenuTarget; options: BoardCardMenuOptions; onClose: () => void; onSheet: () => void; onProjectSheet: () => void; onPickTime: (id: string) => void }) {
  const { item } = target
  const { sprints, onKeep, onOpen, onMove, onViewAsBoard, dispatch, assign } = options
  // The current column is where the card already is: only the others are moves.
  const gate = useCardCloseGate(item.id, options.closeGateOf(item.id))
  const moves = moveRows(item, gate).filter((row) => row.status !== item.status)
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
        <ProjectMenuItems item={item} projects={options.projects} onSheet={onProjectSheet} />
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

/** What a member finishes or puts back by hand from the card: a Todo in progress, in review or blocked (the gateway says when one is still running). */
const OWN_TAKEN_BACK: ReadonlySet<string> = new Set(["executing", "in_review", "blocked"])

/** Whether the card offers finishing or taking back: in progress, in review or blocked, and held by none of the company's employees. */
const canFinish = (item: WorkItemCompactWire, assign: BoardCardMenuOptions["assign"]): boolean =>
  OWN_TAKEN_BACK.has(item.status) && heldByNoCompanyEmployee(assign?.employees ?? [], item)

/** Mark done, and Back to To do except from review (sent back there by Start again). */
function FinishItems({ item, onMove }: { item: WorkItemCompactWire; onMove: BoardCardMenuOptions["onMove"] }) {
  return (
    <>
      <ContextMenuItem className={MENU_ITEM_CLASS} data-testid="board-card-mark-done" onSelect={() => onMove(item, "done")}>Mark done</ContextMenuItem>
      {item.status !== "in_review" && <ContextMenuItem className={MENU_ITEM_CLASS} data-testid="board-card-back-to-todo" onSelect={() => onMove(item, "backlog")}>Back to To do</ContextMenuItem>}
    </>
  )
}

/** Theirs to file while no company employee holds it, as the gateway's rule for editing it has it. */
function OwnProjectItems({ item, options, onSheet }: { item: WorkItemCompactWire; options: BoardCardMenuOptions; onSheet: () => void }) {
  if (!heldByNoCompanyEmployee(options.assign?.employees ?? [], item)) return null
  return <ProjectMenuItems item={item} projects={options.projects} onSheet={onSheet} />
}

/** A member's menu on their own personal board: Open, Start, Mark done, Back to To do, and the Employee choice, and only while the Todo is no company employee's. */
function OwnMenu({ target, options, onClose, onSheet, onProjectSheet }: { target: MenuTarget; options: BoardCardMenuOptions; onClose: () => void; onSheet: () => void; onProjectSheet: () => void }) {
  const { item } = target
  const { dispatch, assign } = options
  const give = !!assign && canAssignFromBoard(item) && mayGive(assign.employees, item, "member")
  return (
    <PointMenu point={target.point} onOpenChange={(open) => { if (!open) onClose() }}>
      <ContextMenuContent aria-label={`${item.id} actions`} className={MENU_CLASS} data-testid="board-card-menu">
        <ContextMenuLabel className={MENU_LABEL_CLASS}>{item.id}</ContextMenuLabel>
        <ContextMenuItem className={MENU_ITEM_CLASS} data-testid="board-card-open" onSelect={() => options.onOpen(item.id, item)}>
          Open
        </ContextMenuItem>
        {give && dispatch && <DispatchItem item={item} dispatch={dispatch} keyboard={target.point.keyboard === true} scope={options.scope} />}
        {canFinish(item, assign) && <FinishItems item={item} onMove={options.onMove} />}
        <OwnProjectItems item={item} options={options} onSheet={onProjectSheet} />
        {give && assign && (
          <>
            <ContextMenuSeparator />
            <AssignMenuItems item={item} assign={assign} onSheet={onSheet} ownOnly />
          </>
        )}
      </ContextMenuContent>
    </PointMenu>
  )
}

/** Dispatch, from the card's menu: the Todo page's button, shown only where it can be pressed or explained (cardDispatchRow). */
function DispatchItem({ item, dispatch, keyboard, scope }: { scope?: () => ParentNode | null; item: WorkItemCompactWire; dispatch: NonNullable<BoardCardMenuOptions["dispatch"]>; keyboard: boolean }) {
  const zone = useTimeZone()
  const row = cardDispatchRow(item, dispatch.pending.has(item.id), Date.now(), zone, useViewer())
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
