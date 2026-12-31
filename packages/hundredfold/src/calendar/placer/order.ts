/**
 * Which Todo gets time first, and how its work is cut into blocks (FR-015,
 * FR-023, FR-024, FR-027, FR-038).
 */

import { ceilGrid, floorGrid, GRID_MIN, type Calendar, type Hours } from "./free.js"
import { insert, merge, subtract, within, type Span } from "./intervals.js"
import type { PlacerDate, PlacerSettings, PlacerTodo } from "./types.js"
import { addDays, clockMin, toMin } from "../time.js"

/** A Todo with its times resolved against the owner's zone. */
export interface Job {
  todo: PlacerTodo
  /** Remaining minutes. Only what is placed is rounded to the grid. */
  need: number
  minChunk: number
  dailyCap: number | null
  /** The start date (FR-015); -Infinity without one. */
  notBefore: number
  /** The deadline; a whole day ends at the next midnight. */
  dueAt: number | null
  hard: boolean
  /** True when the placer may give it time. */
  schedulable: boolean
  /** Auto-scheduled, but its sprint has not started: it would be given time were it live. */
  sprintWait: boolean
  /** Spans it may not be placed in (`PlacerTodo.avoid`). */
  avoid: readonly Span[]
  /** `PlacerTodo.preferred`, the time as minutes after midnight. */
  preferred: { clock: number; flexMin: number } | null
  /** `PlacerTodo.keeps`: the time its preview showed. */
  keeps: readonly Span[]
  /** `notBefore` is where an order lets it start, and that is what holds it back (after.ts). */
  ordered?: true
}

function startsAt(calendar: Calendar, start: PlacerDate): number {
  return "at" in start ? toMin(start.at) : calendar.zone.startOfDay(start.date)
}

/** The instant a due date ends; a whole day ends at the next midnight. */
export function endsAt(calendar: Calendar, due: PlacerDate): number {
  return "at" in due ? toMin(due.at) : calendar.zone.startOfDay(addDays(due.date, 1))
}

/** The shortest block a Todo's work is cut into, before a daily cap makes it shorter. */
export const minChunkOf = (todo: PlacerTodo, settings: PlacerSettings): number =>
  Math.max(GRID_MIN, ceilGrid(todo.minChunkMin ?? settings.defaultMinChunkMin))

export const dailyCapOf = (todo: PlacerTodo): number | null => (todo.dailyCapMin === null ? null : floorGrid(todo.dailyCapMin))

/** Auto-scheduled and open, with no fixed time of its own: work the placer would give time. */
const wantsTime = (todo: PlacerTodo): boolean => todo.autoSchedule && !todo.closed && !todo.fixed

/** The flex that means any time that day (as `preferred-time.ts` has it; the placer imports nothing beyond itself). */
const ANY_TIME_FLEX = 1440

/** Any time that day (1440) is no time of day to aim at: the Todo is placed as one with no preferred time is, and the clock it holds is not read. */
const preferredOf = (todo: PlacerTodo): Job["preferred"] =>
  (todo.preferred && !todo.fixed && todo.preferred.flexMin < ANY_TIME_FLEX ? { clock: clockMin(todo.preferred.time), flexMin: todo.preferred.flexMin } : null)

export function makeJob(calendar: Calendar, todo: PlacerTodo): Job {
  const { settings } = calendar.snapshot
  const estimate = todo.estimateMin ?? settings.defaultEstimateMin
  return {
    todo,
    need: Math.max(0, estimate - todo.progressMin),
    minChunk: minChunkOf(todo, settings),
    dailyCap: dailyCapOf(todo),
    notBefore: todo.start ? startsAt(calendar, todo.start) : -Infinity,
    dueAt: todo.deadline ? endsAt(calendar, todo.deadline.due) : null,
    hard: todo.deadline?.kind === "hard",
    schedulable: wantsTime(todo) && todo.sprintWait === undefined,
    sprintWait: wantsTime(todo) && todo.sprintWait !== undefined,
    avoid: merge((todo.avoid ?? []).map((span) => ({ start: toMin(span.start), end: toMin(span.end) }))),
    preferred: preferredOf(todo),
    keeps: merge((todo.keeps ?? []).map((span) => ({ start: toMin(span.start), end: toMin(span.end) }))),
  }
}

