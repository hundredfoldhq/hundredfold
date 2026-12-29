import type { BoardHueWire, CalendarWire } from "@/lib/calendar-api"

/* The Agenda reads the calendar a page at a time (`use-agenda-pages.ts`), and every view below it is drawn from one reply. This joins
 * the pages into that one: the first page's own settings, schedules, lists and unscheduled Todos, and everything that falls on a day
 * from all of them. A thing that spans the end of a page is in both, and is kept once. */

const once = <T>(rows: readonly T[], key: (row: T) => string): T[] => [...new Map(rows.map((row) => [key(row), row])).values()]

type Previews = NonNullable<CalendarWire["previews"]>

const previewKey = (preview: Previews[number]): string => `${preview.seriesId}/${preview.date}/${preview.start ?? ""}`

export function joinPages(pages: readonly CalendarWire[]): CalendarWire {
  const [first, ...rest] = pages
  if (!first) throw new Error("joinPages needs a page")
  if (rest.length === 0) return first
  const boards: BoardHueWire[] = once(pages.flatMap((page) => page.boards ?? []), (board) => board.slug)
  return {
    ...first,
    to: pages[pages.length - 1]!.to,
    overrides: once(pages.flatMap((page) => page.overrides), (row) => row.date),
    busy: once(pages.flatMap((page) => page.busy), (row) => `${row.id}@${row.start}`),
    external: once(pages.flatMap((page) => page.external), (row) => row.id),
    blocks: once(pages.flatMap((page) => page.blocks), (row) => row.id),
    deadlines: once(pages.flatMap((page) => page.deadlines), (row) => row.todoId),
    days: once(pages.flatMap((page) => page.days), (row) => row.date),
    previews: once(pages.flatMap((page) => page.previews ?? []), previewKey),
    starts: once(pages.flatMap((page) => page.starts ?? []), (row) => row.todoId),
    ...(first.boards || rest.some((page) => page.boards) ? { boards } : {}),
  }
}
