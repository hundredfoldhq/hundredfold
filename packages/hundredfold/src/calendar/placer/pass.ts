/**
 * One placement over the whole calendar (plan §2). Repair and replan differ
 * only in which movable blocks are let go before the free time is filled.
 *
 * Never moved: a block that has started (FR-031), a pinned block (FR-022,
 * SC-007), one with work marked done, and one whose Todo the snapshot does not
 * know. Two things still change what a person set: a fixed block follows its
 * Todo's fixed time, and a closed Todo loses its future blocks (FR-028). Those a
 * done one had before they began are not in the snapshot: they stay (done-ahead.ts).
 */

import { afterOf, atTurn, brokenIn, fillAhead, floorsOf, goingAhead, goTogether, heldBack, inTurn, latestEnd, openedBy, toLetGo, untilFor, untilKept, withOpened, type After, type Floor, type Round } from "./after.js"
import { ceilGrid, GRID_MIN, type Calendar } from "./free.js"
import { freedAfter, freedSince, openTime, slideForward, type OpenTime } from "./freed.js"
import { covers, overlaps, type Span } from "./intervals.js"
import { aimOn, fill, keepPreview, makeJob, mayStretch, owesBreak, Workload, type Filling, type Job, type Placement } from "./order.js"
import type { BlockSource, PlaceMode, PlacerBlock } from "./types.js"
import { formatClock, formatDay, toMin, weekdayOf } from "../time.js"

const DAY_MIN = 24 * 60

/** Why a closed Todo's blocks go, as the change that took them says it. */
export const TODO_CLOSED = "Todo closed"

/** Why a block under way ends when its Todo is finished. */
export const TODO_FINISHED = "Its Todo was finished early"

export interface PlanBlock extends Span {
  /** null for a block this pass adds. */
  id: string | null
  todoId: string
  source: BlockSource
  pinned: boolean
  doneMin: number
  record?: true
  /** One the snapshot says to add as it is, which nothing moves. */
  stands?: true
  /** Why this pass placed or changed it; null for a block left as it was. */
  reason: string | null
}

export interface Released {
  block: PlanBlock
  reason: string
}

export interface Pass {
  /** The calendar after the pass, past blocks included. */
  blocks: PlanBlock[]
  released: Released[]
  /** Work that found no time, by Todo. */
  left: Map<string, number>
  jobs: Job[]
  /** What nothing holds once the pass is done, for the next one to tell what has opened since. */
  open: OpenTime
  /** Where each later one of an order could start. Absent with no orders. */
  floors?: ReadonlyMap<string, Floor>
  /** How many times the calendar was placed to keep its orders: once, unless placing it broke one. */
  rounds: number
  /** With orders: of those with work left, the ones an order keeps without it, and the earlier ones each waits for. */
  waits?: ReadonlyMap<string, readonly string[]>
}

export interface PassOptions {
  mode: PlaceMode
  /** Hard deadlines at risk, which go first (FR-027). */
  urgent: ReadonlySet<string>
  /** How far a job may be placed. */
  until: (job: Job) => number
  /** A repair's: what was open once the calendar was last placed. Work slides forward into what has opened since; without it none does. */
  openBefore?: OpenTime
  /** What an earlier pass over this calendar left. Absent on the first, which takes the snapshot's blocks and adds its standing ones. */
  from?: readonly PlanBlock[]
  /** A plan made afresh, which adds none of the snapshot's standing blocks: what deadline states are read from. */
  fresh?: true
}

interface State {
  calendar: Calendar
  options: PassOptions
  work: Workload
  kept: PlanBlock[]
  released: Released[]
  /** Blocks of open Todos this pass may move, by Todo, in time order. */
  movable: Map<string, PlanBlock[]>
  /** Every job, in the order it is given time. */
  jobs: readonly Job[]
  /** The calendar's orders, when it has any. */
  after?: After
  /** The blocks in `movable`, once they are all in it. */
  moves: ReadonlySet<PlanBlock>
}

/** The job as its orders let it be placed at this moment. */
const ordered = (state: State, job: Job): Job => (state.after ? heldBack(state.after, job, state.kept) : job)

const until = (state: State, job: Job): number => untilFor(state.calendar, job, state.options.until(job))

/** The blocks the pass may move, as the orders are asked about them. */
const standing = (state: State) => ({ kept: state.kept, movable: state.moves })

/** The latest a job may end for what comes after it and stays put, while all it holds is in front of that; else Infinity. */
function aheadOf(state: State, job: Job, blocks: readonly PlanBlock[]): number {
  if (!state.after) return Infinity
  const latest = latestEnd(state.after, job.todo.id, standing(state))
  if (latest === Infinity || blocks.some((block) => unfinished(state.calendar, block) && block.end > latest)) return Infinity
  return goTogether(state.after, job, state.jobs, standing(state), (member, taken) => probe(state, member, taken)) ? latest : Infinity
}

/**
 * The time work blocks hold, to begin with only what is reserved for repeating Todos' occurrences that are not Todos yet:
 * it is taken as the fixed block they will have, so nothing is planned there, and nothing moves when their Todos arrive.
 */
function workloadOf(calendar: Calendar): Workload {
  const work = new Workload(calendar.snapshot.buffers.betweenBlocksMin)
  calendar.reserved.forEach((span) => work.add(span))
  return work
}