/** The instant a job with a preferred time is aimed at on `date`. */
export const aimOn = (calendar: Calendar, job: Job, date: string): number => calendar.zone.at(date, job.preferred!.clock)

/** The part of FR-027's order that is a job's turn: hard deadlines at risk, then the soonest deadline, then priority. */
export function byTurn(urgent: ReadonlySet<string>): (a: Job, b: Job) => number {
  const rank = (job: Job) => (urgent.has(job.todo.id) ? 0 : 1)
  const due = (job: Job) => job.dueAt ?? Number.MAX_SAFE_INTEGER
  return (a, b) => rank(a) - rank(b) || due(a) - due(b) || b.todo.priority - a.todo.priority
}

/** Age, and the id to settle the rest so two runs agree. */
export const byAge = (a: Job, b: Job): number => toMin(a.todo.createdAt) - toMin(b.todo.createdAt) || a.todo.id.localeCompare(b.todo.id)

/** FR-027: a job's turn, then its age. */
export function byUrgency(urgent: ReadonlySet<string>): (a: Job, b: Job) => number {
  const turn = byTurn(urgent)
  return (a, b) => turn(a, b) || byAge(a, b)
}

/** The time work blocks hold, bare and with the gap between blocks around each. */
export class Workload {
  readonly spans: Span[] = []
  readonly padded: Span[] = []

  constructor(readonly gap: number) {}

  add(span: Span): void {
    insert(this.spans, span)
    insert(this.padded, { start: span.start - this.gap, end: span.end + this.gap })
  }

  /** A copy that takes more work without changing this one. */
  copy(): Workload {
    const copy = new Workload(this.gap)
    copy.spans.push(...this.spans.map((span) => ({ ...span })))
    copy.padded.push(...this.padded.map((span) => ({ ...span })))
    return copy
  }
}

/** Where a block was found, which is what its reason says. */
export type TierName = "schedule" | "buffer" | "outside" | "anytime"

interface Tier {
  name: TierName
  hours: Hours
  from: number
  to: number
  /** False where a hard deadline may use buffer time: meetings, gaps and breaks (FR-025). */
  buffered: boolean
}

/**
 * A hard deadline may leave its schedule only when the deadline is within reach:
 * with weeks still to come after `until`, there is no call to (FR-024).
 */
export function mayStretch(job: Job, until: number): job is Job & { dueAt: number } {
  return job.hard && job.dueAt !== null && job.dueAt <= until
}

/**
 * Where to look, in order. A hard deadline tries its own schedule, then the
 * buffer time inside it, then the owner's other schedules, then any free time
 * before the deadline (FR-024); only then does it run late, like a soft one.
 */
function tiersFor(calendar: Calendar, job: Job, until: number): Tier[] {
  const own = { schedule: job.todo.scheduleId }
  const from = Math.max(calendar.earliest, job.notBefore)
  const inside = (name: TierName, start: number, end: number): Tier => ({ name, hours: own, from: start, to: end, buffered: true })
  if (!mayStretch(job, until)) return [inside("schedule", from, until)]
  const due = job.dueAt
  return [
    inside("schedule", from, due),
    { ...inside("buffer", from, due), buffered: false },
    { name: "outside", hours: "any", from, to: due, buffered: false },
    { name: "anytime", hours: "all", from, to: due, buffered: false },
    inside("schedule", Math.max(from, due), until),
  ]
}

