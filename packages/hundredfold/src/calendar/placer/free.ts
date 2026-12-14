/**
 * The time that is, and is not, free (FR-021, FR-025, FR-029, FR-029a): the
 * owner's commitments as spans, and each schedule's hours as spans. Work blocks
 * are not here; they are what a placement pass changes.
 */

import { merge, without, type Span } from "./intervals.js"
import { expandBusy } from "./repeat.js"
import type { BufferOverride, PlacerSchedule, PlacerSnapshot } from "./types.js"
import { addDays, clockMin, toMin, weekdayOf, Zone } from "./zone.js"

/** Placement moves in whole steps of this (FR-029). */
export const GRID_MIN = 5

export const ceilGrid = (min: number) => Math.ceil(min / GRID_MIN) * GRID_MIN
export const floorGrid = (min: number) => Math.floor(min / GRID_MIN) * GRID_MIN

/** How far past today a dry run follows a deadline. */
export const MAX_DEADLINE_DAYS = 92

export interface Commitment extends Span {
  kind: "busy" | "external" | "override"
  /** Busy block or event id; the date for an override. */
  id: string
}

export interface Calendar {
  snapshot: PlacerSnapshot
  zone: Zone
  now: number
  /** The first grid step a new block may start on. */
  earliest: number
  today: string
  /** The end of the last day of the horizon: nothing is placed after it. */
  horizonEnd: number
  /** How far the spans here reach. */
  end: number
  commitments: Commitment[]
  /** Merged timed busy blocks and meetings. */
  meetings: Span[]
  /** Merged time off: all-day busy time and the hours an override took away. */
  away: Span[]
  /** Merged buffers around meetings. */
  buffers: Span[]
  /** Merged hours of one schedule; empty for one that does not exist. */
  scheduleSpans(scheduleId: string | null): Span[]
  /** Merged hours of every schedule together. */
  anyScheduleSpans(): Span[]
}

interface Timed extends Commitment, BufferOverride {
  allDay: boolean
}

function busyTimes(snapshot: PlacerSnapshot, zone: Zone, window: Span): Timed[] {
  const busy = expandBusy(snapshot.busy, zone, window).map(({ block, start, end }): Timed => ({
    kind: "busy",
    id: block.id,
    start,
    end,
    allDay: block.allDay,
    bufferBeforeMin: block.bufferBeforeMin,
    bufferAfterMin: block.bufferAfterMin,
  }))
  const external = snapshot.external
    .filter((event) => event.busy && !event.ignored)
    .map((event): Timed => ({ ...event, kind: "external", start: toMin(event.start), end: toMin(event.end) }))
    .filter((event) => event.start < window.end && event.end > window.start)
  return [...busy, ...external]
}

/** An override's ranges are what is left of its day; the rest of the day is off. */
function overrideExclusions(snapshot: PlacerSnapshot, zone: Zone): Commitment[] {
  return snapshot.overrides.flatMap((override) => {
    const day = { start: zone.startOfDay(override.date), end: zone.startOfDay(addDays(override.date, 1)) }
    const open = override.ranges.map(([from, to]) => ({
      start: zone.at(override.date, clockMin(from)),
      end: zone.at(override.date, clockMin(to)),
    }))
    return without(day, merge(open)).map((span): Commitment => ({ ...span, kind: "override", id: override.date }))
  })
}

function meetingBuffers(snapshot: PlacerSnapshot, meetings: readonly Timed[]): Span[] {
  const { beforeMeetingMin, afterMeetingMin } = snapshot.buffers
  return merge(meetings.flatMap((meeting) => [
    { start: meeting.start - (meeting.bufferBeforeMin ?? beforeMeetingMin), end: meeting.start },
    { start: meeting.end, end: meeting.end + (meeting.bufferAfterMin ?? afterMeetingMin) },
  ]))
}

/** One schedule's hours, date by date in its own zone. */
function hoursOf(schedule: PlacerSchedule, zone: Zone, window: Span): Span[] {
  const spans: Span[] = []
  const last = addDays(zone.dateOf(window.end), 1)
  for (let date = addDays(zone.dateOf(window.start), -1); date <= last; date = addDays(date, 1)) {
    for (const [from, to] of schedule.weekly[weekdayOf(date)] ?? []) {
      spans.push({ start: zone.at(date, clockMin(from)), end: zone.at(date, clockMin(to)) })
    }
  }
  return merge(spans)
}

function scheduleReader(snapshot: PlacerSnapshot, owner: Zone, window: Span) {
  const byId = new Map(snapshot.schedules.map((schedule) => [schedule.id, schedule]))
  const cache = new Map<string, Span[]>()
  const zones = new Map<string, Zone>([[owner.name, owner]])
  const zoneFor = (name: string) => zones.get(name) ?? zones.set(name, new Zone(name)).get(name)!
  const read = (scheduleId: string | null): Span[] => {
    const schedule = byId.get(scheduleId ?? snapshot.defaultScheduleId)
    if (!schedule) return []
    let spans = cache.get(schedule.id)
    if (!spans) {
      spans = hoursOf(schedule, zoneFor(schedule.timeZone ?? owner.name), window)
      cache.set(schedule.id, spans)
    }
    return spans
  }
  let any: Span[] | undefined
  return {
    scheduleSpans: read,
    anyScheduleSpans: () => (any ??= merge(snapshot.schedules.flatMap((schedule) => read(schedule.id)))),
  }
}

export function buildCalendar(snapshot: PlacerSnapshot, now: number): Calendar {
  const zone = new Zone(snapshot.timeZone)
  const today = zone.dateOf(now)
  const horizonEnd = zone.startOfDay(addDays(today, snapshot.settings.horizonDays))
  const end = Math.max(horizonEnd, zone.startOfDay(addDays(today, MAX_DEADLINE_DAYS)))
  const window = { start: zone.startOfDay(addDays(today, -1)), end }
  const timed = busyTimes(snapshot, zone, window)
  const meetings = timed.filter((time) => !time.allDay)
  const exclusions = overrideExclusions(snapshot, zone)
  const commitments: Commitment[] = [...timed, ...exclusions]
  return {
    snapshot,
    zone,
    now,
    earliest: ceilGrid(now),
    today,
    horizonEnd,
    end,
    commitments,
    meetings: merge(meetings),
    away: merge([...timed.filter((time) => time.allDay), ...exclusions]),
    buffers: meetingBuffers(snapshot, meetings),
    ...scheduleReader(snapshot, zone, window),
  }
}
