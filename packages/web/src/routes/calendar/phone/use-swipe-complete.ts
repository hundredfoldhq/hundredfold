import { useCallback, useEffect, useRef, useState } from "react"
import { EDGE_GUTTER_PX } from "@/components/edge-back/use-edge-back-gesture"
import { isSwipe, ownTouch } from "./use-swipe"

/* A card swiped sideways, either way, and let go far enough is marked done. It takes more of a swipe than stepping a day does:
 * a day stepped by mistake is stepped back, and this writes. A scroll is left alone, and a drag taken back marks nothing. */

/** How far a finger travels before it is a sideways drag or a scroll. Until then the card does not move. */
const AXIS_LOCK_PX = 8
/** The share of the card's width to cross, held between the least and the most so a narrow card is no hair trigger and a wide one is within a thumb. */
const DONE_SHARE = 0.4
const DONE_MIN_PX = 96
const DONE_MAX_PX = 144
/** The card goes back in this long. */
const BACK_MS = 160
const MARK = "data-swipe-complete"

export const doneAfter = (width: number): number => Math.min(DONE_MAX_PX, Math.max(DONE_MIN_PX, width * DONE_SHARE))

/** Whether letting go here marks the card done. */
export const marksDone = (dx: number, dy: number, width: number): boolean => isSwipe(dx, dy) && Math.abs(dx) >= doneAfter(width)

/** A card takes one finger, and not one in the screen's edge, which is the back gesture's. */
const takes = (event: React.TouchEvent): boolean => event.touches.length === 1 && event.touches[0]!.clientX > EDGE_GUTTER_PX

/** Whether this touch is a card's to swipe, so that what lies under it (the phone's day) leaves it alone. */
export const onSwipeItem = (event: React.TouchEvent): boolean => takes(event) && (event.target as Element).closest(`[${MARK}]`) !== null

export interface SwipeDrag {
  /** The way the finger went from where it went down. */
  way: "left" | "right"
  /** Letting go now marks it done. */
  armed: boolean
}

interface Press { x: number; y: number; axis: "x" | "y" | null }

/** The card's movement, set on its own style so that a drag draws no renders; only what shows behind it is state. */
function useCardMove(enabled: boolean) {
  const [drag, setDrag] = useState<SwipeDrag | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const moved = useRef<HTMLElement | null>(null)
  const rest = useCallback(() => {
    clearTimeout(timer.current)
    if (moved.current) Object.assign(moved.current.style, { transition: "", transform: "" })
    moved.current = null
    setDrag(null)
  }, [])
  useEffect(() => () => clearTimeout(timer.current), [])
  // A card that stops being one to swipe while it is moved (done from elsewhere) goes back at once: no touch of it will.
  useEffect(() => { if (!enabled) rest() }, [enabled, rest])

  const follow = useCallback((card: HTMLElement, dx: number, dy: number) => {
    clearTimeout(timer.current)
    const width = card.offsetWidth
    moved.current = card
    Object.assign(card.style, { transition: "none", transform: `translateX(${dx}px)` })
    const next: SwipeDrag = { way: dx < 0 ? "left" : "right", armed: marksDone(dx, dy, width) }
    setDrag((now) => (now?.way === next.way && now.armed === next.armed ? now : next))
  }, [])
  const back = useCallback((card: HTMLElement) => {
    if (!card.style.transform) return
    clearTimeout(timer.current)
    Object.assign(card.style, { transition: `transform ${BACK_MS}ms ease`, transform: "translateX(0px)" })
    timer.current = setTimeout(rest, BACK_MS)
  }, [rest])
  return { drag, follow, back }
}

/** A drag ends in a click on the card it moved, which must not open it. A key's click (`detail` 0) is never that. */
function useDragClick() {
  const dragged = useRef(false)
  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (!dragged.current || event.detail === 0) return
    dragged.current = false
    event.preventDefault()
    event.stopPropagation()
  }, [])
  return { dragged, onClickCapture }
}

/** Where the finger has got to, once it is known to be going sideways. */
function sideways(press: Press | null, touch: { clientX: number; clientY: number }): { dx: number; dy: number } | null {
  if (!press) return null
  const dx = touch.clientX - press.x
  const dy = touch.clientY - press.y
  if (!press.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= AXIS_LOCK_PX) press.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y"
  return press.axis === "x" ? { dx, dy } : null
}

/** Calls `landed` when another finger comes down anywhere, on the card or off it, until the function returned is called: a
 *  pinch or a second hand is not a swipe. Set up while the first finger's own touch is on its way, which it therefore never hears. */
function useOtherFingers() {
  const watching = useRef<AbortController | null>(null)
  const stop = useCallback(() => watching.current?.abort(), [])
  const watch = useCallback((landed: () => void) => {
    stop()
    watching.current = new AbortController()
    document.addEventListener("touchstart", landed, { capture: true, passive: true, signal: watching.current.signal })
  }, [stop])
  useEffect(() => stop, [stop])
  return { watch, stop }
}

/** The touch handlers of a card that can be swiped done, and what to draw behind it. With `enabled` false there are none. */
export function useSwipeComplete(enabled: boolean, done: { run: () => void; pending: boolean }) {
  const press = useRef<Press | null>(null)
  const { drag, follow, back } = useCardMove(enabled)
  const { dragged, onClickCapture } = useDragClick()
  const others = useOtherFingers()
  if (!enabled) return { drag: null, props: {} }

  const end = (card: HTMLElement) => {
    others.stop()
    press.current = null
    back(card)
  }
  const props = {
    [MARK]: "",
    "data-swiping": drag ? "" : undefined,
    "data-completing": done.pending ? "" : undefined,
    onClickCapture,
    onTouchStart: ownTouch((event) => {
      dragged.current = false
      const card = event.currentTarget
      if (!takes(event) || done.pending) return end(card)
      press.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY, axis: null }
      others.watch(() => end(card))
    }),
    onTouchMove: ownTouch((event) => {
      const to = sideways(press.current, event.touches[0]!)
      if (!to) return
      dragged.current = true
      follow(event.currentTarget, to.dx, to.dy)
    }),
    onTouchEnd: ownTouch((event) => {
      const to = sideways(press.current, event.changedTouches[0]!)
      const card = event.currentTarget
      end(card)
      if (to && marksDone(to.dx, to.dy, card.offsetWidth)) done.run()
    }),
    onTouchCancel: ownTouch((event) => end(event.currentTarget)),
  }
  return { drag, props }
}