/** The time these blocks hold. Those ended within the last day count too: a break or a gap is still owed after them (FR-025). */
function workOf(calendar: Calendar, blocks: readonly PlanBlock[]): Workload {
  const work = workloadOf(calendar)
  blocks.filter((block) => block.end > calendar.now - DAY_MIN).forEach((block) => work.add(block))
  return work
}

/** A block that has not ended still counts toward the plan. */
export function unfinished(calendar: Calendar, block: Span): boolean {
  return block.end > calendar.now
}

/** Minutes of a Todo's work its unfinished blocks hold. */
export function plannedMin(calendar: Calendar, blocks: readonly PlanBlock[]): number {
  return blocks
    .filter((block) => unfinished(calendar, block))
    .reduce((sum, block) => sum + Math.max(0, block.end - block.start - block.doneMin), 0)
}

export function toPlanBlock(block: PlacerBlock): PlanBlock {
  const { id, todoId, source, pinned, doneMin, record } = block
  return { id, todoId, source, pinned, doneMin, record, start: toMin(block.start), end: toMin(block.end), reason: null }
}

function keep(state: State, block: PlanBlock): void {
  state.kept.push(block)
  if (unfinished(state.calendar, block)) state.work.add(block)
}

function release(state: State, block: PlanBlock, reason: string): void {
  state.released.push({ block, reason })
}

/**
 * Why a Todo's blocks that may move are let go outright. Work carried from a sprint that closed keeps the blocks it had;
 * what was put in a sprint that has not started never had a right to any.
 */
function noLongerHis({ todo, sprintWait }: Job): string | null {
  if (todo.fixed) return "Covered by its fixed time"
  // Only work the placer would give time: one no longer auto-scheduled keeps its blocks, as it does without a sprint.
  return sprintWait && todo.sprintWait === "planned" ? "Its sprint has not started" : null
}

/** A block a person placed or pinned, which only a person moves. */
export const handPlaced = (block: { source: BlockSource; pinned: boolean }): boolean =>
  block.source === "person" || (block.pinned && block.source !== "fixed")

/** A closed Todo's future block goes, unless its Todo is only planned elsewhere and a person placed this one. */
function leaveWithTodo(state: State, block: PlanBlock, job: Job): void {
  if (job.todo.keepsHandPlaced && handPlaced(block)) return keep(state, block)
  release(state, block, TODO_CLOSED)
}

/** A block under way when its Todo was finished ends then: the rest of its time is free, and what is left is when it was worked on. */
function endedWithTodo({ calendar }: State, block: PlanBlock, { todo }: Job): PlanBlock {
  return todo.finished && block.start < calendar.earliest && block.end > calendar.earliest
    ? { ...block, end: calendar.earliest, reason: TODO_FINISHED } : block
}

/** Sorts one existing block into kept, released or movable. */
function triage(state: State, block: PlanBlock, job: Job | undefined): void {
  if (!job) return keep(state, block)
  // A fixed time's own blocks are settled by `placeFixed`.
  if (block.source === "fixed") return
  if (block.start < state.calendar.now) return keep(state, endedWithTodo(state, block, job))
  if (job.todo.closed) return leaveWithTodo(state, block, job)
  if (block.pinned || block.source === "google" || block.doneMin > 0) return keep(state, block)
  const gone = noLongerHis(job)
  if (gone) return release(state, block, gone)
  state.movable.set(block.todoId, [...(state.movable.get(block.todoId) ?? []), block])
}

function addFixed(state: State, job: Job, want: Span): void {
  keep(state, { ...want, id: null, todoId: job.todo.id, source: "fixed", pinned: true, doneMin: 0, reason: "Fixed time" })
}

/** Where a fixed-time Todo's one block belongs, if it has a fixed time at all. */
function fixedSpan(job: Job): Span | null {
  const { todo } = job
  if (todo.closed || !todo.fixed) return null
  const start = toMin(todo.fixed.start)
  return { start, end: start + todo.fixed.durationMin }
}

function goneReason({ todo }: Job): string {
  if (todo.closed) return TODO_CLOSED
  return todo.fixed ? "Fixed time changed" : "Fixed time cleared"
}

/**
 * Which of a Todo's fixed blocks stands for its fixed time: the exact one; else
 * a running one the new time overlaps, or one of the same start now made to
 * last past `now`; else the first not started. An ended block keeps its start.
 */
function currentFixed(own: readonly PlanBlock[], want: Span, now: number): PlanBlock | undefined {
  const stillOn = (block: PlanBlock) => block.end > now || (block.start === want.start && want.end > now)
  return (
    own.find((block) => block.start === want.start && block.end === want.end) ??
    own.find((block) => block.start < now && overlaps(block, want) && stillOn(block)) ??
    own.find((block) => block.start >= now)
  )
}

/** A fixed block somebody marked done before its end: it was cut there, with all of its time counted. */
const doneEarly = (block: PlanBlock, want: Span): boolean =>
  block.start === want.start && block.end < want.end && block.doneMin >= want.end - want.start

function settleFixed(state: State, job: Job, current: PlanBlock, want: Span): void {
  const { now } = state.calendar
  if ((current.start === want.start && current.end === want.end) || doneEarly(current, want)) keep(state, current)
  else if (want.end > now || current.start < now) keep(state, { ...current, ...want, reason: "Fixed time changed" })
  else release(state, current, goneReason(job))
}