/** A day cap counts whole local days, so no block may cross midnight. */
function byDay(calendar: Calendar, spans: readonly Span[]): Span[] {
  const pieces: Span[] = []
  for (const span of spans) {
    let start = span.start
    while (start < span.end) {
      const midnight = calendar.zone.startOfDay(addDays(calendar.zone.dateOf(start), 1))
      pieces.push({ start, end: Math.min(span.end, midnight) })
      start = midnight
    }
  }
  return pieces
}

function freeSpans(calendar: Calendar, work: Workload, tier: Tier): Span[] {
  if (tier.to <= tier.from) return []
  const open = within(calendar.openSpans(tier.hours, tier.buffered), { start: tier.from, end: tier.to })
  return byDay(calendar, subtract(open, tier.buffered ? work.padded : work.spans))
}

/** Work that runs up to `at` with no break in it. */
function chainBefore(work: Workload, at: number, breakMin: number): { length: number; end: number } {
  let length = 0
  let edge = at
  let end = at
  for (let i = work.spans.length - 1; i >= 0; i--) {
    const span = work.spans[i]
    if (span.start >= at) continue
    if (edge - span.end >= breakMin) break
    if (length === 0) end = span.end
    length += span.end - span.start
    edge = span.start
  }
  return { length, end }
}

/** Work that starts at the next block after `at` and runs on with no break. */
function chainAfter(work: Workload, at: number, breakMin: number): { length: number; start: number } | null {
  const first = work.spans.findIndex((span) => span.start >= at)
  if (first < 0) return null
  let length = 0
  let edge = work.spans[first].start
  for (let i = first; i < work.spans.length && work.spans[i].start - edge < breakMin; i++) {
    length += work.spans[i].end - work.spans[i].start
    edge = work.spans[i].end
  }
  return { length, start: work.spans[first].start }
}

/**
 * Whether a block put at `span` would run on past the stretch of work a break is owed after (FR-025). Alone, a block
 * may be as long as `single`: one that cannot be cut is as long as its work.
 */
export function owesBreak(calendar: Calendar, work: Workload, span: Span, single: number): boolean {
  const { breakAfterMin, breakMin } = calendar.snapshot.buffers
  if (breakAfterMin === null || breakMin === null) return false
  const before = chainBefore(work, span.start, breakMin)
  const after = chainAfter(work, span.end, breakMin)
  const joined = before.length + (after !== null && after.start - span.end < breakMin ? after.length : 0)
  const length = span.end - span.start
  return joined > 0 ? joined + length > breakAfterMin : length > Math.max(breakAfterMin, single)
}

/** The part of `window` a block may use once the break rule is applied (FR-025). */
function restedWindow(calendar: Calendar, work: Workload, window: Span, minimum: number): Span {
  const { breakAfterMin, breakMin } = calendar.snapshot.buffers
  if (breakAfterMin === null || breakMin === null) return window
  const before = chainBefore(work, window.start, breakMin)
  const tired = before.length > 0 && before.length + minimum > breakAfterMin
  const start = tired ? ceilGrid(before.end + breakMin) : window.start
  const worked = tired ? 0 : before.length
  const longest = worked === 0 ? Math.max(breakAfterMin, minimum) : breakAfterMin - worked
  const end = Math.min(window.end, start + longest)
  const next = chainAfter(work, start, breakMin)
  const joins = next !== null && next.start < end + breakMin && worked + (end - start) + next.length > breakAfterMin
  return { start, end: joins ? Math.min(end, next.start - breakMin) : end }
}

export interface Placement extends Span {
  tier: TierName
  /** For a job with a preferred time: where it was aimed at that day, and whether the block's start is within how far it may move. */
  aimed?: { at: number; within: boolean }
  /** Put where the Todo's preview showed it. */
  kept?: boolean
}

/** One job being filled: what is left of it, and what each day already holds. */
export interface Filling {
  job: Job
  left: number
  used: Map<string, number>
}

function capLeft(calendar: Calendar, { job, used }: Filling, at: number): number {
  return job.dailyCap === null ? Infinity : job.dailyCap - (used.get(calendar.zone.dateOf(at)) ?? 0)
}

