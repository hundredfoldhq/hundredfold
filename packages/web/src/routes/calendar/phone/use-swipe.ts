import { useRef } from "react"

const SWIPE_PX = 60

/** A sideways swipe steps; a scroll, which is mostly up and down, does not. */
export function useSwipe(step: (by: 1 | -1) => void) {
  const from = useRef<{ x: number; y: number } | null>(null)
  return {
    onTouchStart: (event: React.TouchEvent) => { from.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY } },
    onTouchEnd: (event: React.TouchEvent) => {
      if (!from.current) return
      const dx = event.changedTouches[0]!.clientX - from.current.x
      const dy = event.changedTouches[0]!.clientY - from.current.y
      from.current = null
      if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1)
    },
  }
}