/** A fixed block that ended with nothing done, left behind by a Todo whose fixed time has been cleared. */
function missedAfterClearing({ todo }: Job, block: PlanBlock, now: number): boolean {
  return !todo.closed && !todo.fixed && block.end <= now && block.doneMin === 0
}

/** A fixed-time Todo has exactly one block, at its time (FR-012). */
function placeFixed(state: State, job: Job, own: PlanBlock[]): void {
  const { now } = state.calendar
  const want = fixedSpan(job)
  const current = want ? currentFixed(own, want, now) : undefined
  for (const block of own.filter((other) => other !== current)) {
    // Other started blocks are history: kept even when the fixed time has since changed, unless the fixed time was cleared
    // and the block is over with no work on it: that is a missed slot the Todo no longer holds, not a record.
    if (block.start < now && !missedAfterClearing(job, block, now)) keep(state, endedWithTodo(state, block, job))
    else release(state, block, goneReason(job))
  }
  if (!want) return
  if (current) settleFixed(state, job, current, want)
  else if (want.end > now) addFixed(state, job, want)
}

const REPLANNED = "Re-planned"
const LATE = "Was after its deadline"
const MEETING_CLASH = "Overlapped a meeting or busy time"
const AWAY_CLASH = "Overlapped days off"

/** Why a block can no longer stay where it is, whatever else it obeys. */
function collision(state: State, block: Span): string | null {
  const hits = (spans: readonly Span[]) => spans.some((span) => overlaps(span, block))
  if (hits(state.calendar.meetings)) return MEETING_CLASH
  if (hits(state.calendar.away)) return AWAY_CLASH
  if (hits(state.calendar.reserved)) return "Overlapped the time a repeating Todo is reserved"
  if (hits(state.work.spans)) return "Overlapped another block"
  return null
}

/** The rules a placed block obeys beyond not colliding (FR-015, FR-021, FR-024, FR-025). */
function brokenRule(state: State, job: Job, block: Span): string | null {
  const { calendar } = state
  if (block.start < job.notBefore) return "Was before the start date"
  if (mayStretch(job, state.options.until(job)) && block.end <= job.dueAt) return null
  // Hours past the window were never worked out, so there is nothing to judge by.
  if (block.end > calendar.end) return null
  if (!covers(calendar.scheduleSpans(job.todo.scheduleId), block)) return "Was outside its schedule"
  if (calendar.buffers.some((span) => overlaps(span, block))) return "Was in a meeting's buffer"
  return null
}

function isFrozen(calendar: Calendar, block: Span): boolean {
  return block.start < calendar.now + calendar.snapshot.settings.freezeWindowMin
}

function dayUse(calendar: Calendar, blocks: readonly PlanBlock[]): Map<string, number> {
  const used = new Map<string, number>()
  for (const block of blocks) {
    // A block that ended counts only for what was done in it, and one marked done early for no more than it lasted.
    const length = block.end - block.start
    const minutes = unfinished(calendar, block) ? length : Math.min(length, block.doneMin)
    const day = calendar.zone.dateOf(block.start)
    used.set(day, (used.get(day) ?? 0) + minutes)
  }
  return used
}

const ownBlocks = (state: State, job: Job) => state.kept.filter((block) => block.todoId === job.todo.id)

function overCap(state: State, job: Job, block: Span): boolean {
  if (job.dailyCap === null) return false
  const used = dayUse(state.calendar, ownBlocks(state, job)).get(state.calendar.zone.dateOf(block.start)) ?? 0
  return used + block.end - block.start > job.dailyCap
}

/** Why a movable block is let go, or null to keep it. */
function verdict(state: State, job: Job, block: PlanBlock): string | null {
  const hit = collision(state, block)
  // A Todo that is not auto-scheduled is not placed again, so a meeting, Unavailable time or Days off landing on its block
  // would only lose it: it stays, and the clash is listed under At risk (plan call C63).
  if ((hit === MEETING_CLASH || hit === AWAY_CLASH) && !job.todo.autoSchedule) return null
  // Inside the freeze window only a collision moves a block (FR-026).
  if (hit || isFrozen(state.calendar, block)) return hit
  // A Todo no longer auto-scheduled keeps its blocks as they are.
  if (!job.schedulable) return null
  if (state.options.mode === "replan") return REPLANNED
  return brokenRule(state, job, block) ?? (overCap(state, job, block) ? "Was over the daily cap" : null)
}

/** The rules a single block can break, by name, for a change somebody proposes. */
export interface BlockRefusal {
  rule: "FR-015" | "FR-021" | "FR-025" | "FR-038"
  reason: string
}

const RULE_OF: Readonly<Record<string, BlockRefusal["rule"]>> = {
  "Was before the start date": "FR-015",
  "Was over the daily cap": "FR-038",
  "Was in a meeting's buffer": "FR-025",
}

const refusal = (reason: string): BlockRefusal => ({ rule: RULE_OF[reason] ?? "FR-021", reason })

/** How long one block of a job may run on its own before a break is owed. */
function longestAlone(job: Job): number {
  return job.todo.noChunks ? job.need : job.minChunk
}

/**
 * Why `block` may not stand on a calendar beside `others`, or null. The same rules a placement keeps (FR-015, FR-021,
 * FR-024, FR-025, FR-038), asked of one block that somebody else chose.
 */
