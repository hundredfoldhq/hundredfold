import { useLayoutEffect, useRef, useState } from "react"
import { useCalendarUi } from "../calendar-store"
import { openingTop, type DayModel } from "../model"
import { zoned } from "../time"

interface Input {
  days: DayModel[]
  now: number
  zone: string
  pxPerHour: number
  /** The calendar has not been read: where its first day begins is not known, only what time it is. */
  bare: boolean
}

/**
 * Opens the hours where the day starts, once: with today shown, now a third of the way down; else half an hour before the
 * first of the working hours and the first item, which has to wait for them to be read. After that nothing moves it, not new
 * data and not stepping a week. A block the rail asked to be shown is the one thing that does, and does it itself (`useFocused`).
 */
function useOpening(ref: React.RefObject<HTMLDivElement | null>, { days, now, zone, pxPerHour, bare }: Input) {
  const opened = useRef(false)
  const { focusBlock } = useCalendarUi()
  useLayoutEffect(() => {
    const area = ref.current
    if (opened.current || !area || days.length === 0) return
    const { minute, third } = openingTop(days, zoned(now, zone).minute)
    opened.current = !bare || third
    if (focusBlock) return
    const top = (minute / 60) * pxPerHour
    area.scrollTop = Math.max(0, third ? top - area.clientHeight / 3 : top)
  })
}

/**
 * The hours stay where they are on the screen when the rows above them come, go or open: the area begins lower, and is
 * scrolled by as much (rule 13).
 */
function useSteady(ref: React.RefObject<HTMLDivElement | null>) {
  const was = useRef<number | null>(null)
  useLayoutEffect(() => {
    const area = ref.current
    if (!area) return
    const keep = () => {
      const top = area.offsetTop
      if (was.current !== null && top !== was.current) area.scrollTop += top - was.current
      was.current = top
    }
    keep()
    // A row may open by itself, with nothing here drawn again.
    const above = area.previousElementSibling?.parentElement
    if (!above || typeof MutationObserver === "undefined") return
    const watch = new MutationObserver(keep)
    watch.observe(above, { childList: true, subtree: true })
    return () => watch.disconnect()
  })
}

export function useHoursScroll(input: Input): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useOpening(ref, input)
  useSteady(ref)
  return ref
}

/** What the hours tell the tab they are in (tab-scroll.tsx): once read, they are put back where they were left, but not in a
 *  calendar that was opened to show a block, for as long as it is there. */
export function useKeepsPlace(bare: boolean): { "data-scrollable"?: ""; "data-own-place"?: "" } {
  const { focusBlock } = useCalendarUi()
  const [asked] = useState(focusBlock !== undefined)
  return { ...(bare ? {} : { "data-scrollable": "" }), ...(asked ? { "data-own-place": "" } : {}) }
}
