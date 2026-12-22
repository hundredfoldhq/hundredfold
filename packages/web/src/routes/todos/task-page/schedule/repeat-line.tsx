import type { MouseEvent } from "react"
import { Link, useNavigate } from "react-router-dom"
import { openTabFromLink } from "@/components/nav-surface"
import { ChevronRight, Repeat } from "@/components/ui/icon"
import type { RepeatWire } from "@/lib/todo-schedule-api"
import { CALENDAR_TAB_HREF } from "@/lib/todos-tab-entry"
import { setCalendarUi } from "@/routes/calendar/calendar-store"
import { isAnyTime } from "@/lib/preferred-time"
import { ruleText } from "@/routes/calendar/series/series-text"

/* That this Todo repeats, said once: "Repeats every day at 09:00", linking to the repeat (plan call C64). The gateway tells
 * a reader of this only what they may see of the repeat, so for anyone else it is not here at all. */

/** "Repeats every day at 09:00": the rule in lower case after the verb, then when, then if it has stopped. */
export function repeatText({ rule, fixedTime, preferredTime, preferredFlexMin, paused }: Pick<RepeatWire, "rule" | "fixedTime" | "paused"> & Partial<Pick<RepeatWire, "preferredTime" | "preferredFlexMin">>): string {
  const every = ruleText(rule)
  const when = fixedTime ? ` at ${fixedTime}` : preferredTime && !isAnyTime(preferredFlexMin) ? ` around ${preferredTime}` : ""
  return `Repeats ${every.charAt(0).toLowerCase()}${every.slice(1)}${when}${paused ? " (paused)" : ""}`
}

/** What opens a repeat from a Todo's page: the calendar, which opens the repeat it is told to once it is there. */
export function useOpenRepeat(): (repeat: Pick<RepeatWire, "owner" | "seriesId">, event: MouseEvent<HTMLElement>) => void {
  const navigate = useNavigate()
  return (repeat, event) => {
    setCalendarUi({ owner: repeat.owner === "@operator" ? undefined : repeat.owner, focusSeries: repeat.seriesId })
    openTabFromLink(event, () => void navigate("/calendar"))
  }
}

export function RepeatLine({ repeat }: { repeat: RepeatWire }) {
  const open = useOpenRepeat()
  const text = repeatText(repeat)
  return (
    <Link
      to={CALENDAR_TAB_HREF}
      data-testid="rail-repeat"
      aria-label={`${text}. Open the repeating Todo`}
      onClick={(event) => open(repeat, event)}
      className="focus-outline group/repeat -mx-2 my-0.5 flex min-h-[34px] items-center gap-2 rounded-[var(--radius-sm)] px-2 text-[length:var(--text-subheadline)] text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-quaternary)] max-[700px]:min-h-11"
    >
      <Repeat size={13} aria-hidden className="flex-none text-[var(--text-tertiary)]" />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      <ChevronRight size={11} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
    </Link>
  )
}
