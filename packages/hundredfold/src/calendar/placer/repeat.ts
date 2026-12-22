/**
 * Repeating busy blocks as concrete occurrences. A repeat keeps its wall-clock
 * time across a daylight-saving change, so it is expanded date by date in the
 * owner's zone and never by adding 24 hours.
 */

import { overlaps, type Span } from "./intervals.js"
import type { PlacerBusyBlock, PlacerRepeat, Weekday } from "./types.js"
import { addDays, dayNumber, toMin, weekdayOf, Zone } from "../time.js"

export interface BusyOccurrence extends Span {
  block: PlacerBusyBlock
  /** Of a repeat: the day it starts, which is what `except` names to leave it out. */
  date?: string
}

/** Monday-based week index, so "every other week" counts calendar weeks. */
function weekNumber(date: string): number {
  return Math.floor((dayNumber(date) + 3) / 7)
}

function monthNumber(date: string): number {
  const [year, month] = date.split("-").map(Number)
  return year * 12 + month
}

function matchesWeekly(repeat: PlacerRepeat, first: string, date: string): boolean {
  const days: readonly (Weekday | number)[] = repeat.days?.length ? repeat.days : [weekdayOf(first)]
  return (weekNumber(date) - weekNumber(first)) % repeat.interval === 0 && days.includes(weekdayOf(date))
}

function matchesMonthly(repeat: PlacerRepeat, first: string, date: string): boolean {
  const day = (value: string) => Number(value.slice(8))
  const days: readonly (Weekday | number)[] = repeat.days?.length ? repeat.days : [day(first)]
  return (monthNumber(date) - monthNumber(first)) % repeat.interval === 0 && days.includes(day(date))
}

function matches(repeat: PlacerRepeat, first: string, date: string): boolean {
  if (repeat.freq === "weekly") return matchesWeekly(repeat, first, date)
  if (repeat.freq === "monthly") return matchesMonthly(repeat, first, date)
  return (dayNumber(date) - dayNumber(first)) % repeat.interval === 0
}

function expandOne(block: PlacerBusyBlock, repeat: PlacerRepeat, zone: Zone, window: Span): BusyOccurrence[] {
  const start = zone.local(toMin(block.start))
  const end = zone.local(toMin(block.end))
  const length = toMin(block.end) - toMin(block.start)
  const spanDays = dayNumber(end.date) - dayNumber(start.date)
  const from = addDays(zone.dateOf(window.start), -spanDays - 1)
  const lastShown = zone.dateOf(window.end)
  const last = repeat.until && repeat.until < lastShown ? repeat.until : lastShown
  const found: BusyOccurrence[] = []
  for (let date = from > start.date ? from : start.date; date <= last; date = addDays(date, 1)) {
    if (!matches(repeat, start.date, date) || repeat.except?.includes(date)) continue
    const opens = zone.at(date, start.minute)
    const closes = zone.at(addDays(date, spanDays), end.minute)
    // Both ends inside a skipped hour land on one instant; keep the block's length.
    found.push({ block, date, start: opens, end: closes > opens ? closes : opens + length })
  }
  return found.filter((occurrence) => overlaps(occurrence, window))
}

/** Every occurrence of `blocks` that touches `window`. */
export function expandBusy(blocks: readonly PlacerBusyBlock[], zone: Zone, window: Span): BusyOccurrence[] {
  return blocks.flatMap((block) => {
    if (block.repeat) return expandOne(block, block.repeat, zone, window)
    const span = { block, start: toMin(block.start), end: toMin(block.end) }
    return overlaps(span, window) ? [span] : []
  })
}
