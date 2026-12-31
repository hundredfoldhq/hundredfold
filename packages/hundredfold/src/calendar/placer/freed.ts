/**
 * Time that has opened since the calendar was last placed, and which placed work slides forward into it.
 *
 * A repair leaves every valid block where it is, so a gap somebody or a scheduler run left on purpose stays a gap. Time that
 * opens later is another matter: work finished early, a meeting cancelled, a Todo taken off. What was open after the last
 * placement is compared with what is open after this one, and only the difference is filled.
 */

import type { Calendar } from "./free.js"
import { intersect, merge, overlaps, subtract, within, without, type Span } from "./intervals.js"
import { fill, type Filling, type Job, type Placement, type Workload } from "./order.js"

/** The time in each schedule's hours that nothing held and no meeting's buffer kept free, by schedule, once a calendar was placed. */
export interface OpenTime {
  /** How far it was worked out: later time was not looked at, which is not to say it was taken. */
  until: number
  bySchedule: ReadonlyMap<string, readonly Span[]>
  /**
   * The earliest each Todo with an order could start, by its id; Infinity when it was given no time. Absent when there were no
   * orders. When it falls, the open time in front of that Todo is freed for it alone.
   */
  floors?: ReadonlyMap<string, number>
}

const ALWAYS: Span = { start: -Infinity, end: Infinity }

export function openTime(calendar: Calendar, work: Workload): OpenTime {
  const window = { start: calendar.earliest, end: calendar.horizonEnd }
  const bySchedule = new Map(calendar.snapshot.schedules.map(({ id }) =>
    [id, within(subtract(calendar.openSpans({ schedule: id }, true), work.spans), window)] as const))
  return { until: calendar.horizonEnd, bySchedule }
}

/** What is open now and was not `before`, by schedule. A schedule made since has none: no time in it was ever taken. */
export function freedSince(calendar: Calendar, work: Workload, before: OpenTime): Map<string, Span[]> {
  const freed = new Map<string, Span[]>()
  for (const [id, open] of openTime(calendar, work).bySchedule) {
    const was = before.bySchedule.get(id)
    const spans = was ? subtract(within(open, { start: calendar.earliest, end: before.until }), was) : []
    if (spans.length > 0) freed.set(id, spans)
  }
  return freed
}

/**
 * Where a block may go: from the first freed minute of each stretch of open time that has one, and where it is now. A stretch is
 * taken whole, freed or not, so a block that slides into a freed half hour runs on into the open time after it.
 */
function reachable(calendar: Calendar, job: Job, block: Span, rest: Workload, freed: readonly Span[]): Span[] {
  const open = within(subtract(calendar.openSpans({ schedule: job.todo.scheduleId }, false), rest.spans), { start: calendar.earliest, end: block.end })
  const stretches = open.flatMap((stretch) => {
    const first = freed.find((span) => overlaps(span, stretch))
    return first ? [{ start: Math.max(stretch.start, first.start), end: stretch.end }] : []
  })
  return merge([...stretches, block])
}

export interface Slide {
  job: Job
  block: Span
  /** The time work holds without this block. */
  rest: Workload
  /** What the Todo's other blocks hold of each day. */
  used: Map<string, number>
  freed: readonly Span[]
  until: number
}

/**
 * Where the block goes when freed time before it takes its work, or null to leave it. It goes whole where it can. Cut, it leaves no
 * piece shorter than the Todo's smallest block, which the next repair would only gather up again. The rules are a placement's own.
 */
export function slideForward(calendar: Calendar, { job, block, rest, used, freed, until }: Slide): { placed: Placement[]; work: Workload } | null {
  const avoid = merge([...job.avoid, ...without(ALWAYS, reachable(calendar, job, block, rest, freed))])
  const length = block.end - block.start
  const smallest = Math.min(job.minChunk, job.dailyCap ?? Infinity)
  const attempt = (minChunk: number, fits: (placed: readonly Placement[]) => boolean) => {
    const work = rest.copy()
    const filling: Filling = { job: { ...job, avoid, minChunk }, left: length, used: new Map(used) }
    const placed = fill(calendar, work, filling, until)
    return filling.left === 0 && placed.length > 0 && placed[0].start < block.start && fits(placed) ? { placed, work } : null
  }
  return attempt(length, (placed) => placed.length === 1)
    ?? (job.todo.noChunks ? null : attempt(job.minChunk, (placed) => placed.every((piece) => piece.end - piece.start >= smallest)))
}

/** The freed time once work has gone into some of it and left `from` behind. */
export function freedAfter(calendar: Calendar, freed: ReadonlyMap<string, readonly Span[]>, from: Span, work: Workload): Map<string, Span[]> {
  return new Map([...calendar.snapshot.schedules].map(({ id }) =>
    [id, subtract(merge([...(freed.get(id) ?? []), ...intersect(calendar.openSpans({ schedule: id }, true), [from])]), work.spans)] as const))
}
