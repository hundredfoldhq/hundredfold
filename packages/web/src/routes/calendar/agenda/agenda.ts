import type { CalendarItem, DayModel } from "../model"

/* A day as a list shows it: its items in order, and where now falls. */

export type AgendaRow =
  /** `now` is the minute it is, on the one thing that is going on. */
  | { kind: "item"; key: string; item: CalendarItem; now?: number }
  | { kind: "now"; key: string; minute: number }

export function agenda(day: Pick<DayModel, "items">, nowMinute: number | null): AgendaRow[] {
  const rows: Array<AgendaRow & { at: number }> = day.items.map((item) => ({ kind: "item", key: item.key, item, at: item.start }))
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
