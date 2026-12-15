import { cn } from "@/lib/utils"
import type { DayModel } from "../model"
import { dayLong, dayNumber, weekdayShort } from "../time"

function mark(day: DayModel): string {
  if (day.override?.kind === "off" || day.timeOff.length > 0) return "Off"
  if (day.items.length > 0 || day.deadlines.length > 0) return "•"
  return ""
}

/** Seven days to step between, with a mark on the ones that hold something. */
export function DayStrip({ days, selected, onSelect }: { days: DayModel[]; selected: string; onSelect: (day: string) => void }) {
  return (
    <div role="group" aria-label="Day" className="grid grid-cols-7 gap-1">
      {days.map((day) => {
        const on = day.day === selected
        const note = mark(day)
        return (
          <button
            key={day.day}
            type="button"
            aria-pressed={on}
            aria-label={[dayLong(day.day), day.isToday && "today", note === "Off" ? "day off" : note && "has items"].filter(Boolean).join(", ")}
            onClick={() => onSelect(day.day)}
            className={cn(
              "focus-outline flex min-h-14 min-w-0 flex-col items-center justify-center rounded-[var(--radius-lg)] outline-none",
              on ? "bg-[var(--accent)] text-[var(--accent-foreground)]" : "text-[var(--text-primary)]",
              !on && day.isToday && "bg-[var(--fill-tertiary)]",
            )}
          >
            <span className="text-[11px] font-semibold">{weekdayShort(day.day)}</span>
            <span className="text-[17px] font-semibold tabular-nums">{dayNumber(day.day)}</span>
            <span aria-hidden className="h-3 text-[10px] font-semibold leading-3">{note}</span>
          </button>
        )
      })}
    </div>
  )
}
