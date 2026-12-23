import { useLayoutEffect, useRef, useState } from "react"

/** How close to the bottom still counts as there: only the rounding a zoomed page leaves. */
const BOTTOM_SLACK_PX = 4

/** The first row in view, and how far below the top of the box it sits. */
interface Held {
  row: string
  offset: number
}

function firstInView(box: HTMLElement): Held | null {
  for (const row of box.querySelectorAll<HTMLElement>("[data-row]")) {
    if (row.offsetTop + row.offsetHeight > box.scrollTop) return { row: row.dataset.row ?? "", offset: row.offsetTop - box.scrollTop }
  }
  return null
}

/**
 * A list that grows at the bottom: it stays there while the reader is there, and otherwise keeps the rows they
 * are reading where they are, even as old ones are dropped from above. The box must be positioned, and each
 * row carry `data-row`.
 */
export function useFollowScroll(rows: unknown, visible: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const held = useRef<Held | null>(null)
  const [following, setFollowing] = useState(true)

  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    if (following) {
      box.scrollTop = box.scrollHeight
      return
    }
    const kept = held.current
    const row = kept && box.querySelector<HTMLElement>(`[data-row="${kept.row}"]`)
    if (row) box.scrollTop = row.offsetTop - kept.offset
  }, [rows, following, visible])

  const onScroll = () => {
    const box = ref.current
    if (!box) return
    setFollowing(box.scrollHeight - box.scrollTop - box.clientHeight <= BOTTOM_SLACK_PX)
    held.current = firstInView(box)
  }

  return { ref, following, onScroll, follow: () => setFollowing(true) }
}
