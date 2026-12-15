import { useSyncExternalStore } from "react"
import { DAY_MIN } from "../time"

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

/** Where a pointer at `y` over a column would put the thing. */
export function targetIn(spec: DragSpec, { day, top, height, from, to }: Column, y: number): DropTarget {
  const at = from + ((y - top) / Math.max(1, height)) * (to - from)
  if (spec.kind === "resize") {
    const end = Math.min(DAY_MIN, Math.max(spec.grab + STEP, snap(at)))
    return { day, minute: spec.grab, length: end - spec.grab }
  }
  const minute = Math.min(DAY_MIN - spec.length, Math.max(0, snap(at - spec.grab)))
  return { day, minute, length: spec.length }
}

function targetAt(spec: DragSpec, x: number, y: number): DropTarget | null {
  const column = document.elementFromPoint?.(x, y)?.closest<HTMLElement>("[data-cal-column]")
  if (!column) return null
  const { calColumn, calFrom, calTo } = column.dataset
  const { top, height } = column.getBoundingClientRect()
  return targetIn(spec, { day: calColumn!, top, height, from: Number(calFrom), to: Number(calTo) }, y)
}

/** Attach to a pointerdown. The thing lifts after a little travel, so a plain click still opens it. */
export function startDrag(event: React.PointerEvent, spec: DragSpec, onDrop: (target: DropTarget) => void): void {
  if (event.button !== 0 || event.pointerType === "touch") return
  const { clientX: startX, clientY: startY } = event
  const onMove = (move: PointerEvent) => {
    if (!state && Math.hypot(move.clientX - startX, move.clientY - startY) < LIFT_PX) return
    move.preventDefault()
    set({ ...spec, x: move.clientX, y: move.clientY, target: targetAt(spec, move.clientX, move.clientY) })
  }
  const finish = (commit: boolean) => {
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
