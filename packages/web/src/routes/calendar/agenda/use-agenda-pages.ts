import { useCallback, useMemo, useState } from "react"
import { useQueries } from "@tanstack/react-query"
import type { CalendarWire } from "@/lib/calendar-api"
import { calendarRead, ON_SCREEN } from "../use-calendar"
import { joinPages } from "./join-pages"
import { pageBounds, pageCount, pagesFor } from "./pages"

const same = (was: readonly CalendarWire[], now: readonly CalendarWire[]) => was.length === now.length && was.every((page, index) => page === now[index])

/** The pages read, joined; joined again only when one of them came back different. */
function useJoined(loaded: CalendarWire[]) {
  const [pages, setPages] = useState(loaded)
  // Set while drawing, so that what is drawn is never a page behind.
  if (!same(pages, loaded)) setPages(loaded)
  return useMemo(() => (pages.length > 0 ? joinPages(pages) : undefined), [pages])
}

/**
 * The calendar from today onwards, a page at a time. The first page is Day's and Week's read, and the only one read again
 * on the five-minute timer; the others are read again when the calendar changes, as every read is (`refreshCalendar`), and only
 * while something is looking at them. The list asks for the next page as it nears the last it has.
 */
export function useAgendaPages(owner: string | undefined, today: string) {
  const [wanted, setWanted] = useState(1)
  const total = pageCount(today)
  const count = Math.min(wanted, total)
  const reads = useQueries({
    queries: Array.from({ length: count }, (_, index) => ({
      ...calendarRead(owner, pageBounds(today, index)!), ...ON_SCREEN, ...(index === 0 ? {} : { refetchInterval: false as const }),
    })),
  })
  const loaded: CalendarWire[] = []
  for (const read of reads) {
    if (!read.data) break
    loaded.push(read.data)
  }
  const data = useJoined(loaded)
  // The first page that has not come, which is the one the list is waiting for.
  const next = reads[loaded.length]
  return {
    first: reads[0]!,
    data,
    /** The last day the joined pages cover. */
    last: loaded.length > 0 ? pageBounds(today, loaded.length - 1)!.to : undefined,
    /** Every page there is has been read. */
    done: loaded.length === total,
    /** The page after the last one read has been asked for and has not come. */
    waiting: next?.isPending === true,
    failed: next?.isError === true && !next.data,
    retry: () => void next?.refetch(),
    more: useCallback(() => setWanted((now) => Math.min(now + 1, total)), [total]),
    reach: useCallback((day: string) => setWanted((now) => Math.max(now, pagesFor(today, day))), [today]),
  }
}
