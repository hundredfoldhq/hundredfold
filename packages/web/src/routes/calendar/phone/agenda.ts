import type { ScheduleWire } from "@/lib/calendar-api"
import { workRanges, type CalendarItem, type DayModel } from "../model"

/* A day as a phone lists it: its items in order, the free stretches of working time between them, and where now
 * falls. */

export type AgendaRow =
  | { kind: "item"; key: string; item: CalendarItem }
  | { kind: "free"; key: string; start: number; minutes: number }
  | { kind: "now"; key: string; minute: number }

/** Shorter gaps are not worth a line. */
const GAP_MIN = 30

/** The parts of the working day nothing covers. */
export function freeStretches(day: DayModel, schedules: ScheduleWire[]): Array<[number, number]> {
  const work = workRanges(schedules, day.day).sort((a, b) => a[0] - b[0])
  const taken = [...day.items.map((item): [number, number] => [item.start, item.end]), ...day.closed].sort((a, b) => a[0] - b[0])
  const free: Array<[number, number]> = []
  let done = 0
  for (const [open, close] of work) {
    let from = Math.max(open, done)
    for (const [start, end] of taken) {
      if (end <= from || start >= close) continue
      if (start - from >= GAP_MIN) free.push([from, start])
      from = Math.max(from, end)
    }
    if (close - from >= GAP_MIN) free.push([from, close])
    done = Math.max(done, close)
  }
  return free
}

export function agenda(day: DayModel, schedules: ScheduleWire[], nowMinute: number | null): AgendaRow[] {
  const rows: Array<AgendaRow & { at: number }> = day.items.map((item) => ({ kind: "item", key: item.key, item, at: item.start }))
  for (const [start, end] of freeStretches(day, schedules)) rows.push({ kind: "free", key: `free-${start}`, start, minutes: end - start, at: start })
  rows.sort((a, b) => a.at - b.at)
  if (nowMinute === null) return rows
  // Above whatever is going on now, or else whatever comes next.
  const next = rows.findIndex((row) => (row.kind === "item" ? row.item.end : row.at) > nowMinute)
  rows.splice(next === -1 ? rows.length : next, 0, { kind: "now", key: "now", minute: nowMinute, at: nowMinute })
  return rows
}