/** The next block of `filling` that fits in `span`, if any. */
function nextChunk(calendar: Calendar, work: Workload, filling: Filling, span: Span, rested: boolean): Span | null {
  const { job, left } = filling
  // The final remainder may be short (FR-023), and so may a block a cap smaller than the chunk allows.
  const minimum = job.todo.noChunks ? left : Math.min(job.minChunk, left, job.dailyCap ?? Infinity)
  // One block longer than a stretch of work cannot take a break.
  const unbreakable = job.todo.noChunks && left > (calendar.snapshot.buffers.breakAfterMin ?? Infinity)
  const open = { start: span.start, end: floorGrid(span.end) }
  const window = unbreakable || !rested ? open : restedWindow(calendar, work, open, minimum)
  const size = floorGrid(Math.min(left, window.end - window.start, capLeft(calendar, filling, span.start)))
  return size > 0 && size >= minimum ? { start: window.start, end: window.start + size } : null
}

function fillSpan(calendar: Calendar, work: Workload, filling: Filling, span: Span, rested: boolean): Span[] {
  const blocks: Span[] = []
  let cursor = ceilGrid(span.start)
  while (filling.left > 0 && cursor < span.end) {
    const block = nextChunk(calendar, work, filling, { start: cursor, end: span.end }, rested)
    if (!block) break
    const day = calendar.zone.dateOf(block.start)
    filling.used.set(day, (filling.used.get(day) ?? 0) + block.end - block.start)
    filling.left -= block.end - block.start
    work.add(block)
    blocks.push(block)
    cursor = ceilGrid(block.end + (rested ? work.gap : 0))
  }
  return blocks
}

/**
 * Two placements that may be written as one block: they touch on one day, and
 * not at a hard deadline, past which the stretched rules of the first stop.
 */
function touching(calendar: Calendar, job: Job, last: Span, next: Span): boolean {
  if (last.end !== next.start || (job.hard && next.start === job.dueAt)) return false
  return calendar.zone.dateOf(last.start) === calendar.zone.dateOf(next.start)
}

/** Blocks of one job that touch are one block; it is named for the tier that had to stretch. */
function joined(calendar: Calendar, job: Job, placed: Placement[]): Placement[] {
  const blocks: Placement[] = []
  for (const next of placed.sort((a, b) => a.start - b.start)) {
    const last = blocks[blocks.length - 1]
    if (last && touching(calendar, job, last, next)) {
      last.end = next.end
      if (last.aimed && next.aimed) last.aimed = { at: last.aimed.at, within: last.aimed.within && next.aimed.within }
      if (last.tier === "schedule") last.tier = next.tier
      if (!next.kept) delete last.kept
    } else blocks.push({ ...next })
  }
  return blocks
}

/**
 * The block of `filling` nearest `aim` in `span`: aimed at its start, which is `aim` where it fits, else the closest start before
 * it that does, or the span's first. A block as long as the work wants (or as long as the breaks allow) is chosen over a shorter
 * one nearer `aim`, which would leave the rest of the work to be cut into a second block.
 */
function nearestIn(calendar: Calendar, work: Workload, filling: Filling, span: Span, target: { aim: number; rested: boolean }): Span | null {
  const { aim, rested } = target
  const low = ceilGrid(span.start)
  const high = floorGrid(span.end)
  if (high <= low) return null
  const wanted = floorGrid(Math.min(filling.left, capLeft(calendar, filling, span.start)))
  let first: Span | null = null
  for (let start = Math.min(Math.max(floorGrid(aim), low), high - GRID_MIN); start >= low; start -= GRID_MIN) {
    const block = nextChunk(calendar, work, filling, { start, end: span.end }, rested)
    if (!block) continue
    if (block.end - block.start >= wanted) return block
    first ??= block
  }
  return first
}

