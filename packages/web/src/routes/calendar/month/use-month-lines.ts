import { useLayoutEffect, useState } from "react"
import { MONTH_LINES } from "./month-model"

const LINE_PX = 22
/** The date, and the space above and below the lines. */
const REST_PX = 40
const MOST = 12

/** How many lines a day of the month has room for, by the height its weeks share. */
export function useMonthLines(ref: React.RefObject<HTMLElement | null>, weeks: number): number {
  const [lines, setLines] = useState(MONTH_LINES)
  useLayoutEffect(() => {
    const grid = ref.current
    if (!grid || typeof ResizeObserver === "undefined") return
    const read = () => {
      if (grid.clientHeight > 0) setLines(Math.min(MOST, Math.max(2, Math.floor((grid.clientHeight / weeks - REST_PX) / LINE_PX))))
    }
    read()
    const watch = new ResizeObserver(read)
    watch.observe(grid)
    return () => watch.disconnect()
  }, [ref, weeks])
  return lines
}