export function blockRefusal(calendar: Calendar, job: Job, block: PlanBlock, others: readonly PlanBlock[]): BlockRefusal | null {
  const until = (of: Job) => Math.min(calendar.end, Math.max(calendar.horizonEnd, of.dueAt ?? 0))
  const options: PassOptions = { mode: "repair", urgent: new Set(), until }
  const state: State = { calendar, options, work: workloadOf(calendar), kept: [], released: [], movable: new Map(), moves: new Set(), jobs: [] }
  others.forEach((other) => keep(state, other))
  const hit = collision(state, block)
  if (hit) return refusal(hit)
  if (state.work.padded.some((span) => overlaps(span, block))) return { rule: "FR-025", reason: "Left no gap between blocks" }
  const broken = brokenRule(state, job, block) ?? (overCap(state, job, block) ? "Was over the daily cap" : null)
  if (broken) return refusal(broken)
  // A hard deadline may use a break's time, as it may a buffer (FR-025).
  const stretched = mayStretch(job, until(job)) && block.end <= job.dueAt
  if (!stretched && owesBreak(calendar, state.work, block, longestAlone(job))) return { rule: "FR-025", reason: "Left no break" }
  return null
}

/** Why the block at `span` cannot stay where it is: what lies over it, so the freeze window does not hold it (FR-026). */
export function overlapsCommitment(calendar: Calendar, span: Span): boolean {
  return [calendar.meetings, calendar.away].some((spans) => spans.some((other) => overlaps(other, span)))
}

export { isFrozen }

function judge(state: State, job: Job, block: PlanBlock): void {
  const reason = verdict(state, job, block)
  if (reason) release(state, block, reason)
  else keep(state, block)
}

/**
 * Who claims its time first: a block that cannot be put back if it is let go
 * (its Todo is not auto-scheduled), then frozen ones, then the rest.
 */
function acceptMovable(state: State, jobs: readonly Job[]): void {
  const turns = jobs.flatMap((job) => (state.movable.get(job.todo.id) ?? []).map((block) => ({ job, block })))
  const rank = ({ job, block }: { job: Job; block: PlanBlock }) =>
    !job.schedulable ? 0 : isFrozen(state.calendar, block) ? 1 : 2
  // The sort is stable, so within a turn the jobs keep their order and each job's blocks their time order.
  turns.sort((a, b) => rank(a) - rank(b))
  turns.forEach(({ job, block }) => judge(state, job, block))
}

/** Takes a kept block back out; the work spans are rebuilt once trimming is done. */
function drop(state: State, block: PlanBlock, reason: string): void {
  state.kept.splice(state.kept.indexOf(block), 1)
  release(state, block, reason)
}

/** The job's kept blocks this pass may still cut or re-place, in time order. */
function trimmable(state: State, job: Job): PlanBlock[] {
  const movable = new Set(state.movable.get(job.todo.id) ?? [])
  return ownBlocks(state, job)
    .filter((block) => movable.has(block))
    .sort((a, b) => a.start - b.start)
}

/** A no-chunks Todo wants one block of all that is left (FR-023). */
function rejoin(state: State, job: Job): void {
  const blocks = trimmable(state, job)
  if (blocks.length === 0 || blocks.some((block) => isFrozen(state.calendar, block))) return
  const others = ownBlocks(state, job).filter((block) => !blocks.includes(block))
  const want = ceilGrid(Math.max(0, job.need - plannedMin(state.calendar, others)))
  // With nothing left, or one block long enough, `cutExcess` trims where the block is.
  if (want === 0 || (blocks.length === 1 && blocks[0].end - blocks[0].start >= want)) return
  blocks.forEach((block) => drop(state, block, "Re-placed as one block"))
}

/**
 * A short block can stay only as the final remainder (FR-023): none can while
 * work is still waiting to be placed, and otherwise one can, the latest of the
 * short ones. It need not be the latest block: the remainder takes the earliest
 * free time like any other piece.
 */
function dropShort(state: State, job: Job): void {
  const smallest = Math.min(job.minChunk, job.dailyCap ?? Infinity)
  const short = trimmable(state, job).filter((block) => block.end - block.start < smallest)
  const waiting = job.need > plannedMin(state.calendar, ownBlocks(state, job))
  short
    .slice(0, waiting ? short.length : -1)
    .filter((block) => !isFrozen(state.calendar, block))
    .forEach((block) => drop(state, block, "Was shorter than the minimum chunk"))
}

/** Progress or a smaller estimate leaves more planned than remains: cut from the end (FR-014). */
function cutExcess(state: State, job: Job): void {
  let excess = plannedMin(state.calendar, ownBlocks(state, job)) - job.need
  for (const block of trimmable(state, job).reverse()) {
    if (excess <= 0) return
    const length = block.end - block.start
    // Rounding up must not lengthen a block that is off the grid.
    const shorter = Math.min(length, ceilGrid(Math.max(0, length - excess)))
    if (shorter === 0) drop(state, block, "Nothing left to schedule")
    else block.end = block.start + shorter
    if (shorter > 0 && shorter < length) block.reason = "Shortened: less work left"
    excess -= length - shorter
  }
}

/**
 * The time of other jobs' let-go blocks that they will ask for again, on a calendar with orders, where much may be let go at once.
 * Taken for free, it would let go of a late block whose work then finds none, and goes much later. Where it does stay free, the next
 * repair moves that block. A job whose work is all planned asks for nothing.
 */
