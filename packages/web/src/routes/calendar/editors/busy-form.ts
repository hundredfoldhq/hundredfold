import type { BusyInput, BusyWire, RepeatWire } from "@/lib/calendar-api"
import { addDays, clock, daysBetween, instantAt, minuteOf, zoned } from "../time"

/* A busy block as its editor holds it, and as the gateway is sent it. */

export type RepeatChoice = "none" | RepeatWire["freq"]

export interface BusyForm {
  title: string
  day: string
  /** The last day of an all-day block. */
  lastDay: string
  start: string
  end: string
  /** The day a timed block ends on, where its start and end times alone do not say (more than a night long); ""
   *  while its field is empty, which is not the same as having none. */
  endsOn: string | null
  /** The last day `day` held, so that emptying the field and filling it again keeps the block's length. */
  heldDay: string
  allDay: boolean
  repeat: RepeatChoice
  before: string
  after: string
}

export const DEFAULT_BUFFER = "default"

/** An end before the start runs into the next day. */
const endDayOf = (day: string, from: number, to: number): string => (to < from ? addDays(day, 1) : day)

/** Another first day takes the last one with it, so the block keeps its length. */
export const onDay = (form: BusyForm, day: string): BusyForm => ({
  ...form,
  day,
  heldDay: day || form.heldDay,
  endsOn: form.endsOn && day && form.heldDay ? addDays(form.endsOn, daysBetween(form.heldDay, day)) : form.endsOn,
})

/** An existing block is edited at its series' own times; a new one starts on `day`. */
export function busyForm(busy: BusyWire | undefined, day: string, zone: string): BusyForm {
  if (!busy) {
    return { title: "", day, heldDay: day, lastDay: day, start: "13:00", end: "14:00", endsOn: null, allDay: false, repeat: "none", before: DEFAULT_BUFFER, after: DEFAULT_BUFFER }
  }
  const start = zoned(busy.seriesStart, zone)
  const end = zoned(busy.seriesEnd, zone)
  return {
    title: busy.title ?? "",
    day: start.day,
    heldDay: start.day,
    lastDay: zoned(Date.parse(busy.seriesEnd) - 1, zone).day,
    start: clock(start.minute),
    end: clock(end.minute),
    endsOn: busy.allDay || end.day === endDayOf(start.day, start.minute, end.minute) ? null : end.day,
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
  if (!form.day || form.endsOn === "" || from === undefined || to === undefined) return "Give a day, a start and an end"
  const endDay = form.endsOn ?? endDayOf(form.day, from, to)
  const start = instantAt(form.day, from, zone)
  const end = instantAt(endDay, to, zone)
  return Date.parse(end) > Date.parse(start) ? { start, end } : "The end must be after the start"
}

export function busyInput(form: BusyForm, was: BusyWire | undefined, zone: string): BusyInput | string {
  const times = timesOf(form, zone)
  if (typeof times === "string") return times
  const title = form.title.trim() || null
  return {
    // A title nobody edited is left out: the gateway may keep words this person is not shown (or is, and need not send back).
    ...(was && title === (was.title?.trim() || null) ? {} : { title }), ...times, allDay: form.allDay, repeat: repeatOf(form.repeat, was?.repeat),
    bufferBeforeMin: buffer(form.before), bufferAfterMin: buffer(form.after),
  }
}
