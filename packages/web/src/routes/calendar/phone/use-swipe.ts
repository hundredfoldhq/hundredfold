import { useRef } from "react"

export const SWIPE_PX = 60

/** Whether a finger's travel from where it went down is a sideways swipe: far enough, and mostly across. A scroll is mostly up and down. */
export const isSwipe = (dx: number, dy: number): boolean => Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5

/** A touch handler that answers only touches made inside the element it is on. React sends a touch from a sheet drawn from inside the element up through the portal to it, and that touch is the sheet's: it must neither move the element nor step it. */
export const ownTouch = (handler: (event: React.TouchEvent<HTMLElement>) => void) => (event: React.TouchEvent<HTMLElement>): void => {
  if (event.currentTarget.contains(event.target as Node)) handler(event)
}

/** A sideways swipe steps; a scroll, which is mostly up and down, does not. */
export function useSwipe(step: (by: 1 | -1) => void) {
  const from = useRef<{ x: number; y: number } | null>(null)
  return {
    onTouchStart: ownTouch((event) => { from.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY } }),
    onTouchEnd: ownTouch((event) => {
      if (!from.current) return
      const dx = event.changedTouches[0]!.clientX - from.current.x
      const dy = event.changedTouches[0]!.clientY - from.current.y
      from.current = null
      if (isSwipe(dx, dy)) step(dx < 0 ? 1 : -1)
    }),
  }
}