function wantedBack(state: State, job: Job): PlanBlock[] {
  const { after } = state
  if (!after) return []
  const asked = state.released.filter(({ block, reason }) => reason !== LATE && block.todoId !== job.todo.id).map(({ block }) => block)
  // Each Todo's answer is worked out once: much may be let go, and this is asked for every job with a late block.
  const wants = new Map<string, boolean>()
  for (const { todoId } of asked) {
    const other = after.jobs.get(todoId)
    if (!wants.has(todoId)) wants.set(todoId, other?.schedulable === true && other.need > plannedMin(state.calendar, ownBlocks(state, other)))
  }
  return asked.filter((block) => wants.get(block.todoId))
}

/**
 * A block that ends after its deadline, in a time that has freed up since it was placed there, moves up: it is let go
 * when some of its work would now find free time before the deadline, and placed again in the earliest. A deadline's
 * state is read from a plan made from scratch, so without this the state says the work fits while the block stays.
 * Where nothing earlier is free nothing is let go. A job judged after this one may free some, which the next repair takes up.
 */
function releaseLate(state: State, unordered: Job): void {
  const job = ordered(state, unordered)
  if (state.options.mode !== "repair" || !job.schedulable || job.dueAt === null) return
  const { calendar } = state
  const due = job.dueAt
  const late = trimmable(state, job).filter((block) => block.end > due && !isFrozen(calendar, block))
  if (late.length === 0) return
  const rest = state.kept.filter((block) => !late.includes(block))
  const probe = workOf(calendar, [...rest, ...wantedBack(state, job)])
  const own = rest.filter((block) => block.todoId === job.todo.id)
  const filling: Filling = { job, left: ceilGrid(plannedMin(calendar, late)), used: dayUse(calendar, own) }
  const early = (spans: readonly Span[]) => spans.reduce((sum, span) => sum + Math.max(0, Math.min(span.end, due) - span.start), 0)
  // A block that runs over the deadline already holds the time before it: only more than that is a gain.
  if (early(fill(calendar, probe, filling, due)) > early(late)) late.forEach((block) => drop(state, block, LATE))
}

function trim(state: State, job: Job): void {
  if (!job.schedulable) return
  if (job.todo.noChunks) rejoin(state, job)
  cutExcess(state, job)
  // After the cut, which may have left a short block of its own.
  if (!job.todo.noChunks) dropShort(state, job)
}

/** Where a block of a Todo with a preferred time went, in a sentence; null for one that is not aimed at a time. */
function aimedReason(state: State, job: Job, { start, aimed, kept }: Placement, name: string, due: string): string | null {
  if (kept) return `Kept the time its repeat showed in ${name}${due}`
  if (!aimed || !job.preferred) return null
  const { calendar } = state
  const clock = formatClock(job.preferred.clock)
  if (aimed.within) return `Placed around ${clock}, as the Todo prefers, in ${name}${due}`
  const day = calendar.zone.dateOf(start)
  const on = weekdayOf(day).replace(/^./, (letter) => letter.toUpperCase())
  return `No room around ${clock} on ${on}; placed at ${formatClock(calendar.zone.local(start).minute)}${due}`
}

function reasonFor(state: State, job: Job, placement: Placement): string {
  const reason = placedReason(state, job, placement)
  // The earlier one is named by whoever shows the reason, to each reader as they may see it: never here.
  return job.ordered ? `${reason}, after what it comes after` : reason
}

function placedReason(state: State, job: Job, placement: Placement): string {
  const { tier, end } = placement
  const { calendar } = state
  const schedules = calendar.snapshot.schedules
  const id = job.todo.scheduleId ?? calendar.snapshot.defaultScheduleId
  const name = schedules.find((schedule) => schedule.id === id)?.name ?? "its schedule"
  const due = job.dueAt === null ? "" : `, due ${formatDay(calendar.zone.dateOf(job.dueAt - 1))}`
  const first = state.options.urgent.has(job.todo.id) ? ", placed first as a hard deadline at risk" : ""
  const stretched: Partial<Record<Placement["tier"], string>> = {
    outside: `Outside ${name}`,
    anytime: "Outside every schedule",
    buffer: `In buffer time in ${name}`,
  }
  if (stretched[tier]) return `${stretched[tier]} to meet a hard deadline${first}`
  const aimed = aimedReason(state, job, placement, name, due)
  if (aimed) return `${aimed}${first}`
  if (job.dueAt !== null && end > job.dueAt) return `Earliest free time in ${name}; no room before the deadline`
  return `Earliest free time in ${name}${due}${first}`
}

/**
 * A Todo just made from a repeat, with no block yet, goes at its turn to the time its preview showed when that is still free: work due
 * before it, which has its turn first, may have taken it.
 */
function keepPreviewTime(state: State, job: Job, work: Workload): void {
  if (!job.schedulable || job.keeps.length === 0 || ownBlocks(state, job).length > 0) return
  const filling: Filling = { job, left: ceilGrid(job.need), used: new Map() }
  for (const placed of keepPreview(state.calendar, work, filling, until(state, job))) {
    state.kept.push({ ...placed, reason: reasonFor(state, job, placed), id: null, todoId: job.todo.id, source: "placer", pinned: false, doneMin: 0 })
  }
}

const LAPSED = "Ended without being worked"

/**
 * A block the placer or a scheduler run placed that ended with none of it marked done: it was not worked, and holds nothing (FR-031).
 * One somebody put back after it was over is a record they asked for.
 */
function isLapsed(block: PlanBlock, now: number): boolean {
  if (block.id === null || block.pinned || block.record || block.doneMin > 0) return false
  return (block.source === "placer" || block.source === "run") && block.end <= now
}