/** What is left of a span once `block` is placed in it, and the gap that goes beside a block. */
function aroundBlock(span: Span, block: Span, gap: number): Span[] {
  return [{ start: span.start, end: block.start - gap }, { start: ceilGrid(block.end + gap), end: span.end }].filter((rest) => rest.end > rest.start)
}

/**
 * Places a job with a preferred time: day by day, each block as near the time of day it is aimed at as free time allows, earlier
 * or later whichever is nearer and earlier on a tie. Where nothing is free within how far it may move, the nearest free time
 * that day takes it; a day with none leaves the work to the next. Time only goes where `fillSpan` would have put it.
 */
function fillAround(calendar: Calendar, work: Workload, filling: Filling, spans: readonly Span[], rested: boolean): Placement[] {
  const placed: Placement[] = []
  const { job } = filling
  const days = new Map<string, Span[]>()
  for (const span of spans) days.set(calendar.zone.dateOf(span.start), [...(days.get(calendar.zone.dateOf(span.start)) ?? []), span])
  for (const [date, free] of days) {
    const aim = aimOn(calendar, job, date)
    let open = free
    while (filling.left > 0) {
      const options = open.flatMap((span) => {
        const block = nearestIn(calendar, work, filling, span, { aim, rested })
        return block ? [{ span, block }] : []
      })
      if (options.length === 0) break
      const distance = (block: Span) => Math.abs(block.start - aim)
      const { span, block } = options.reduce((best, next) =>
        distance(next.block) < distance(best.block) || (distance(next.block) === distance(best.block) && next.block.start < best.block.start) ? next : best)
      const day = calendar.zone.dateOf(block.start)
      filling.used.set(day, (filling.used.get(day) ?? 0) + block.end - block.start)
      filling.left -= block.end - block.start
      work.add(block)
      placed.push({ ...block, tier: "schedule", aimed: { at: aim, within: distance(block) <= job.preferred!.flexMin } })
      open = [...open.filter((other) => other !== span), ...aroundBlock(span, block, rested ? work.gap : 0)]
    }
  }
  return placed
}

/**
 * The time a job's preview showed, when all of it is still free: the work goes there, as much of it as is left. A preview that was
 * moved, or time that has since been taken, gives none of it, and the work is placed as any other is (the pass does this at the job's own turn).
 */
export function keepPreview(calendar: Calendar, work: Workload, filling: Filling, until: number): Placement[] {
  const { job } = filling
  if (job.keeps.length === 0) return []
  const free = subtract(freeSpans(calendar, work, tiersFor(calendar, job, until)[0]), job.avoid)
  if (!job.keeps.every((span) => free.some((room) => room.start <= span.start && span.end <= room.end))) return []
  const placed: Placement[] = []
  for (const span of job.keeps) {
    const size = floorGrid(Math.min(filling.left, span.end - span.start, capLeft(calendar, filling, span.start)))
    if (size <= 0) continue
    const block = { start: span.start, end: span.start + size }
    const day = calendar.zone.dateOf(block.start)
    filling.used.set(day, (filling.used.get(day) ?? 0) + size)
    filling.left -= size
    work.add(block)
    placed.push({ ...block, tier: "schedule", kept: true })
  }
  return placed
}

/** Places what is left of a job in the earliest free time, up to `until`. */
export function fill(calendar: Calendar, work: Workload, filling: Filling, until: number): Placement[] {
  const placed: Placement[] = []
  for (const tier of tiersFor(calendar, filling.job, until)) {
    if (filling.left <= 0) break
    const free = subtract(freeSpans(calendar, work, tier), filling.job.avoid)
    if (filling.job.preferred) {
      placed.push(...fillAround(calendar, work, filling, free, tier.buffered).map((block) => ({ ...block, tier: tier.name })))
      continue
    }
    for (const span of free) {
      const blocks = fillSpan(calendar, work, filling, span, tier.buffered)
      placed.push(...blocks.map((block) => ({ ...block, tier: tier.name })))
    }
  }
  return joined(calendar, filling.job, placed)
}
