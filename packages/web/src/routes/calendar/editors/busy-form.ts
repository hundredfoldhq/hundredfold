import type { BusyInput, BusyWire, RepeatWire } from "@/lib/calendar-api"
import { addDays, clock, instantAt, minuteOf, zoned } from "../time"

/* A busy block as its editor holds it, and as the gateway is sent it. */

export type RepeatChoice = "none" | RepeatWire["freq"]

export interface BusyForm {
  title: string
  day: string
  /** The last day of an all-day block. */
  lastDay: string
  start: string
  end: string
  allDay: boolean
  repeat: RepeatChoice
  before: string
  after: string
}

export const DEFAULT_BUFFER = "default"

/** An existing block is edited at its series' own times; a new one starts on `day`. */
export function busyForm(busy: BusyWire | undefined, day: string, zone: string): BusyForm {
  if (!busy) {
    return { title: "", day, lastDay: day, start: "13:00", end: "14:00", allDay: false, repeat: "none", before: DEFAULT_BUFFER, after: DEFAULT_BUFFER }
  }
  const start = zoned(busy.seriesStart, zone)
  const end = zoned(busy.seriesEnd, zone)
  return {
    title: busy.title,
    day: start.day,
    lastDay: zoned(Date.parse(busy.seriesEnd) - 1, zone).day,
    start: clock(start.minute),
    end: clock(end.minute),
    allDay: busy.allDay,
    repeat: busy.repeat?.freq ?? "none",
    before: busy.bufferBeforeMin === null ? DEFAULT_BUFFER : String(busy.bufferBeforeMin),
    after: busy.bufferAfterMin === null ? DEFAULT_BUFFER : String(busy.bufferAfterMin),
  }
}

/** The stored rule while the frequency stays as it was, so its days and interval are not lost. */
function repeatOf(choice: RepeatChoice, was: RepeatWire | null | undefined): RepeatWire | null {
  if (choice === "none") return null
  return was?.freq === choice ? was : { freq: choice, interval: 1 }
}

const buffer = (value: string): number | null => (value === DEFAULT_BUFFER ? null : Number(value))

/** Timed values go as instants, so they are read the same whoever's zone the calendar keeps; whole days as dates. */
function timesOf(form: BusyForm, zone: string): { start: string; end: string } | string {
  if (form.allDay) {
    if (!form.day || form.lastDay < form.day) return "The last day is before the first"
    return { start: form.day, end: form.lastDay }
  }
  const from = minuteOf(form.start)
  const to = minuteOf(form.end)
  if (!form.day || from === undefined || to === undefined) return "Give a day, a start and an end"
  if (from === to) return "The end must be after the start"
  // An end before the start runs into the next day.
  const endDay = to < from ? addDays(form.day, 1) : form.day
  return { start: instantAt(form.day, from, zone), end: instantAt(endDay, to, zone) }
}

export function busyInput(form: BusyForm, was: BusyWire | undefined, zone: string): BusyInput | string {
  if (!form.title.trim()) return "Give it a title"
  const times = timesOf(form, zone)
  if (typeof times === "string") return times
  return {
    title: form.title.trim(), ...times, allDay: form.allDay, repeat: repeatOf(form.repeat, was?.repeat),
    bufferBeforeMin: buffer(form.before), bufferAfterMin: buffer(form.after),
  }
}
