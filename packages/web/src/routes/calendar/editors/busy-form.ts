import type { BusyInput, BusyKindWire, BusyWire, RepeatWire } from "@/lib/calendar-api"
import { addDays, clock, daysBetween, instantAt, minuteOf, zoned } from "../time"

/* Blocked time as its editor holds it, and as the gateway is sent it. */

export type RepeatChoice = "none" | RepeatWire["freq"]

/** Whole days are Days off, whichever kind a row was made as. */
export type EditorKind = BusyKindWire | "days_off"

/** Where a new one opens: a day, and the times already filled in (a click or a drag on a slot of the grid). */
export interface Prefill {
  day: string
  /** Clock times in the calendar's zone. */
  start?: string
  end?: string
}

export interface BusyForm {
  title: string
  note: string
  day: string
  /** The last day of Days off. */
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

/** Which editor a stored row is opened in. */
export const editorKindOf = (busy: BusyWire): EditorKind => (busy.allDay ? "days_off" : busy.kind)

/** An end before the start runs into the next day. */
const endDayOf = (day: string, from: number, to: number): string => (to < from ? addDays(day, 1) : day)

/** Another first day takes the last one with it, so the block keeps its length. */
export const onDay = (form: BusyForm, day: string): BusyForm => ({
  ...form,
  day,
  heldDay: day || form.heldDay,
  endsOn: form.endsOn && day && form.heldDay ? addDays(form.endsOn, daysBetween(form.heldDay, day)) : form.endsOn,
})

/** The default length of what is made without an end: an hour. */
const HOUR = 60

function openedWith(prefill: Prefill | undefined): { start: string; end: string } {
  const start = prefill?.start ?? "13:00"
  if (prefill?.end) return { start, end: prefill.end }
  const from = minuteOf(start) ?? 13 * HOUR
  return { start, end: from + HOUR >= 24 * HOUR ? "23:55" : clock(from + HOUR) }
}

const blankForm = (day: string, kind: EditorKind, prefill: Prefill | undefined): BusyForm => ({
  title: "", note: "", day, heldDay: day, lastDay: day, endsOn: null, allDay: kind === "days_off", repeat: "none",
  before: DEFAULT_BUFFER, after: DEFAULT_BUFFER, ...openedWith(prefill),
})

function storedForm(busy: BusyWire, zone: string): BusyForm {
  const start = zoned(busy.seriesStart, zone)
  const end = zoned(busy.seriesEnd, zone)
  return {
    title: busy.title ?? "",
    note: busy.note ?? "",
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

/** An existing block is edited at its series' own times; a new one starts on the day, and at the times it was opened with. */
export const busyForm = (busy: BusyWire | undefined, day: string, zone: string, kind: EditorKind = "unavailable", prefill?: Prefill): BusyForm =>
  (busy ? storedForm(busy, zone) : blankForm(day, kind, prefill))

/** The stored rule while the frequency stays as it was, so its days and interval are not lost. */
function repeatOf(choice: RepeatChoice, was: RepeatWire | null | undefined): RepeatWire | null {
  if (choice === "none") return null
  return was?.freq === choice ? was : { freq: choice, interval: 1 }
}

const buffer = (value: string): number | null => (value === DEFAULT_BUFFER ? null : Number(value))

const wholeDays = (form: BusyForm): { start: string; end: string } | string =>
  (!form.day || form.lastDay < form.day ? "The last day is before the first" : { start: form.day, end: form.lastDay })

/** Timed values go as instants, so they are read the same whoever's zone the calendar keeps; whole days as dates. */
function timesOf(form: BusyForm, zone: string, kind: EditorKind, was: BusyWire | undefined): { start: string; end: string } | string {
  if (form.allDay) return wholeDays(form)
  const from = minuteOf(form.start)
  const to = minuteOf(form.end)
  if (!form.day || form.endsOn === "" || from === undefined || to === undefined) return "Give a day, a start and an end"
  const start = instantAt(form.day, from, zone)
  const end = instantAt(form.endsOn ?? endDayOf(form.day, from, to), to, zone)
  if (Date.parse(end) <= Date.parse(start)) return "The end must be after the start"
  return blockProblem(kind, { start, end }, zone, was) ?? { start, end }
}

const isAsStored = (start: string, end: string, was: BusyWire | undefined): boolean =>
  was !== undefined && Date.parse(start) === Date.parse(was.seriesStart) && Date.parse(end) === Date.parse(was.seriesEnd)

/** Whether the last moment of a block is on the day it starts. */
const oneDay = (start: string, end: string, zone: string): boolean => zoned(Date.parse(start), zone).day === zoned(Date.parse(end) - 1, zone).day

/** A Block time is one stretch of one day (it may end at midnight): it does not run into the next. One left as it is is not
 *  asked again, as a change of the calendar's zone may have put it across midnight. */
function blockProblem(kind: EditorKind, times: { start: string; end: string }, zone: string, was: BusyWire | undefined): string | undefined {
  if (kind !== "block" || isAsStored(times.start, times.end, was) || oneDay(times.start, times.end, zone)) return undefined
  return "A block of time ends on the day it starts: give an end after the start"
}

/** The title a Fixed event cannot be saved without, unless it is one whose title this person was never shown. */
function needsTitle(kind: EditorKind, form: BusyForm, was: BusyWire | undefined): boolean {
  return kind === "event" && form.title.trim() === "" && (!was || was.title !== null)
}

/** The note as sent: left out when it was not edited, so one this person was never shown is kept; null clears it. */
function noteInput(form: BusyForm, was: BusyWire | undefined): Pick<BusyInput, "note"> {
  const note = form.note.trim()
  if (!was) return note ? { note } : {}
  return note === (was.note?.trim() ?? "") ? {} : { note: note || null }
}

/** What a kind sends of its own: a Block time has no repeat and no buffers, a Fixed event the default buffers. Days off may repeat. */
function kindInput(kind: EditorKind, form: BusyForm, was: BusyWire | undefined): Pick<BusyInput, "repeat" | "bufferBeforeMin" | "bufferAfterMin"> {
  return {
    repeat: kind === "block" ? null : repeatOf(form.repeat, was?.repeat),
    bufferBeforeMin: kind === "unavailable" ? buffer(form.before) : null,
    bufferAfterMin: kind === "unavailable" ? buffer(form.after) : null,
  }
}

/** A title nobody edited is left out: the gateway may keep words this person is not shown (or is, and need not send back). */
function titleInput(form: BusyForm, was: BusyWire | undefined, days: boolean): Pick<BusyInput, "title"> {
  const title = form.title.trim() || null
  return days || (was && title === (was.title?.trim() || null)) ? {} : { title }
}

export function busyInput(form: BusyForm, was: BusyWire | undefined, zone: string, kind: EditorKind = "unavailable"): BusyInput | string {
  const times = timesOf(form, zone, kind, was)
  if (typeof times === "string") return times
  if (needsTitle(kind, form, was)) return "A fixed event needs a title"
  const days = kind === "days_off"
  return {
    ...(was || days ? {} : { kind: kind as BusyKindWire }),
    ...titleInput(form, was, days), ...noteInput(form, was), ...times, allDay: days, ...kindInput(kind, form, was),
  }
}
