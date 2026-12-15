import type { DayLoadWire } from "@/lib/calendar-api"
import { Moon, TriangleAlert } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { DayMenu } from "../editors/day-menu"
import { isDayOff, type DayModel } from "../model"
import { dayLong, dayNumber, weekdayShort } from "../time"

/** Planned work against the free time of the day, in words and as a bar (FR-035). */
export function loadWords(load: DayLoadWire): { planned: string; rest: string; over: boolean } {
  const planned = formatMinutes(load.plannedMin)
  const spare = load.freeMin - load.plannedMin
  if (load.level === "over") return { planned, rest: `Over ${formatMinutes(Math.max(0, -spare))}`, over: true }
  const free = `${formatMinutes(Math.max(0, spare))} free`
  return { planned, rest: load.level === "near" ? `Near capacity · ${free}` : free, over: false }
}

const BAR: Record<DayLoadWire["level"], string> = { ok: "bg-[var(--accent)]", near: "bg-[var(--warning)]", over: "bg-[var(--danger)]" }

function Load({ load }: { load: DayLoadWire }) {
  const words = loadWords(load)
  const percent = Math.min(100, load.loadPercent ?? (load.plannedMin > 0 ? 100 : 0))
  return (
    <div data-testid="day-load">
      <span role="meter" aria-label="Day load" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${words.planned} planned, ${words.rest}`} className="block h-1.5 overflow-hidden rounded-full bg-[var(--fill-secondary)]">
        <span className={cn("block h-full rounded-full", BAR[load.level])} style={{ width: `${percent}%` }} />
      </span>
      <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] tabular-nums text-[var(--text-secondary)]">
        <span className="font-semibold text-[var(--text-primary)]">{words.planned}</span>
        <span className="inline-flex items-center gap-0.5">
          {words.over && <TriangleAlert size={11} aria-hidden />}
          {words.rest}
        </span>
      </span>
    </div>
  )
}

export function DayHeader({ day, owner, sheet }: { day: DayModel; owner: string | undefined; sheet: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 border-l border-[var(--separator)] px-1.5 py-1" data-testid={`day-header-${day.day}`}>
      <div className="flex items-center justify-between gap-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3 aria-label={dayLong(day.day)} className={cn("min-w-0 truncate text-[12px] font-semibold text-[var(--text-secondary)]", day.isToday && "text-[var(--accent-soft-foreground)]")}>
            {weekdayShort(day.day)} <span className="text-[17px] text-[var(--text-primary)]">{dayNumber(day.day)}</span>
          </h3>
          {day.isToday && <span className="flex-none rounded-full bg-[var(--accent)] px-1.5 text-[11px] font-semibold text-[var(--accent-foreground)]">Today</span>}
        </div>
        <DayMenu day={day} owner={owner} sheet={sheet} />
      </div>
      {isDayOff(day) ? (
        <p className="flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)]"><Moon size={12} aria-hidden />Day off</p>
      ) : (
        // A day with no working hours and nothing planned has no load to speak of.
        day.load && day.load.freeMin + day.load.plannedMin > 0 && <Load load={day.load} />
      )}
    </div>
  )
}
