import { useEffect, useRef, useState } from "react"
import { Plus, Repeat, TriangleAlert } from "@/components/ui/icon"
import type { CalendarWire, SeriesWire } from "@/lib/calendar-api"
import { slugTitle } from "@/lib/department-name"
import { boardLook, boardProps, type BoardLook } from "../board"
import { setCalendarUi, useCalendarUi } from "../calendar-store"
import { HeldFormProvider, type HeldForm } from "../editors/calendar-dialog"
import { holdOutside, useEditor } from "../editors/editor-host"
import { useSeries } from "../use-series"
import { SeriesEditor, type ParentTodo } from "../series/series-editor"
import { KIND_LABEL, seriesDetail, seriesTitle, seriesWarning, stackText } from "../series/series-text"
import { todayIn } from "../time"
import { useToday } from "../use-calendar"
import { Banner } from "@/components/ui/banner"

interface ListProps { data?: Pick<CalendarWire, "boards">; owner: string | undefined; sheet: boolean }

const useDay = (): string => {
  const { zone, now } = useToday()
  return todayIn(zone, now)
}

/** Where a repeat in a project is, in words; "" for one in none. Its board may be one nothing else on the page is on. */
const placeOf = (series: SeriesWire, board: BoardLook): string => (series.project ? `${board.name || slugTitle(series.board)} · ${series.project.name}` : "")

function SeriesRow({ series, board, onOpen }: { series: SeriesWire; board: BoardLook; onOpen: (row: HTMLElement) => void }) {
  const place = placeOf(series, board)
  const stack = stackText(series.overdueCount)
  const warning = seriesWarning(series)
  return (
    <li className="min-w-0">
      <button type="button" onClick={(event) => onOpen(event.currentTarget)} aria-label={`${[`${seriesTitle(series)}, repeating`, place, seriesDetail(series)].filter(Boolean).join(". ")}. Edit`} className="cal-li">
        <b className="cal-dot" {...boardProps(board)} aria-hidden />
        <span className="cal-li__t">
          {seriesTitle(series)}
          <small>{[place, seriesDetail(series), KIND_LABEL[series.kind], stack].filter(Boolean).join(" · ")}</small>
          {warning && <small className="!text-[var(--warning-soft-foreground)]"><TriangleAlert size={12} aria-hidden className="mr-1 inline-block align-[-2px]" />{warning}</small>}
        </span>
      </button>
    </li>
  )
}

/** While the list loads or fails it does not say there are none: there may be. */
function Unknown({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  if (!failed) return <p role="status" className="cal-said2">Reading your repeating Todos…</p>
  return (
    <Banner level="warning" role="alert">
      Couldn&apos;t load your repeating Todos.
      <button type="button" className="cal-bt cal-bt--soft cal-bt--sm ml-2 max-[700px]:!h-11" onClick={onRetry}>Try again</button>
    </Banner>
  )
}

/** With none yet: what one is, and the way to make the first, which is the editor the + menu opens. */
function None({ onMake }: { onMake: (button: HTMLElement) => void }) {
  return (
    <div className="cal-none" data-testid="repeating-empty">
      <Repeat size={22} aria-hidden />
      <p><b>Nothing repeats yet</b>A repeating Todo makes itself again each day, week or month and finds its own time here.</p>
      <button type="button" className="cal-bt cal-bt--soft max-[700px]:!h-11" onClick={(event) => onMake(event.currentTarget)}><Plus size={14} aria-hidden />New repeating Todo</button>
    </div>
  )
}

/**
 * The owner's repeating Todos (T084), live. With none it says what one is and offers to make the first; while the list loads
 * or cannot be read it says so and not that there are none.
 */
export function RepeatingList({ data, owner, sheet }: ListProps) {
  const { data: series, isError, refetch } = useSeries(owner)
  const day = useDay()
  // The list's, not its row's: deleting a repeat takes its row away, and what is left to say of it is not over.
  const editor = useEditor(useRef<HTMLElement>(null))
  const open = (beside: HTMLElement, one?: SeriesWire) => editor.open((close) => <SeriesEditor series={one} day={day} owner={owner} sheet={sheet} onClose={close} />, { beside })
  if (series === undefined) return <Unknown failed={isError} onRetry={() => void refetch()} />
  if (series.length === 0) return <None onMake={open} />
  return (
    <ul className="cal-list">{series.map((one) => <SeriesRow key={one.id} series={one} board={boardLook(data, one.board)} onOpen={(row) => open(row, one)} />)}</ul>
  )
}

/** An editor nothing on the page opened: what is typed in it is lost with the page all the same, which asks first (leave-guard.tsx). */
function Held({ children }: { children: React.ReactNode }) {
  const [form] = useState<HeldForm>(() => ({ changed: false }))
  useEffect(() => holdOutside(form), [form])
  return <HeldFormProvider value={form}>{children}</HeldFormProvider>
}

/**
 * A Todo's page opened the repeat that made it, or a new repeat of its sub-Todos, once. The view answers, whether or not its lists
 * are open.
 */
export function FocusedSeries({ owner, sheet }: Omit<ListProps, "data">) {
  const [editing, setEditing] = useState<SeriesWire | null>(null)
  const [making, setMaking] = useState<ParentTodo | null>(null)
  const { focusSeries, newSeriesUnder } = useCalendarUi()
  const { data } = useSeries(owner)
  const day = useDay()
  useEffect(() => {
    const wanted = focusSeries && data?.find((series) => series.id === focusSeries)
    if (!wanted) return
    setEditing(wanted)
    setCalendarUi({ focusSeries: undefined })
  }, [focusSeries, data])
  useEffect(() => {
    if (!newSeriesUnder) return
    setMaking(newSeriesUnder)
    setCalendarUi({ newSeriesUnder: undefined })
  }, [newSeriesUnder])
  return (
    <>
      {editing && <Held><SeriesEditor series={editing} day={day} owner={owner} sheet={sheet} onClose={() => setEditing(null)} /></Held>}
      {making && <Held><SeriesEditor parent={making} day={day} owner={owner} sheet={sheet} onClose={() => setMaking(null)} /></Held>}
    </>
  )
}
