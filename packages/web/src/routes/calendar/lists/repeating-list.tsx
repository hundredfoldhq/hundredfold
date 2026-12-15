import { useState } from "react"
import { Repeat, TriangleAlert } from "@/components/ui/icon"
import type { SeriesWire } from "@/lib/calendar-api"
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

/** The owner's repeating Todos (T084), live. Draws nothing until there is one; the + menu makes the first. */
export function RepeatingList({ owner, sheet }: { owner: string | undefined; sheet: boolean }) {
  const { data } = useSeries(owner)
  const { zone, now } = useToday()
  const [editing, setEditing] = useState<SeriesWire | null>(null)
  return (
    <>
      {data && data.length > 0 && (
        <Section icon={Repeat} title="Repeating" count={data.length}>
          {data.map((series) => <SeriesRow key={series.id} series={series} onOpen={() => setEditing(series)} />)}
        </Section>
      )}
      {editing && <SeriesEditor series={editing} day={todayIn(zone, now)} owner={owner} sheet={sheet} onClose={() => setEditing(null)} />}
    </>
  )
}
