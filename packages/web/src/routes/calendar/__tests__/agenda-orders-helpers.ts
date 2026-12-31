import type { CalendarWire, SeriesWire } from "@/lib/calendar-api"
import { agendaPlan, type AgendaDay } from "../agenda/plan"

/** One day of the agenda as planned from a week before it. */
export function planAgenda(data: CalendarWire, series: SeriesWire[], day: string): AgendaDay {
  const plan = agendaPlan({ data, series, today: "2026-03-06", zone: "UTC", now: Date.parse("2026-03-06T07:00:00.000Z"), last: day, nameOf: (name) => name })
  return plan.entries.find((entry): entry is AgendaDay => entry.kind === "day" && entry.day === day)!
}
