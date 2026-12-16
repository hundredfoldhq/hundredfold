import { useState } from "react"
import { Calendar, ChevronDown } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import { MonthGrid } from "./month-grid"

/** `Wed 16 Dec`, or `6 Jan 2027` in another year: half a form is all the room some have. */
function dayText(day: string, today: string): string {
  const rest = day.slice(0, 4) === today.slice(0, 4) ? { weekday: "short" } as const : { year: "numeric" } as const
  return new Date(day).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC", ...rest }).replace(",", "")
}

/** A day chosen from the app's own month. It holds `YYYY-MM-DD`, or "" for none where one may be left out (`clearable`). */
export function DateField({ value, onChange, today, min, placeholder = "Choose a day", clearable, className, "aria-label": label, "data-testid": testId }: {
  value: string
  onChange: (day: string) => void
  /** The day it is for whoever reads this, which the month marks. */
  today: string
  min?: string
  placeholder?: string
  clearable?: boolean
  className?: string
  "aria-label": string
  "data-testid"?: string
}) {
  const [open, setOpen] = useState(false)
  const choose = (day: string) => { onChange(day); setOpen(false) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="date-field"
          data-testid={testId}
          aria-label={`${label}: ${value ? dayText(value, today) : placeholder}`}
          value={value}
          className={cn("input input--primary focus-outline flex h-[34px] w-full min-w-0 items-center gap-2 !px-3 text-left text-[14px] tabular-nums outline-none", !value && "text-[var(--text-secondary)]", className)}
        >
          <Calendar size={14} aria-hidden className="flex-none text-[var(--text-secondary)]" />
          <span className="min-w-0 flex-1 truncate">{value ? dayText(value, today) : placeholder}</span>
          <ChevronDown size={12} aria-hidden className="flex-none text-[var(--text-secondary)]" />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={`Choose a day: ${label}`} className="w-[252px] p-2.5 pointer-coarse:w-[min(340px,calc(100vw-32px))]">
        <MonthGrid selected={value || undefined} today={today} min={min} testPrefix="date" onPick={choose} />
        {clearable && value && (
          <button type="button" onClick={() => choose("")} className="focus-outline mt-1 h-8 w-full rounded-lg text-[12.5px] text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)] pointer-coarse:h-11">No date</button>
        )}
      </PopoverContent>
    </Popover>
  )
}
