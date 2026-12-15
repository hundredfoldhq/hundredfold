import type { CalendarItem, DayModel } from "../model"

/* A day as a phone lists it: its items in order, the free stretches of working time between them, and where now
 * falls. */

export type AgendaRow =
  /** `now` is the minute it is, on the one thing that is going on. */
  | { kind: "item"; key: string; item: CalendarItem; now?: number }
  | { kind: "free"; key: string; start: number; minutes: number }
  | { kind: "now"; key: string; minute: number }

/** Shorter gaps are not worth a line. */
const GAP_MIN = 30

/** The parts of the working day nothing covers: none of them, on a day an event holds the whole of. */
export function freeStretches(day: DayModel): Array<[number, number]> {
  if (day.allDay.some((event) => event.busy !== false && !event.ignored)) return []
  const taken = [...day.items.map((item): [number, number] => [item.start, item.end]), ...day.closed].sort((a, b) => a[0] - b[0])
  const free: Array<[number, number]> = []
  let done = 0
  for (const [open, close] of day.work) {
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

export function agenda(day: DayModel, nowMinute: number | null): AgendaRow[] {
  const rows: Array<AgendaRow & { at: number }> = day.items.map((item) => ({ kind: "item", key: item.key, item, at: item.start }))
  for (const [start, end] of freeStretches(day)) rows.push({ kind: "free", key: `free-${start}`, start, minutes: end - start, at: start })
  rows.sort((a, b) => a.at - b.at)
  if (nowMinute === null) return rows
  // Across what is going on now, the last of them to start, or else above whatever comes next.
  const going = rows.findLast((row) => row.kind === "item" && row.item.start <= nowMinute && row.item.end > nowMinute)
  if (going?.kind === "item") {
    going.now = nowMinute
    return rows
  }
  const next = rows.findIndex((row) => row.at > nowMinute)
  rows.splice(next === -1 ? rows.length : next, 0, { kind: "now", key: "now", minute: nowMinute, at: nowMinute })
  return rows
}
