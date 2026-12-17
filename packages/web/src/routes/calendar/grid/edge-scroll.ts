/* A drag held at the top or the bottom of the hours scrolls them, and whatever is being dragged follows. */

/** How near an edge the pointer has to be, and the most the hours move in a frame. */
const EDGE_PX = 36
const FASTEST_PX = 14

/** The hours' scrolling area that an element is in. */
export const hoursOf = (element: Element | null | undefined): HTMLElement | null => element?.closest<HTMLElement>("[data-cal-hours]") ?? null

/** How far to scroll this frame for a pointer at `y`: further the nearer it is to an edge, and as far when it is past one. */
export function edgeStep({ top, bottom }: { top: number; bottom: number }, y: number): number {
  const into = y < top + EDGE_PX ? y - (top + EDGE_PX) : y > bottom - EDGE_PX ? y - (bottom - EDGE_PX) : 0
  return Math.sign(into) * Math.ceil(Math.min(1, Math.abs(into) / EDGE_PX) * FASTEST_PX)
}

export interface EdgeScroll {
  /** The pointer is here now. */
  at: (area: HTMLElement | null, y: number) => void
  stop: () => void
}

/** Scrolls for as long as the pointer stays at an edge, and says so after each step: the pointer has not moved, but what is under it has. */
export function edgeScroll(onScrolled: () => void): EdgeScroll {
  let area: HTMLElement | null = null
  let y = 0
  let frame = 0
  const step = () => {
    frame = 0
    if (!area) return
    const before = area.scrollTop
    area.scrollTop = before + edgeStep(area.getBoundingClientRect(), y)
    if (area.scrollTop === before) return
    onScrolled()
    frame = requestAnimationFrame(step)
  }
  return {
    at(next, pointer) {
      area = next
      y = pointer
      if (!frame && area && edgeStep(area.getBoundingClientRect(), y) !== 0) frame = requestAnimationFrame(step)
    },
    stop() {
      cancelAnimationFrame(frame)
      frame = 0
      area = null
    },
  }
}
