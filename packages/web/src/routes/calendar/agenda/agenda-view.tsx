import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual"
import type { CalendarWire } from "@/lib/calendar-api"
import { setCalendarUi, useCalendarUi } from "../calendar-store"
import { useDrop } from "../grid/use-drop"
import { ReadFailed } from "../read-state"
import { addDays, dayFull, dayLong } from "../time"
import { useToday } from "../use-calendar"
import { useEmployeeNamer } from "../use-employee-namer"
import { useSeries } from "../use-series"
import { lastDayOf } from "./pages"
import { agendaPlan, dayModels, indexAfter, indexOfDay, spanOf, type AgendaEntry, type AgendaPlan } from "./plan"
import { DaySection, OverdueSection, QuietLine, type AgendaContext } from "./rows"
import { useAgendaPages } from "./use-agenda-pages"
import { InlineMessage } from "@/components/ui/inline-message"

/* The Agenda (call C100): one list from today on, a day at a time. Each day is one thing the list draws or leaves out, so a day's date
 * stays in view while it is on screen with nothing but CSS (`position: sticky`), and only the days near the screen are in the page.
 * Days are placed by `top` and not by `transform`: Firefox sticks nothing inside a transformed box to the edge of its scroller. */

/** The end of what has been read, and the one that is about to be. */
type Tail = { kind: "tail"; key: "tail"; done: boolean; failed: boolean; last: string }

type Line = AgendaEntry | Tail

/** Days a line stands for, to guess how tall it is before it is drawn. */
const estimate = (line: Line): number => {
  switch (line.kind) {
    case "overdue": return 260
    case "day": return 56 + 44 * (line.events.length + line.due.length + line.any.length + line.items.length + 1)
    case "quiet": return 56
    case "plan-end": return 64
    case "tail": return 96
  }
}

const OVERSCAN = 3
/** Lines from the end at which the next page is asked for. */
const NEAR_END = 4

/** Where the list was asked to go. The tab's is the calendar's own (`calendar-store.ts`), and the sidebar keeps one to itself. */
export interface AgendaPlace {
  /** The day to go to; undefined is today. */
  anchor?: string
  /** The day Next went on from: the line that holds it is not far enough. */
  after?: string
  /** How many times it has been asked: the same day again is asked again. */
  moved: number
  /** A block to bring into view and open, once. */
  focusBlock?: string
}

interface Props {
  owner: string | undefined
  place: AgendaPlace
  /** Told the day at the top of the list as it changes, and undefined once the list has gone. It must not change between renders. */
  onTop: (day: string | undefined) => void
  /** Whether a block the tab was asked to show is this list's to bring into view. */
  focusable?: boolean
  /** A phone opens sheets, and has no pointer to drag with. */
  sheet: boolean
  /** The day's name opens that day in Day. */
  onOpenDay: (day: string) => void
}

/** The day at the top of the list, which its title and Next and Previous go by. A line that holds no day goes by the day before it. */
function topDayOf(lines: readonly Line[], index: number, today: string): string {
  const line = lines.slice(0, index + 1).findLast((one) => one.kind === "day" || one.kind === "quiet")
  return line === undefined ? today : spanOf(line, today).first
}

function useListTop(lines: readonly Line[], today: string, onTop: Props["onTop"]) {
  const top = useRef<string | undefined>(undefined)
  const linesRef = useRef(lines)
  linesRef.current = lines
  const publish = useCallback((virtualizer: Virtualizer<HTMLDivElement, Element>) => {
    const day = topDayOf(linesRef.current, virtualizer.range?.startIndex ?? 0, today)
    if (top.current === day) return
    top.current = day
    onTop(day)
  }, [today, onTop])
  // The day at the top is nobody's once the list has gone.
  useEffect(() => () => onTop(undefined), [onTop])
  return publish
}

/** The plan of what has been read and the lines it makes, with the end of the list after them. The minute it is moves today's line and what has gone from it. */
function useLines(owner: string | undefined, pages: ReturnType<typeof useAgendaPages>, nameOf: (employee: string) => string) {
  const { zone, now, today } = useToday()
  const series = useSeries(owner).data
  const minute = Math.floor(now / 60_000)
  const { data, last } = pages
  const models = useMemo(() => (data && last ? dayModels(data, today, zone, last) : undefined), [data, last, today, zone])
  const plan = useMemo(
    () => (data && last && models ? agendaPlan({ data, series: series ?? [], today, zone, now: minute * 60_000, last, nameOf, models }) : undefined),
    [data, last, models, series, today, zone, minute, nameOf],
  )
  const lines: Line[] = useMemo(() => (plan ? [...plan.entries, { kind: "tail", key: "tail", done: pages.done, failed: pages.failed, last: last! }] : []), [plan, pages.done, pages.failed, last])
  return { plan, lines }
}

