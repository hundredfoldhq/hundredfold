import { useSyncExternalStore } from "react"
import { DAY_MIN } from "../time"
import { edgeScroll, hoursOf } from "./edge-scroll"

/* Desktop drag on the grid: move a block, pull its end, or place a Todo from the side list. The list and the
 * grid are different trees (sidebar and tab), so the columns are found in the document by their data
 * attributes, and the one drag lives here. */

export type DragKind = "move" | "resize" | "place"

export interface DragSpec {
  kind: DragKind
  /** The block moved or resized, or the Todo placed. */
  id: string
  todoId: string
  title: string
  /** Minutes the thing covers. */
  length: number
  /** Minutes from its start to where it was taken hold of; for a resize, its start minute. */
  grab: number
  /** Where a moved or resized block stands now, as a drop would name it: a drop back there writes nothing. */
  was?: DropTarget
}

export interface DropTarget { day: string; minute: number; length: number }

export interface DragState extends DragSpec {
  target: DropTarget | null
  x: number
  y: number
}

const LIFT_PX = 5
const STEP = 15

let state: DragState | null = null
let dropped = 0
const listeners = new Set<() => void>()

function set(next: DragState | null): void {
  state = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useCalendarDrag = (): DragState | null => useSyncExternalStore(subscribe, () => state)

/** True just after a drag, so the click that ends it opens nothing. */
export const justDragged = (): boolean => Date.now() - dropped < 250

const snap = (minute: number): number => Math.round(minute / STEP) * STEP

/** A day's column: where it is on screen, and the minutes its top and bottom stand for. */
export interface Column { day: string; top: number; height: number; from: number; to: number }

/** Under half a step from where it stands it has not moved, whatever minutes its times are on. */
const held = (minute: number, was: number | undefined): was is number => was !== undefined && Math.abs(minute - was) < STEP / 2

function endOfResize({ grab, was }: DragSpec, day: string, at: number): number {
  const now = was?.day === day ? was.minute + was.length : undefined
  return held(at, now) ? now : Math.min(DAY_MIN, Math.max(grab + STEP, snap(at)))
}

/** A block that runs past midnight may start as late as the last step; anything else stays inside its day. */
function startOfMove({ grab, length, was }: DragSpec, day: string, at: number): number {
  const now = was?.day === day ? was.minute : undefined
  if (held(at - grab, now)) return now
  const overnight = was !== undefined && was.minute + length > DAY_MIN
  return Math.min(DAY_MIN - (overnight ? STEP : length), Math.max(0, snap(at - grab)))
}

/** Where a pointer at `y` over a column would put the thing. */
export function targetIn(spec: DragSpec, { day, top, height, from, to }: Column, y: number): DropTarget {
  const at = from + ((y - top) / Math.max(1, height)) * (to - from)
  if (spec.kind === "resize") return { day, minute: spec.grab, length: endOfResize(spec, day, at) - spec.grab }
  return { day, minute: startOfMove(spec, day, at), length: spec.length }
}

/** A resize stays in the column it began in, however the pointer drifts; anything else goes where it points. */
function targetAt(spec: DragSpec, home: HTMLElement | null, x: number, y: number): DropTarget | null {
  const column = spec.kind === "resize" ? home : document.elementFromPoint?.(x, y)?.closest<HTMLElement>("[data-cal-column]")
  if (!column) return null
  const { calColumn, calFrom, calTo } = column.dataset
  const { top, height } = column.getBoundingClientRect()
  return targetIn(spec, { day: calColumn!, top, height, from: Number(calFrom), to: Number(calTo) }, y)
}

/** Attach to a pointerdown. The thing lifts after a little travel, so a plain click still opens it. */
export function startDrag(event: React.PointerEvent, spec: DragSpec, onDrop: (target: DropTarget) => void): void {
  if (event.button !== 0 || event.pointerType === "touch") return
  const { clientX: startX, clientY: startY } = event
  const home = event.currentTarget.closest<HTMLElement>("[data-cal-column]")
  const follow = (x: number, y: number) => set({ ...spec, x, y, target: targetAt(spec, home, x, y) })
  const edge = edgeScroll(() => { if (state) follow(state.x, state.y) })
  const onMove = (move: PointerEvent) => {
    const { clientX, clientY } = move
    if (!state && Math.hypot(clientX - startX, clientY - startY) < LIFT_PX) return
    move.preventDefault()
    follow(clientX, clientY)
    // Out past the hours there is no area under the pointer: they are still those of the column it was taken from.
    edge.at(hoursOf(document.elementFromPoint?.(clientX, clientY)) ?? hoursOf(home), clientY)
  }
  const finish = (commit: boolean) => {
    edge.stop()
    window.removeEventListener("pointermove", onMove)
    window.removeEventListener("pointerup", onUp)
    window.removeEventListener("pointercancel", onCancel)
    window.removeEventListener("keydown", onKey)
    if (!state) return
    const { target } = state
    set(null)
    dropped = Date.now()
    if (commit && target) onDrop(target)
  }
  const onUp = () => finish(true)
  const onCancel = () => finish(false)
  const onKey = (key: KeyboardEvent) => {
    if (key.key === "Escape") finish(false)
  }
  window.addEventListener("pointermove", onMove, { passive: false })
  window.addEventListener("pointerup", onUp)
  window.addEventListener("pointercancel", onCancel)
  window.addEventListener("keydown", onKey)
}
