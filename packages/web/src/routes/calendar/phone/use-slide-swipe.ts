import { useCallback, useEffect, useRef } from "react"
import { flushSync } from "react-dom"
import { EDGE_GUTTER_PX } from "@/components/edge-back/use-edge-back-gesture"
import { isSwipe, ownTouch } from "./use-swipe"
import { onSwipeItem } from "./use-swipe-complete"

/** How far a finger travels before it is a sideways drag or a scroll. Until then nothing moves, as in the chat rows. */
const AXIS_LOCK_PX = 8
/** The day leaves, the next one arrives, and a short swipe goes back, each in this long. */
const LEAVE_MS = 140
const ARRIVE_MS = 200
const SNAP_MS = 180
const EASE = "cubic-bezier(0.2, 0, 0, 1)"

const calm = (): boolean => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

interface Press {
  x: number
  y: number
  /** null until the finger has gone far enough to be a drag or a scroll; a scroll stays one. */
  axis: "x" | "y" | null
  /** Whether the layer follows this finger: not one that starts in the screen's edge, which is the back gesture's, nor a second one. */
  follows: boolean
}

/** What moves the layer: it leaves, the next day arrives, or it settles back. It is moved by the element's own style, not by state, so a drag draws no renders, and it is left with no style at rest. */
function useSlides(step: (by: 1 | -1) => void) {
  const layer = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** Finishes what is moving at once, for a finger that lands while it does. */
  const finish = useRef<(() => void) | null>(null)
  const stepRef = useRef(step)
  stepRef.current = step

  const rest = useCallback(() => {
    clearTimeout(timer.current)
    finish.current = null
    const element = layer.current
    if (element) Object.assign(element.style, { transition: "", transform: "" })
  }, [])
  useEffect(() => rest, [rest])

  const move = (element: HTMLElement, style: Partial<CSSStyleDeclaration>) => {
    Object.assign(element.style, style)
    void element.offsetWidth
  }
  /** The new day, drawn at once, then brought in from where `from` is. */
  const arrive = (element: HTMLElement, by: 1 | -1, from: Partial<CSSStyleDeclaration>, to: Partial<CSSStyleDeclaration>, ms: number) => {
    flushSync(() => stepRef.current(by))
    move(element, { transition: "none", ...from })
    move(element, { transition: `transform ${ms}ms ${EASE}`, ...to })
    finish.current = rest
    timer.current = setTimeout(rest, ms)
  }
  const commit = (element: HTMLElement, by: 1 | -1) => {
    // Reduced motion slides and fades nothing: the global rule for it cuts every transition to nothing, so a fade would only be one blank frame.
    if (calm()) return flushSync(() => stepRef.current(by))
    const width = element.clientWidth || window.innerWidth
    // A swipe left goes to the next day: this one leaves to the left and the next arrives from the right.
    const out = by === 1 ? -width : width
    move(element, { transition: `transform ${LEAVE_MS}ms ${EASE}`, transform: `translateX(${out}px)` })
    const land = () => {
      clearTimeout(timer.current)
      arrive(element, by, { transform: `translateX(${-out}px)` }, { transform: "translateX(0px)" }, ARRIVE_MS)
    }
    finish.current = land
    timer.current = setTimeout(land, LEAVE_MS)
  }
  const snapBack = (element: HTMLElement) => {
    move(element, { transition: `transform ${SNAP_MS}ms ${EASE}`, transform: "translateX(0px)" })
    finish.current = rest
    timer.current = setTimeout(rest, SNAP_MS)
  }
  return { layer, stepRef, finish, rest, commit, snapBack }
}

/**
 * A day pager's swipe, anywhere but on a card that takes its own (`use-swipe-complete.ts`): the layer follows the finger across, and on lifting either leaves the way it was going and the next day
 * arrives from the other side, or, for a short swipe, settles back. Whether a swipe steps is `isSwipe`, as it is everywhere else
 * on the phone's calendar. With reduced motion nothing moves: the day just changes.
 */
export function useSlideSwipe(step: (by: 1 | -1) => void) {
  const { layer, stepRef, finish, rest, commit, snapBack } = useSlides(step)
  const press = useRef<Press | null>(null)

  return {
    layer,
    handlers: {
      onTouchStart: ownTouch((event) => {
        // Whatever was still moving is over at once: the step it was bringing in is made, and its timer and style are cleared, or they would cut across this finger's drag.
        finish.current?.()
        rest()
        const touch = event.touches[0]!
        press.current = onSwipeItem(event) ? null : { x: touch.clientX, y: touch.clientY, axis: null, follows: event.touches.length === 1 && touch.clientX > EDGE_GUTTER_PX }
      }),
      onTouchMove: ownTouch((event) => {
        const now = press.current
        const element = layer.current
        if (!now || !now.follows || !element) return
        const dx = event.touches[0]!.clientX - now.x
        const dy = event.touches[0]!.clientY - now.y
        if (!now.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= AXIS_LOCK_PX) now.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y"
        // The axis locks with reduced motion too, so a scroll that drifts sideways still steps nothing when it lifts; only the layer stays put.
        if (now.axis !== "x" || calm()) return
        const width = element.clientWidth || window.innerWidth
        Object.assign(element.style, { transition: "none", transform: `translateX(${Math.max(-width, Math.min(width, dx))}px)` })
      }),
      onTouchEnd: ownTouch((event) => {
        const now = press.current
        press.current = null
        const element = layer.current
        if (!now) return
        const dx = event.changedTouches[0]!.clientX - now.x
        const dy = event.changedTouches[0]!.clientY - now.y
        const by = dx < 0 ? 1 : -1
        // A touch that was a scroll steps nothing, however far it drifted sideways after.
        if (now.axis === "y") return
        // One the layer did not follow (from the screen's edge, or a second finger) steps as it always did, with nothing to slide.
        if (!element || !now.follows) return isSwipe(dx, dy) ? stepRef.current(by) : undefined
        if (isSwipe(dx, dy)) commit(element, by)
        else if (element.style.transform) snapBack(element)
      }),
      onTouchCancel: ownTouch(() => {
        press.current = null
        if (layer.current?.style.transform) snapBack(layer.current)
      }),
    },
  }
}
