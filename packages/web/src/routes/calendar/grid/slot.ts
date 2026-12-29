import type { Prefill } from "../editors/busy-form"
import { addDays, clock, clockRange, DAY_MIN, dayLong, instantAt, zoned } from "../time"

/* A slot: a stretch of one day that somebody has pointed at on the empty hours of the grid, to make something there
 * (plan call C72). It is in the minutes of the day the grid draws, which is the reader's zone; the editors it opens take
 * the calendar's, so `slotPrefill` converts. */

export interface Slot {
  day: string
  /** Minutes of the day, on 15 minute steps. `end` may be 1440, the end of the day. */
  start: number
  end: number
}

export const SLOT_STEP = 15
/** What a click makes. A drag is as long as the quarter hours it covers, so it may be shorter: one of them, at least. */
export const CLICK_MIN = 30

const CELLS = DAY_MIN / SLOT_STEP

/** The quarter hour a minute of the day is in. */
const cellOf = (minute: number): number => Math.min(CELLS - 1, Math.max(0, Math.floor(minute / SLOT_STEP)))

/** A click: thirty minutes from the quarter hour under the pointer. The last quarter hour gives 23:30 to 24:00. */
export function clickSlot(day: string, minute: number): Slot {
  const start = Math.min(cellOf(minute) * SLOT_STEP, DAY_MIN - CLICK_MIN)
  return { day, start, end: start + CLICK_MIN }
}

/** A drag, up or down: the quarter hours from where it began to where it is, in the day it began in. */
export function dragSlot(day: string, from: number, to: number): Slot {
  const [first, last] = [cellOf(from), cellOf(to)].sort((a, b) => a - b) as [number, number]
  return { day, start: first * SLOT_STEP, end: (last + 1) * SLOT_STEP }
}

/** The slot moved by `minutes`, keeping its length and staying in its day. */
export function moveSlot(slot: Slot, minutes: number): Slot {
  const length = slot.end - slot.start
  const start = Math.min(DAY_MIN - length, Math.max(0, slot.start + minutes))
  return { ...slot, start, end: start + length }
}

/** The slot's end moved by `minutes`: at least one quarter hour long, and not past the end of the day. */
export function resizeSlot(slot: Slot, minutes: number): Slot {
  return { ...slot, end: Math.min(DAY_MIN, Math.max(slot.start + SLOT_STEP, slot.end + minutes)) }
}

/** The slot on the day `by` days along among the days shown, or where it is when that is past the first or the last. */
export function shiftSlotDay(slot: Slot, by: number, shown: readonly string[]): Slot {
  const at = shown.indexOf(slot.day)
  const next = shown[Math.min(shown.length - 1, Math.max(0, (at === -1 ? 0 : at) + by))]
  return next === undefined ? slot : { ...slot, day: next }
}

/** Where a slot begins when the keyboard asks for one: today from the next quarter hour, else the first working hour. */
export function firstSlot(shown: ReadonlyArray<{ day: string; isToday: boolean; work: Array<[number, number]> }>, nowMinute: number): Slot | null {
  const today = shown.find((day) => day.isToday)
  const target = today ?? shown[0]
  if (!target) return null
  const opens = target.work.length > 0 ? Math.min(...target.work.map((range) => range[0])) : 9 * 60
  const from = today ? Math.ceil(nowMinute / SLOT_STEP) * SLOT_STEP : opens
  return clickSlot(target.day, Math.min(from, DAY_MIN - CLICK_MIN))
}

/** `Fri 13 Dec · 09:30–10:00`, as the menu's heading and the slot's name say it. */
export const slotWords = (slot: Slot): string => `${dayLong(slot.day)}, ${clockRange(slot.start, slot.end)}`

/**
 * What the editors open with. The slot is in the reader's zone and `Prefill` in the calendar's, so a clock time is taken to
 * the instant the grid means and read again where the calendar is, on the day it falls there: the two may differ by hours,
 * and on a day the clocks change a time may not exist (it moves on, as the gateway reads it) or come twice. So the instants
 * go with the times, which alone could name the wrong one of the two. An end that is midnight where the calendar is reads
 * `24:00`, on the day that ends then.
 */
export function slotPrefill(slot: Slot, readerZone: string, calendarZone: string): Prefill {
  const from = instantAt(slot.day, slot.start, readerZone)
  let to = instantAt(slot.day, slot.end, readerZone)
  // Both ends in a stretch the clocks skip are read on, and may cross: an end is never before its start, which the editor would take for the next day.
  if (Date.parse(to) <= Date.parse(from)) to = new Date(Date.parse(from) + (slot.end - slot.start) * 60_000).toISOString()
  const start = zoned(from, calendarZone)
  const ends = zoned(to, calendarZone)
  const end = ends.minute === 0 ? { day: addDays(ends.day, -1), minute: DAY_MIN } : ends
  return { day: start.day, start: clock(start.minute), end: clock(end.minute), at: { start: from, end: to, endDay: end.day } }
}