/**
 * A lapsed block goes once its work has another place, whether this pass gives it one or a block still ahead holds it already: one
 * Todo does not keep a block for every time its work slid by. With no room to place the work again the block stays, as the record of
 * where it was meant to happen.
 */
function releaseLapsed(state: State, job: Job): void {
  ownBlocks(state, job)
    .filter((block) => isLapsed(block, state.calendar.now))
    .forEach((block) => drop(state, block, LAPSED))
}

/**
 * Whether a Todo whose blocks ahead hold all the work left has that work in place of what a lapsed block was for. With no work left
 * nothing took the block's place. With more progress than its blocks were marked with, some was recorded on the Todo itself, and the
 * lapsed block may be where it was done.
 */
function plannedElsewhere(job: Job, own: readonly PlanBlock[]): boolean {
  return job.need > 0 && job.todo.progressMin <= own.reduce((sum, block) => sum + block.doneMin, 0)
}

/** Fills a job, in front of what comes after it and stays put when all of it fits there, and as any other where it does not. */
function fillInFront(state: State, work: Workload, filling: Filling, own: readonly PlanBlock[]): Placement[] {
  const end = until(state, filling.job)
  const latest = aheadOf(state, filling.job, own)
  return (latest < end ? fillAhead(state.calendar, work, filling, latest) : null) ?? fill(state.calendar, work, filling, end)
}

function fillJob(state: State, job: Job, work: Workload, left: Map<string, number>): void {
  if (!job.schedulable && !job.sprintWait) return
  const own = ownBlocks(state, job)
  const need = ceilGrid(Math.max(0, job.need - plannedMin(state.calendar, own)))
  if (need === 0) {
    if (job.schedulable && plannedElsewhere(job, own)) releaseLapsed(state, job)
    return
  }
  // Told as work with no time, so its Todo can say why; nothing is placed.
  if (job.sprintWait) return void left.set(job.todo.id, need)
  const filling: Filling = { job, left: need, used: dayUse(state.calendar, own) }
  const added = fillInFront(state, work, filling, own)
  for (const placed of added) {
    const { start, end } = placed
    const reason = reasonFor(state, job, placed)
    state.kept.push({ start, end, reason, id: null, todoId: job.todo.id, source: "placer", pinned: false, doneMin: 0 })
  }
  if (added.length > 0) releaseLapsed(state, job)
  if (filling.left > 0) left.set(job.todo.id, filling.left)
}

/**
 * How far a Todo's blocks lie from the time it is aimed at: each step of its work counts its distance from that time on its day. Two
 * blocks that touch and the one they make are as far, so how the work is cut does not move it.
 */
function distanceFromAim(calendar: Calendar, job: Job, blocks: readonly Span[]): number {
  let total = 0
  for (const block of blocks) {
    const aim = aimOn(calendar, job, calendar.zone.dateOf(block.start))
    for (let step = block.start; step < block.end; step += GRID_MIN) total += Math.abs(step - aim)
  }
  return total
}

/**
 * The work of a Todo with a preferred time is placed again, all of it, at a nearer time that a placement now finds, as `releaseLate`
 * moves one up: a Todo given a preferred time, or a time of day whose room has freed up, is placed by the next repair and not only
 * by a re-plan. It is judged at the Todo's own turn, against the calendar as the jobs before it left it, by how far the work lies from
 * its time with the work placed from scratch against with it left where it is. It moves only when it comes out nearer in all. The jobs
 * after it have not had their turn, and may free or take time it would have wanted, so the next pass can move it again (`settle` in
 * place.ts). Returns the workload the rest of the pass goes on with.
 */
function reconsiderAway(state: State, job: Job, work: Workload): Workload {
  if (state.options.mode !== "repair" || !job.schedulable || !job.preferred) return work
  const { calendar } = state
  const away = trimmable(state, job).filter((block) => !isFrozen(calendar, block))
  if (away.length === 0) return work
  const rest = state.kept.filter((block) => !away.includes(block))
  const own = rest.filter((block) => block.todoId === job.todo.id)
  const need = (blocks: readonly PlanBlock[]) => ceilGrid(Math.max(0, job.need - plannedMin(calendar, blocks)))
  // One that is in front of what stays put is not moved back behind it.
  const end = Math.min(until(state, job), aheadOf(state, job, [...own, ...away]))
  // Where the work goes if it stays: its blocks, and what is still wanted of it, placed as the pass will.
  const staying = work.copy()
  const more: Filling = { job, left: need([...own, ...away]), used: dayUse(calendar, [...own, ...away]) }
  const added = more.left > 0 ? fill(calendar, staying, more, end) : []
  // Where it goes if all of it is placed again.
  const trial = workOf(calendar, rest)
  const again: Filling = { job, left: need(own), used: dayUse(calendar, own) }
  const placed = again.left > 0 ? fill(calendar, trial, again, end) : []
  if (again.left > 0 || distanceFromAim(calendar, job, placed) >= distanceFromAim(calendar, job, [...away, ...added])) return work
  away.forEach((block) => drop(state, block, "Was away from its preferred time"))
  for (const block of placed) {
    state.kept.push({ ...block, reason: reasonFor(state, job, block), id: null, todoId: job.todo.id, source: "placer", pinned: false, doneMin: 0 })
  }
  return trial
}