/** Which lines are open, and that a block to be shown opens the line it is in and leaves it open once the block has been shown. */
function useOpen(plan: AgendaPlan | undefined, focusBlock: string | undefined) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = useCallback((key: string) => setOpen((now) => { const next = new Set(now); if (!next.delete(key)) next.add(key); return next }), [])
  useEffect(() => {
    if (!plan || focusBlock === undefined) return
    const shut = plan.entries.flatMap((entry) => (entry.kind === "day" ? [entry.folded.get(focusBlock) ?? []].flat() : []))
    if (shut.length > 0) setOpen((now) => (shut.every((line) => now.has(line)) ? now : new Set([...now, ...shut])))
  }, [plan, focusBlock])
  return { open, toggle }
}

/** Asks for the next page as the end of what has been read comes near. */
function useNextPage(pages: ReturnType<typeof useAgendaPages>, ready: boolean, end: number, count: number) {
  useEffect(() => {
    if (ready && !pages.done && !pages.waiting && !pages.failed && end >= count - 1 - NEAR_END) pages.more()
  }, [ready, pages, end, count])
}

/** Where the list was asked to go: Day opens on a day (what the list has no place for), or the list goes to a day in it. */
function whereTo(anchor: string | undefined, today: string, end: string, focusing: boolean): { day: string; inList: boolean } {
  const inList = anchor !== undefined && anchor >= today && anchor <= end
  if (inList) return { day: anchor, inList }
  // A block to show on a day the list has no place for is Day's to show; a day alone goes to today or to the end.
  return { day: focusing && anchor !== undefined ? anchor : anchor !== undefined && anchor > end ? end : today, inList }
}

/** The line to go to for `day`, or the day to read as far as before that is known. */
function lineFor(entries: readonly AgendaEntry[], day: string, { after, today, last, end }: { after: string | undefined; today: string; last: string; end: string }): { index: number; read?: string } {
  if (day > last) return { index: 0, read: day }
  const holding = indexOfDay(entries, day, today)
  const index = after === undefined ? holding : indexAfter(entries, holding, after, today)
  if (index !== undefined) return { index }
  // Nothing read begins after `after`: read on, and at the end of it all go to the end of the list, which is the line after the last entry.
  return last < end ? { index: 0, read: addDays(last, 1) } : { index: entries.length }
}

/**
 * Goes where it was asked to go, once for each ask (Today, Next and Previous, Show in calendar, a day another view was left on).
 * The list is always from today on, and a day before today has no place in it:
 * - no day, or a day before today, with no block to show: the list stays at today, and the stored day is left as it is;
 * - today or a later day: the list scrolls to it, reading as far as it first;
 * - a block to show (Show in calendar) on a day before today or past the end of the list: Day opens on that day and shows it;
 * - a block to show on a day in the list: the list reads as far as the day, scrolls to it, and `focusBlock` is spent by the card once it is there;
 * - a day alone past the end: the end of the list;
 * - Next (`after`): the line that holds the day, or the one after it when that line began no later than where Next was pressed. A line of empty
 *   days grows as more is read, so this is decided once the days after it are there.
 */
function useGoTo(
  { place, plan, virtualizer, pages, onOpenDay }: { place: AgendaPlace; plan: AgendaPlan | undefined; virtualizer: Virtualizer<HTMLDivElement, Element>; pages: ReturnType<typeof useAgendaPages>; onOpenDay: (day: string) => void },
) {
  const { today } = useToday()
  const { anchor, after, moved, focusBlock } = place
  const went = useRef(-1)
  const { last, reach } = pages
  const end = lastDayOf(today)
  useEffect(() => {
    if (went.current === moved) return
    const to = whereTo(anchor, today, end, focusBlock !== undefined)
    // Day has the block and nothing here can have it: no need to wait for the list.
    if (focusBlock !== undefined && !to.inList && anchor !== undefined) {
      went.current = moved
      onOpenDay(anchor)
      return
    }
    if (!plan) return
    const { index, read } = lineFor(plan.entries, to.day, { after, today, last: last ?? end, end })
    if (read !== undefined) {
      reach(read)
      return
    }
    went.current = moved
    if (to.day === today) virtualizer.scrollToOffset(0)
    else virtualizer.scrollToIndex(index, { align: "start" })
  }, [plan, anchor, after, moved, today, end, last, reach, focusBlock, virtualizer, onOpenDay])
}

