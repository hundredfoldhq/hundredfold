import { Link, useNavigate } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { api, type CronSeriesWire } from "@/lib/api"
import { formatNextRun } from "@/lib/cron-utils"
import { openTabFromLink } from "@/components/nav-surface"
import { ChevronRight, Repeat } from "@/components/ui/icon"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { CALENDAR_TAB_HREF } from "@/lib/todos-tab-entry"
import { setCalendarUi } from "@/routes/calendar/calendar-store"
import { ruleText } from "@/routes/calendar/series/series-text"

/* The repeating Todos that start an employee, beside the cron jobs (plan call C90). They are the calendar's, not jobs: each opens
 * its own editor, the one the calendar's Repeating list opens, and is changed there. The gateway lists a reader only the ones it
 * may read, so for most people this is a person's own, and for anyone with none it is not on the page at all. */

/** "Every day at 09:00 · next in 3h", or "Every Monday · paused". */
export function seriesLine(row: CronSeriesWire, now: Date): string {
  const when = ruleText(row.rule) + (row.fixedTime ? ` at ${row.fixedTime}` : "")
  const next = row.paused ? "Paused" : row.nextAt ? `next ${formatNextRun(new Date(row.nextAt), now)}` : ""
  return [when, next].filter(Boolean).join(" · ")
}

function SeriesRow({ row, now }: { row: CronSeriesWire; now: Date }) {
  const navigate = useNavigate()
  const line = seriesLine(row, now)
  return (
    // The calendar opens the repeat it is told to once it is there (the Todo page's own repeat line does the same).
    <Link
      to={CALENDAR_TAB_HREF}
      data-testid={`cron-series-${row.id}`}
      aria-label={`${row.title}, repeating, starts ${row.employee}. ${line}. Open the repeating Todo`}
      onClick={(event) => {
        setCalendarUi({ owner: row.owner === "@operator" ? undefined : row.owner, focusSeries: row.id })
        openTabFromLink(event, () => void navigate("/calendar"))
      }}
      className="focus-outline flex min-h-[52px] items-center gap-3 border-t border-[var(--separator)] pl-4 pr-3 transition-colors duration-150 ease-[var(--ease-smooth)] first:border-t-0 hover:bg-surface-tertiary focus-visible:outline-offset-[-2px]"
    >
      <Repeat size={16} aria-hidden className="flex-none text-[var(--text-tertiary)]" />
      <span className="flex min-w-0 flex-1 flex-col gap-1 py-2">
        <span className="truncate text-[length:var(--text-subheadline)] font-medium leading-[1.3] text-[var(--text-primary)]">{row.title}</span>
        <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          <EmployeeAvatar name={row.employee} size={16} fontSize={9} className="flex-none bg-[var(--fill-secondary)]" />
          <span className="truncate">{row.employee} · {line}</span>
        </span>
      </span>
      <ChevronRight size={11} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
    </Link>
  )
}

/** The section: nothing at all while there is nothing to list, so a page with no repeating Todos is the page it always was. */
export function CronSeriesSection({ now }: { now: Date }) {
  const query = useQuery({ queryKey: ["cron-series"], queryFn: api.getCronSeries, refetchInterval: 60_000 })
  const rows = query.data?.series ?? []
  if (rows.length === 0) return null
  return (
    <section className="mb-6" data-testid="cron-series" aria-labelledby="cron-series-title">
      <div className="flex items-center gap-2 px-2 pb-2">
        <h2 id="cron-series-title" className="text-[length:var(--text-subheadline)] font-semibold text-[var(--text-primary)]">Repeating Todos that start an employee</h2>
        <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-[var(--fill-secondary)] px-1 text-[length:var(--text-caption2)] font-medium tabular-nums text-[var(--text-tertiary)]">{rows.length}</span>
      </div>
      <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary">
        {rows.map((row) => <SeriesRow key={row.id} row={row} now={now} />)}
      </div>
    </section>
  )
}