/** Work that may slide forward: what the pass may move or has just placed, and not work aimed at a time of day. */
function sliders(state: State, jobs: ReadonlyMap<string, Job>): Array<{ block: PlanBlock; job: Job }> {
  return state.kept
    .filter((block) => block.start >= state.calendar.now && (state.moves.has(block) || (block.id === null && block.source === "placer" && !block.stands)))
    .flatMap((block) => {
      const job = jobs.get(block.todoId)
      return job?.schedulable && !job.preferred ? [{ block, job }] : []
    })
    .sort((a, b) => a.block.start - b.block.start)
}

const SLID = "Earlier time was freed"

/**
 * Work that slid up against more of its own Todo's is one block with it, as a placement makes one of what touches. Only blocks a pass
 * may move are joined, and not across a hard deadline, past which the rules the first was placed by stop.
 */
function joinSlid(state: State, slid: ReadonlySet<Job>, candidates: ReadonlySet<PlanBlock>): void {
  const { zone, now } = state.calendar
  for (const job of slid) {
    const own = ownBlocks(state, job).filter((block) => block.start >= now && (block.id === null || candidates.has(block))).sort((a, b) => a.start - b.start)
    for (let i = own.length - 1; i > 0; i--) {
      const [first, second] = [own[i - 1], own[i]]
      if (first.end !== second.start || (job.hard && second.start === job.dueAt) || zone.dateOf(first.start) !== zone.dateOf(second.start)) continue
      state.kept.splice(state.kept.indexOf(second), 1)
      if (second.id !== null) release(state, second, SLID)
      first.end = second.end
      first.reason ??= "Joined with the rest of its work"
    }
  }
}

/** Slides one block into the freed time before it, if any suits it, and answers the workload as it is then. */
function slideOne(state: State, unordered: Job, block: PlanBlock, settled: { work: Workload; freed: readonly Span[] }): Workload | null {
  const { calendar, options } = state
  const job = ordered(state, unordered)
  const freed = withOpened(settled.freed, openedBy(calendar, job, options.openBefore?.floors?.get(job.todo.id), settled.work))
  if (!freed.some((span) => span.start < block.start)) return null
  const others = state.kept.filter((other) => other !== block)
  const used = dayUse(calendar, others.filter((other) => other.todoId === job.todo.id))
  const slid = slideForward(calendar, { job, block, rest: workOf(calendar, others), used, freed, until: until(state, job) })
  if (!slid) return null
  state.kept = others
  // One placed in this pass has no row to move: it is only placed somewhere better.
  if (block.id !== null) release(state, block, SLID)
  for (const placed of slid.placed) {
    state.kept.push({ start: placed.start, end: placed.end, reason: reasonFor(state, job, placed), id: null, todoId: job.todo.id, source: "placer", pinned: false, doneMin: 0 })
  }
  return slid.work
}

/**
 * Fills the time that has opened since the calendar was last placed with the work after it, the next first, whatever the freeze
 * window says (it is there for work not to be moved unasked, and time that opens now is only of use now). What one block leaves
 * behind is freed for those after it, so the work closes up. One pass in time order is enough: no block frees time before another's.
 */
function fillFreed(state: State, jobs: ReadonlyMap<string, Job>, settled: Workload): Workload {
  const { calendar, options } = state
  if (options.mode !== "repair" || !options.openBefore) return settled
  let work = settled
  let freed = freedSince(calendar, work, options.openBefore)
  // A floor that has fallen opens time to one Todo, with nothing freed for the rest.
  if (freed.size === 0 && !options.openBefore.floors) return work
  const candidates = sliders(state, jobs)
  const moved = new Set<Job>()
  for (const { block, job } of candidates) {
    const after = slideOne(state, job, block, { work, freed: freed.get(job.todo.scheduleId ?? calendar.snapshot.defaultScheduleId) ?? [] })
    if (!after) continue
    work = after
    freed = freedAfter(calendar, freed, block, work)
    moved.add(job)
  }
  joinSlid(state, moved, new Set(candidates.map(({ block }) => block)))
  return work
}

/** What is left of a job's work, and the time taken beside `blocks`, for a trial placement. */
function probe(state: State, job: Job, blocks: readonly PlanBlock[]): { work: Workload; filling: Filling } {
  const { calendar } = state
  const own = blocks.filter((block) => block.todoId === job.todo.id)
  const left = ceilGrid(Math.max(0, job.need - plannedMin(calendar, own)))
  return { work: workOf(calendar, blocks), filling: { job, left, used: dayUse(calendar, own) } }
}

/** Lets go, before anything is filled, what breaks an order and what stands between an earlier one and a later one that stays put. */
function makeWay(state: State, jobs: readonly Job[], found: ReadonlyMap<string, string>): void {
  const { after } = state
  if (!after) return
  const replanned = state.released.filter(({ reason }) => reason === REPLANNED).map(({ block }) => block)
  for (const [block, reason] of toLetGo(after, { ...standing(state), lifted: replanned }, found)) drop(state, block, reason)
  for (const block of goingAhead(after, jobs, standing(state), (job, blocks) => probe(state, job, blocks))) {
    drop(state, block, "Moved in front of what comes after it")
  }
}

/** The blocks the snapshot says to add as they are. */
function addStanding(state: State): void {
  for (const { todoId, start, end, reason } of state.calendar.snapshot.standing ?? []) {
    keep(state, { id: null, todoId, start: toMin(start), end: toMin(end), source: "placer", pinned: false, doneMin: 0, reason, stands: true })
  }
}