const publishTop = (listTop: string | undefined) => setCalendarUi({ listTop })

/** The tab's Agenda, on a desktop and a phone: it goes where the calendar was asked to go, and the bar over it goes by the day at its top. */
export function TabAgenda(props: Pick<Props, "owner" | "sheet" | "onOpenDay">) {
  return <AgendaView {...props} place={useCalendarUi()} onTop={publishTop} focusable />
}

export function AgendaView({ owner, place, onTop, focusable, sheet, onOpenDay }: Props) {
  const { zone, now, today } = useToday()
  const pages = useAgendaPages(owner, today)
  const nameOf = useEmployeeNamer()
  const { drop, error } = useDrop(owner, zone)
  const { plan, lines } = useLines(owner, pages, nameOf)
  const { open, toggle } = useOpen(plan, place.focusBlock)
  const scroller = useRef<HTMLDivElement>(null)
  const onScrolled = useListTop(lines, today, onTop)
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => estimate(lines[index]!),
    getItemKey: (index) => lines[index]?.key ?? index,
    overscan: OVERSCAN,
    onChange: onScrolled,
  })
  // What is at the top changes with the lines too, and not only as they are scrolled: at midnight the first of them goes.
  useEffect(() => onScrolled(virtualizer), [lines, onScrolled, virtualizer])
  useNextPage(pages, plan !== undefined, virtualizer.range?.endIndex ?? 0, lines.length)
  useGoTo({ place, plan, virtualizer, pages, onOpenDay })
  const { data } = pages
  const context: AgendaContext | undefined = data && {
    data: data as CalendarWire, owner, sheet, focusable, zone, now, today, nameOf, drop, onOpenDay, open, toggle,
  }
  return (
    <>
      <div className="cal-agw" data-testid="agenda">
        {pages.first.isError && !pages.first.data && <ReadFailed error={pages.first.error} onRetry={() => void pages.first.refetch()} />}
        {error && <InlineMessage level="warning" role="alert" className="flex-none px-5 pb-2 text-[12.5px]">{error}</InlineMessage>}
        <div ref={scroller} className="cal-ag" tabIndex={0} role="region" aria-label="Agenda" aria-busy={!plan} data-testid="agenda-list">
          <div className="cal-ag__space" style={{ height: virtualizer.getTotalSize() }}>
            {context && virtualizer.getVirtualItems().map((item) => (
              <div key={item.key} ref={virtualizer.measureElement} data-index={item.index} data-key={lines[item.index]!.key} className="cal-ag__item" style={{ top: item.start }}>
                <Line line={lines[item.index]!} context={context} retry={pages.retry} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

function Line({ line, context, retry }: { line: Line; context: AgendaContext; retry: () => void }) {
  switch (line.kind) {
    case "overdue": return <OverdueSection rows={line.rows} context={context} />
    case "day": return <DaySection entry={line} context={context} />
    case "quiet": return <QuietLine entry={line} context={context} />
    case "plan-end": return <p className="cal-ag__note" data-testid="plan-end">Work is planned up to {dayLong(line.day)}. After that, only things with a set date or time.</p>
    case "tail": return <TailLine line={line} retry={retry} />
  }
}

/** What follows the last day read: where the list stops, or that the rest is on its way. */
function TailLine({ line, retry }: { line: Tail; retry: () => void }) {
  if (line.failed) return <InlineMessage level="warning" role="alert" className="cal-ag__note">Couldn&apos;t read further. <button type="button" className="cal-bt cal-bt--quiet cal-bt--sm" onClick={retry}>Try again</button></InlineMessage>
  if (!line.done) return <div className="cal-ag__note" aria-hidden />
  return <p className="cal-ag__note" data-testid="agenda-end">The list stops about six months ahead, at {dayFull(line.last)}. Month shows later days.</p>
}
