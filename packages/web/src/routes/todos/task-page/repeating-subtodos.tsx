import type { MouseEvent } from "react"
import { Link, useNavigate } from "react-router-dom"
import { openTabFromLink } from "@/components/nav-surface"
import { ChevronRight, Repeat } from "@/components/ui/icon"
import { CALENDAR_TAB_HREF } from "@/lib/todos-tab-entry"
import { setCalendarUi } from "@/routes/calendar/calendar-store"
import { seriesDetail, seriesTitle } from "@/routes/calendar/series/series-text"
import { useSeriesUnder } from "@/routes/calendar/use-series"
import { useCalendarEnabled } from "./schedule/use-calendar-enabled"

/* A Todo's repeating sub-Todos (calendar G10.2): the repeats that make their Todos under it, listed once each with their rule and
 * linking to the repeat, above the sub-Todos they have made (which are listed like any other); and the way to add one, which opens
 * the calendar's own editor with this Todo filled in. Both are there only with the calendar on, and the list only holds what the
 * reader may see of their own repeats. */

interface Parent { id: string; title: string; department: string | null }

export interface RepeatingSubTodos {
  rows: React.ReactNode
  /** Opens the editor for a new one. */
  onAdd: (event: MouseEvent<HTMLElement>) => void
}

/** What the sub-Todos section shows of them; nothing while the calendar is off. */
export function useRepeatingSubTodos(parent: Parent | undefined): RepeatingSubTodos | undefined {
  const on = useCalendarEnabled()
  const navigate = useNavigate()
  const repeats = useSeriesUnder(parent?.id ?? "", on && parent !== undefined).data ?? []
  if (!on || !parent) return undefined
  const open = (event: MouseEvent<HTMLElement>, patch: Parameters<typeof setCalendarUi>[0]) => {
    setCalendarUi(patch)
    openTabFromLink(event, () => void navigate("/calendar"))
  }
  return {
    onAdd: (event) => open(event, { owner: undefined, newSeriesUnder: { id: parent.id, title: parent.title, board: parent.department ?? "" } }),
    rows: repeats.length > 0 && (
      <ul data-testid="subtask-repeats" className="mb-1 list-none p-0">
        {repeats.map((series) => (
          <li key={series.id}>
            <Link
              to={CALENDAR_TAB_HREF}
              data-testid={`subtask-repeat-${series.id}`}
              aria-label={`${seriesTitle(series)}, repeating. ${seriesDetail(series)}. Open the repeating Todo`}
              onClick={(event) => open(event, { owner: series.owner === "@operator" ? undefined : series.owner, focusSeries: series.id })}
              className="focus-outline -mx-2.5 flex min-h-[38px] items-center gap-[9px] rounded-[10px] px-2.5 py-[5px] text-[14.5px] text-[var(--text-primary)] outline-none hover:bg-[var(--fill-quaternary)]"
            >
              <Repeat size={14} aria-hidden className="flex-none text-[var(--text-tertiary)]" />
              <span className="min-w-0 flex-1 truncate">{seriesTitle(series)}</span>
              <span className="flex-none text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{seriesDetail(series)}</span>
              <ChevronRight size={11} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
            </Link>
          </li>
        ))}
      </ul>
    ),
  }
}