/** Each existing block kept, released or left to move, and each job in the order it is given time. */
function takeStock(calendar: Calendar, options: PassOptions): { state: State; jobs: Job[] } {
  const { snapshot } = calendar
  const made = snapshot.todos.map((todo) => makeJob(calendar, todo))
  const after = afterOf(calendar, made)
  const jobs = inTurn(made, options.urgent, after)
  const state: State = { calendar, options, work: workloadOf(calendar), kept: [], released: [], movable: new Map(), moves: new Set(), jobs, after }
  const byId = new Map(jobs.map((job) => [job.todo.id, job]))
  const existing = options.from?.map((block) => ({ ...block })) ?? snapshot.blocks.map(toPlanBlock)
  if (!options.fresh && !options.from) addStanding(state)
  // Held by another calendar, and no more to this one than time that is taken and work that is planned.
  snapshot.elsewhere?.forEach((block) => keep(state, toPlanBlock(block)))
  // Time order, so each job's movable blocks are judged and trimmed earliest first.
  existing.sort((a, b) => a.start - b.start).forEach((block) => triage(state, block, byId.get(block.todoId)))
  for (const job of jobs) {
    placeFixed(state, job, existing.filter((block) => block.todoId === job.todo.id && block.source === "fixed"))
  }
  acceptMovable(state, jobs)
  state.moves = new Set([...state.movable.values()].flat())
  return { state, jobs }
}

/**
 * What work left over waits for, where an order is why: its floor gives no time, or the same job would get more of it without its
 * orders, from its own earliest start and as far as it may be placed, in the calendar as the pass left it. Where it would not, the
 * calendar is full, and that is its reason.
 */
function waitsOf(state: State, jobs: readonly Job[], left: ReadonlyMap<string, number>, floors: ReadonlyMap<string, Floor>): Map<string, readonly string[]> {
  const { calendar, options, kept } = state
  const waits = new Map<string, readonly string[]>()
  // Built for the first trial, and each trial takes its own copy.
  let taken: Workload | undefined
  for (const job of jobs) {
    const min = left.get(job.todo.id)
    const floor = floors.get(job.todo.id)
    if (min === undefined || job.sprintWait || !floor || floor.at <= Math.max(job.notBefore, calendar.earliest)) continue
    const filling: Filling = { job, left: min, used: dayUse(calendar, ownBlocks(state, job)) }
    if (floor.at === Infinity || fill(calendar, (taken ??= workOf(calendar, kept)).copy(), filling, options.until(job)).length > 0) waits.set(job.todo.id, floor.waitsFor)
  }
  return waits
}

/** What the pass leaves open, and where each later one could start, which the next repair compares with. */
function outcome(state: State, jobs: Job[], left: Map<string, number>, work: Workload): Omit<Pass, "rounds"> {
  const { after, calendar, kept, released } = state
  const pass = { blocks: kept, released, left, jobs }
  if (!after) return { ...pass, open: openTime(calendar, work) }
  const floors = floorsOf(after, kept)
  const open = { ...openTime(calendar, work), floors: new Map([...floors].map(([id, floor]) => [id, floor.at])) }
  return { ...pass, floors, waits: waitsOf(state, jobs, left, floors), open }
}

/** Lets go at a job's turn what of it starts too soon, so that it is placed again at once; `turned` takes them by id. */
function releaseEarly(state: State, job: Job, work: Workload, turned: Array<[string, string]>): Workload {
  const trial = (one: Job, blocks: readonly PlanBlock[]) => {
    const { work: taken, filling } = probe(state, one, blocks)
    const placed = fill(state.calendar, taken, filling, until(state, one))
    return { placed: placed.reduce((sum, span) => sum + span.end - span.start, 0), left: filling.left }
  }
  const early = state.after ? atTurn(state.after, job, standing(state), trial) : []
  if (early.length === 0) return work
  for (const [block, reason] of early) {
    drop(state, block, reason)
    turned.push([block.id!, reason])
  }
  return workOf(state.calendar, state.kept)
}

/**
 * One placement, with `found` let go from the start: what it came to, and what it left broken. One that let anything go at a turn is
 * thrown away, so that the time it left is offered to every job.
 */
function onePass(calendar: Calendar, options: PassOptions, found: ReadonlyMap<string, string>): Round<Omit<Pass, "rounds">> {
  const { state, jobs } = takeStock(calendar, options)
  jobs.forEach((job) => trim(state, job))
  makeWay(state, jobs, found)
  jobs.forEach((job) => releaseLate(state, job))
  let work = workOf(calendar, state.kept)
  const left = new Map<string, number>()
  const turned: Array<[string, string]> = []
  for (const unordered of jobs) {
    // Everything it waits for is settled by now.
    const job = ordered(state, unordered)
    work = releaseEarly(state, job, work, turned)
    keepPreviewTime(state, job, work)
    work = reconsiderAway(state, job, work)
    fillJob(state, job, work, left)
  }
  if (turned.length > 0) return { pass: null, broken: turned }
  work = fillFreed(state, new Map(jobs.map((job) => [job.todo.id, job])), work)
  return { pass: outcome(state, jobs, left, work), broken: state.after ? brokenIn(state.after, standing(state)) : [] }
}

export function runPass(calendar: Calendar, options: PassOptions): Pass {
  return untilKept((found) => onePass(calendar, options, found))
}
