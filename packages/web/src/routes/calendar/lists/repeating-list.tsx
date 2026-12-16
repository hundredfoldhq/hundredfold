import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Repeat, TriangleAlert } from "@/components/ui/icon"
import type { SeriesWire } from "@/lib/calendar-api"
import { setCalendarUi, useCalendarUi } from "../calendar-store"
import { useSeries } from "../use-series"
import { SeriesEditor } from "../series/series-editor"
import { KIND_LABEL, seriesDetail, seriesTitle, seriesWarning, stackText } from "../series/series-text"
import { todayIn } from "../time"
import { useToday } from "../use-calendar"
import { Section } from "./section"

function SeriesRow({ series, onOpen }: { series: SeriesWire; onOpen: () => void }) {
  const stack = stackText(series.overdueCount)
  const warning = seriesWarning(series)
  return (
    <li className="min-w-0">
      <button type="button" onClick={onOpen} aria-label={`${seriesTitle(series)}, repeating. ${seriesDetail(series)}. Edit`} className="focus-outline block w-full min-w-0 rounded-[var(--radius-sm)] bg-[var(--bg)] px-2 py-1 text-left outline-none">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[12.5px] text-[var(--text-primary)]">{seriesTitle(series)}</span>
          <span className="flex-none rounded-full bg-[var(--fill-tertiary)] px-1.5 text-[11px] font-semibold text-[var(--text-primary)]">{KIND_LABEL[series.kind]}</span>
          {stack && <span className="flex-none rounded-full bg-[var(--danger-soft)] px-1.5 text-[11px] font-semibold text-[var(--text-primary)]">{stack}</span>}
        </span>
        <span className="block break-words text-[11.5px] text-[var(--text-secondary)]">{seriesDetail(series)}</span>
        {warning && (
          <span className="flex min-w-0 items-center gap-1 text-[11.5px] text-[var(--text-primary)]">
            <TriangleAlert size={12} aria-hidden className="flex-none text-[var(--warning)]" />
            <span className="min-w-0 break-words">{warning}</span>
          </span>
        )}
      </button>
    </li>
  )
}

/** What a repeating Todo is, said once, where there is none yet. */
const WHAT_IT_IS = "A repeating Todo makes a Todo for you every day, week or month, like a weekly review. It shows its days to come here and on the calendar before they arrive."

/** While the list loads or fails it does not say there are none: there may be. */
function Unknown({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  return (
    <li className="px-1 py-0.5 text-[12px] text-[var(--text-secondary)]" role={failed ? "alert" : "status"}>
      {failed ? "Couldn't load your repeating Todos." : "Loading your repeating Todos…"}
      {failed && <Button type="button" variant="secondary" size="sm" className="ml-2" onClick={onRetry}>Try again</Button>}
    </li>
  )
}

/** With none yet: what one is, and the way to make the first, which is the editor the + menu opens. */
function None({ onMake }: { onMake: () => void }) {
  return (
    <li className="flex flex-col items-start gap-1.5 px-1 py-0.5" data-testid="repeating-empty">
      <p className="text-[12px] text-[var(--text-secondary)]">{WHAT_IT_IS}</p>
      <Button type="button" variant="secondary" size="sm" className="max-[700px]:!h-11" onClick={onMake}>
        <Repeat aria-hidden />
        Make a repeating Todo
      </Button>
    </li>
  )
}

/** The rows: what the list holds, or why it holds none that can be told yet, or what to do with none. */
function Rows({ query, onOpen, onMake }: { query: ReturnType<typeof useSeries>; onOpen: (series: SeriesWire) => void; onMake: () => void }) {
  const { data, isError, isPending, refetch } = query
  if (data === undefined) return isPending || isError ? <Unknown failed={isError} onRetry={() => void refetch()} /> : null
  if (data.length === 0) return <None onMake={onMake} />
  return data.map((series) => <SeriesRow key={series.id} series={series} onOpen={() => onOpen(series)} />)
}

/**
 * The owner's repeating Todos (T084), live. The section is always there, so people can find where they are made: with none
 * it says what one is and offers to make the first; while the list loads or cannot be read it says so and not that there
 * are none.
 */
export function RepeatingList({ owner, sheet }: { owner: string | undefined; sheet: boolean }) {
  const query = useSeries(owner)
  const { zone, now } = useToday()
  const [editing, setEditing] = useState<SeriesWire | null>(null)
  const [making, setMaking] = useState(false)
  const day = todayIn(zone, now)
  // A Todo's page opened the repeat that made it, once.
  const { focusSeries } = useCalendarUi()
  useEffect(() => {
    const wanted = focusSeries && query.data?.find((series) => series.id === focusSeries)
    if (!wanted) return
    setEditing(wanted)
    setCalendarUi({ focusSeries: undefined })
  }, [focusSeries, query.data])
  return (
    <>
      <Section icon={Repeat} title="Repeating" count={query.data?.length || undefined}>
        <Rows query={query} onOpen={setEditing} onMake={() => setMaking(true)} />
      </Section>
      {editing && <SeriesEditor series={editing} day={day} owner={owner} sheet={sheet} onClose={() => setEditing(null)} />}
      {making && <SeriesEditor day={day} owner={owner} sheet={sheet} onClose={() => setMaking(false)} />}
    </>
  )
}
