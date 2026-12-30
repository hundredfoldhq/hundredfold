/**
 * What comes after what (specs/024-calendar-order): whose turn an earlier one takes, how soon a later one may start, how late an
 * earlier one may end, and which orders a set of blocks breaks. Pure, as the rest of the placer is, and the pass asks none of it
 * of a calendar with no orders.
 */

import { ceilGrid, type Calendar } from "./free.js"
import { merge, subtract, within, type Span } from "./intervals.js"
import { byAge, byTurn, byUrgency, endsAt, fill, makeJob, type Filling, type Job, type Placement, type Workload } from "./order.js"
import type { PlanBlock } from "./pass.js"
import type { PlacerOrder } from "./types.js"
import { toMin } from "../time.js"

/** The orders of one calendar, ready to be asked. */
export interface After {
  calendar: Calendar
  jobs: ReadonlyMap<string, Job>
  /** The orders each later one is under. */
  behind: ReadonlyMap<string, readonly PlacerOrder[]>
  /** The orders each Todo is one of the earlier one's members in. */
  ahead: ReadonlyMap<string, readonly PlacerOrder[]>
}

/** The blocks a pass has at some moment, and which of those it began with it may move. */
export interface Standing {
  kept: readonly PlanBlock[]
  movable: ReadonlySet<PlanBlock>
  /** What a re-plan let go to place again: it stood there all the same, and a later one is judged against it. */
  lifted?: readonly PlanBlock[]
}

/** The earliest a later one may start: -Infinity with nothing to wait for, Infinity when it gets no time. */
export interface Floor {
  at: number
  /** The earlier ones whose orders give it, which are those it waits for. */
  waitsFor: readonly string[]
}

/** The blocks of one Todo among some. */
type BlocksOf = (todoId: string) => readonly PlanBlock[]

const scanned = (blocks: readonly PlanBlock[]): BlocksOf => (todoId) => blocks.filter((block) => block.todoId === todoId)

/** The same for asking of many Todos: going through every block once for each order costs more than the placement. */
function indexed(blocks: readonly PlanBlock[]): BlocksOf {
  const found = new Map<string, PlanBlock[]>()
  for (const block of blocks) {
    const own = found.get(block.todoId)
    if (own) own.push(block)
    else found.set(block.todoId, [block])
  }
  return (todoId) => found.get(todoId) ?? []
}

function listed(lists: Map<string, PlacerOrder[]>, key: string, order: PlacerOrder): void {
  const list = lists.get(key)
  if (list) list.push(order)
  else lists.set(key, [order])
}

/** The orders of a calendar, or nothing when it has none. */
export function afterOf(calendar: Calendar, jobs: readonly Job[]): After | undefined {
  const { orders } = calendar.snapshot
  if (!orders?.length) return undefined
  const behind = new Map<string, PlacerOrder[]>()
  const ahead = new Map<string, PlacerOrder[]>()
  for (const order of orders) {
    listed(behind, order.later, order)
    for (const member of order.members) listed(ahead, member, order)
  }
  return { calendar, jobs: new Map(jobs.map((job) => [job.todo.id, job])), behind, ahead }
}

/* ── Turns ──────────────────────────────────────────────────────────────────── */

/**
 * The job whose turn each one takes: its own, or the best of those that wait for it, and of those that wait for them. A whole turn
 * is borrowed, never the best of each part, which would rank an earlier one above everything that waits for it.
 */
function borrowedTurns(after: After, turn: (a: Job, b: Job) => number): (job: Job) => Job {
  const found = new Map<Job, Job>()
  const of = (job: Job): Job => {
    const known = found.get(job)
    if (known) return known
    // Its own while the others are asked, which stops a loop.
    found.set(job, job)
    const waiting = (after.ahead.get(job.todo.id) ?? []).flatMap((order) => after.jobs.get(order.later) ?? [])
    const best = waiting.map(of).reduce((a, b) => (turn(b, a) < 0 ? b : a), job)
    found.set(job, best)
    return best
  }
  return of
}

/** `sorted`, with each job taken only once everything it waits for has been. */
function earlierFirst(after: After, sorted: readonly Job[]): Job[] {
  const place = new Map(sorted.map((job, index) => [job, index]))
  const taken = new Set<Job>()
  const walked: Job[] = []
  const take = (job: Job): void => {
    if (taken.has(job)) return
    taken.add(job)
    const earlier = (after.behind.get(job.todo.id) ?? []).flatMap((order) => order.members.flatMap((id) => after.jobs.get(id) ?? []))
    earlier.sort((a, b) => place.get(a)! - place.get(b)!).forEach(take)
    walked.push(job)
  }
  sorted.forEach(take)
  return walked
}

/** The jobs in the order they are given time (research R2). With no orders that is `byUrgency`'s. */
export function inTurn(jobs: Job[], urgent: ReadonlySet<string>, after: After | undefined): Job[] {
  if (!after) return jobs.sort(byUrgency(urgent))
  const turn = byTurn(urgent)
  const of = borrowedTurns(after, turn)
  return earlierFirst(after, jobs.sort((a, b) => turn(of(a), of(b)) || byAge(a, b)))
}

/* ── Floors ─────────────────────────────────────────────────────────────────── */

const unfinished = (calendar: Calendar, block: Span): boolean => block.end > calendar.now

const lastEndOf = (blocks: readonly Span[]): number => blocks.reduce((latest, block) => Math.max(latest, block.end), -Infinity)

/** One member of an earlier one: the work it has left, and what its blocks hold of it. */
interface Member {
  owes: boolean
  /** All it has left has planned time that has not ended. */
  covered: boolean
  /** Planned time of it has ended. */
  ended: boolean
  lastEnd: number
}

/** A fixed time is all of its Todo's work, and so is any block of one nobody estimated and the placer gives no time. */
const wholeInABlock = ({ todo }: Job): boolean => todo.fixed !== null || (!todo.autoSchedule && todo.estimateMin === null)

function covers(job: Job, open: readonly PlanBlock[]): boolean {
  if (wholeInABlock(job)) return open.length > 0
  const planned = open.reduce((sum, block) => sum + Math.max(0, block.end - block.start - block.doneMin), 0)
  return ceilGrid(Math.max(0, job.need - planned)) === 0
}

const fixedPassed = (calendar: Calendar, { todo }: Job): boolean =>
  todo.fixed !== null && toMin(todo.fixed.start) + todo.fixed.durationMin <= calendar.now

/** Nothing for a member that is closed. One the calendar was not told of has work, and no time here. */
function memberOf(after: After, id: string, of: BlocksOf): Member | null {
  const { calendar } = after
  const job = after.jobs.get(id)
  if (job?.todo.closed) return null
  if (!job) return { owes: true, covered: false, ended: false, lastEnd: -Infinity }
  const own = of(id)
  const open = own.filter((block) => unfinished(calendar, block))
  return {
    owes: wholeInABlock(job) || job.need > 0,
    covered: covers(job, open),
    ended: own.length > open.length || fixedPassed(calendar, job),
    lastEnd: lastEndOf(open),
  }
}

/** The rows of data-model.md's table. `none` is both never planned and no work left, which say the same. */
type Progress = "full" | "none" | "partly" | "missed"

function progressOf(order: PlacerOrder, members: readonly Member[], lastEnd: number): Progress {
  const owing = members.filter((member) => member.owes)
  // With work of it out of sight, it is never fully planned, nor known to have nothing left.
  if (!order.partial && owing.length === 0) return "none"
  if (!order.partial && owing.every((member) => member.covered)) return "full"
  if (lastEnd > -Infinity) return "partly"
  return owing.some((member) => member.ended) ? "missed" : "none"
}

/** The earlier one's due date while it is still to come, else Infinity: after it is then no time. */
function dueAhead(calendar: Calendar, order: PlacerOrder): number {
  if (!order.due) return Infinity
  const due = endsAt(calendar, order.due)
  return due > calendar.now ? due : Infinity
}

function tableFloor(order: PlacerOrder, progress: Progress, lastEnd: number, due: number): number {
  if (progress === "full") return lastEnd
  if (progress === "none") return order.must ? due : -Infinity
  if (progress === "partly") return order.must ? Math.max(due, lastEnd) : lastEnd
  if (!order.pair) return due
  return order.must ? Infinity : -Infinity
}

/** The earliest one order lets its later one start, with the earlier one's work where `blocks` have it. */
function orderFloor(after: After, order: PlacerOrder, of: BlocksOf): number {
  if (order.hold) return Infinity
  if (order.plannedUntil) return toMin(order.plannedUntil)
  const members = order.members.flatMap((id) => memberOf(after, id, of) ?? [])
  const lastEnd = members.reduce((latest, member) => Math.max(latest, member.lastEnd), -Infinity)
  return tableFloor(order, progressOf(order, members, lastEnd), lastEnd, dueAhead(after.calendar, order))
}

/** Several orders: the latest holds, and one that gives no time is enough. */
function floorFrom(orders: readonly PlacerOrder[], each: (order: PlacerOrder) => number): Floor {
  const found = orders.map((order) => ({ earlier: order.earlier, at: each(order) }))
  const at = found.reduce((latest, one) => Math.max(latest, one.at), -Infinity)
  return { at, waitsFor: found.filter((one) => one.at === at).map((one) => one.earlier) }
}

function floorsFrom(after: After, each: (order: PlacerOrder) => number): Map<string, Floor> {
  return new Map([...after.behind].map(([later, orders]) => [later, floorFrom(orders, each)]))
}

/** Each later one's floor, with the calendar as `blocks` have it. */
export function floorsOf(after: After, blocks: readonly PlanBlock[]): Map<string, Floor> {
  const of = indexed(blocks)
  return floorsFrom(after, (order) => orderFloor(after, order, of))
}

/** Nothing a pass places can change what this order says: none of the earlier one's work is the placer's to place. */
const settled = (after: After, order: PlacerOrder): boolean =>
  order.hold === true || order.plannedUntil !== undefined || order.members.every((id) => !after.jobs.get(id)?.schedulable)

/**
 * What can be told to be broken before anything is placed: a later one before the end of what its earlier one holds as it stands. Where
 * the pass has a say in the earlier one's time, the table is left until it has had it.
 */
function standingFloors(after: After, blocks: readonly PlanBlock[]): Map<string, Floor> {
  const { calendar } = after
  const of = indexed(blocks)
  return floorsFrom(after, (order) => settled(after, order)
    ? orderFloor(after, order, of)
    : order.members.reduce((latest, id) => Math.max(latest, lastEndOf(of(id).filter((block) => unfinished(calendar, block)))), -Infinity))
}

/* ── Letting go ─────────────────────────────────────────────────────────────── */

const BEFORE = "Was before what it comes after"
const WAITING = "Waiting for what it comes after"

/** The blocks the placer may move for an order: its own to begin with, of a Todo it gives time. */
const movesFor = (after: After, movable: ReadonlySet<PlanBlock>, block: PlanBlock): boolean =>
  movable.has(block) && after.jobs.get(block.todoId)?.schedulable === true

function tooSoon(after: After, { kept, movable }: Standing, floors: ReadonlyMap<string, Floor>): Array<[PlanBlock, string]> {
  return kept.flatMap((block): Array<[PlanBlock, string]> => {
    const floor = floors.get(block.todoId)
    if (!floor || block.start >= floor.at || !movesFor(after, movable, block)) return []
    return [[block, floor.at === Infinity ? WAITING : BEFORE]]
  })
}

/**
 * The blocks to let go before anything is filled, and why: every later one that is broken as the blocks stand, all judged at once, and
 * those an earlier pass over this calendar found broken at its end.
 */
export function toLetGo(after: After, standing: Standing, found: ReadonlyMap<string, string>): Array<[PlanBlock, string]> {
  const stood = [...standing.kept, ...(standing.lifted ?? [])]
  const now = new Map(tooSoon(after, standing, standingFloors(after, stood)))
  for (const block of standing.kept) {
    const reason = block.id === null ? undefined : found.get(block.id)
    if (reason !== undefined) now.set(block, reason)
  }
  return [...now]
}

/** Whether an order whose say no placement changes gives this later one no time. */
const heldFast = (after: After, later: string, blocks: readonly PlanBlock[]): boolean =>
  (after.behind.get(later) ?? []).some((order) => settled(after, order) && orderFloor(after, order, scanned(blocks)) === Infinity)

/**
 * The blocks behind a link that is let go: those that start before it could end at the soonest, which is where it may start and the work
 * it has left, passed on from one to the next. In a full calendar they hold the very time it needs, so that it finds none and they do not
 * read as broken. One with enough of a gap in front of it stays, and so does all behind it, as does all behind one that gets no time.
 */
function behindOf(after: After, job: Job, { kept, movable }: Standing): PlanBlock[] {
  const { calendar } = after
  const found: PlanBlock[] = []
  const seen = new Set([job.todo.id])
  const follow = (id: string, ends: number): void => {
    for (const { later } of after.ahead.get(id) ?? []) {
      const next = after.jobs.get(later)
      if (!next?.schedulable || seen.has(later) || heldFast(after, later, kept)) continue
      seen.add(later)
      const ahead = kept.filter((block) => block.todoId === later && unfinished(calendar, block))
      const early = ahead.filter((block) => block.start < ends && movesFor(after, movable, block))
      // One with no time yet has nothing to show a gap with, and what is behind it is asked all the same.
      if (ahead.length > 0 && early.length === 0) continue
      found.push(...early)
      follow(later, Math.max(ends, next.notBefore) + ceilGrid(next.need))
    }
  }
  follow(job.todo.id, Math.max(calendar.earliest, job.notBefore) + ceilGrid(job.need))
  return found
}

/** What placing a job's remaining work beside these blocks would come to: the minutes placed, and those left over. */
export type Trial = (job: Job, blocks: readonly PlanBlock[]) => { placed: number; left: number }

/**
 * Whether a link finds time with `blocks` as all the calendar holds. What it waits for may have been squeezed by those behind it:
 * then each has to get all of its time, and where the link may start follows from there. One that is short all the same is short for
 * want of room, and taking those behind would only hand it their time. With none of them short, the link itself has to find some.
 */
function findsRoom(after: After, job: Job, blocks: readonly PlanBlock[], trial: Trial): boolean {
  const waited = (after.behind.get(job.todo.id) ?? []).flatMap((order) => order.members.flatMap((id) => after.jobs.get(id) ?? []))
  let short = false
  for (const member of waited.filter((one) => one.schedulable)) {
    const { placed, left } = trial(heldBack(after, member, blocks), blocks)
    if (left > 0) return false
    short ||= placed > 0
  }
  return short || trial(job, blocks).placed > 0
}

/**
 * What is let go at a job's own turn, when all it waits for is settled: its blocks that start too soon, and with them what is behind it.
 * What comes after is then compared with where it goes: compared only at the end, each pass would find one more link of a chain.
 * One that gets no time even so goes alone: what is behind it is judged at its own turn.
 */
export function atTurn(after: After, job: Job, standing: Standing, trial: Trial): Array<[PlanBlock, string]> {
  const orders = after.behind.get(job.todo.id)
  if (!orders) return []
  const of = scanned(standing.kept)
  const early = tooSoon(after, standing, new Map([[job.todo.id, floorFrom(orders, (order) => orderFloor(after, order, of))]]))
  if (early.length === 0) return early
  const behind = behindOf(after, job, standing)
  const gone = new Set([...early.map(([block]) => block), ...behind])
  if (behind.length === 0 || !findsRoom(after, job, standing.kept.filter((block) => !gone.has(block)), trial)) return early
  return [...early, ...behind.map((block): [PlanBlock, string] => [block, BEFORE])]
}

/** What a pass left broken that it may move, by block id. */
export function brokenIn(after: After, standing: Standing): Array<[string, string]> {
  return tooSoon(after, standing, floorsOf(after, standing.kept)).flatMap(([block, reason]): Array<[string, string]> =>
    block.id === null ? [] : [[block.id, reason]])
}

/** One placement: what it came to, unless it is to be thrown away, and the blocks it found broken. */
export interface Round<T> {
  pass: T | null
  broken: ReadonlyArray<readonly [string, string]>
}

/**
 * Places the calendar until no order is broken by a block the placer may move: each time with those found broken let go from the
 * start. The set only grows, and holds only blocks the calendar already had, so this ends.
 */
export function untilKept<T>(run: (found: ReadonlyMap<string, string>) => Round<T>): T & { rounds: number } {
  const found = new Map<string, string>()
  for (let rounds = 1; ; rounds++) {
    const { pass, broken } = run(found)
    const more = broken.filter(([id]) => !found.has(id))
    // A pass that is thrown away let something go that was not let go from its start, so the next one is told of more.
    if (pass && more.length === 0) return { ...pass, rounds }
    for (const [id, reason] of more) found.set(id, reason)
  }
}

/* ── A later one's own turn ─────────────────────────────────────────────────── */

/**
 * The job as its orders let it be placed: it starts no earlier than its floor, and nothing else about it changes. `ordered` says the
 * order is what holds it back.
 */
export function heldBack(after: After, job: Job, blocks: readonly PlanBlock[]): Job {
  const orders = after.behind.get(job.todo.id)
  if (!orders) return job
  const of = scanned(blocks)
  const floor = floorFrom(orders, (order) => orderFloor(after, order, of)).at
  if (floor <= job.notBefore) return job
  return { ...job, notBefore: floor, ...(floor > after.calendar.earliest ? { ordered: true as const } : {}) }
}

/** How far a job may be placed: an order never moves one from a repeat out of its period while that runs. */
export function untilFor(calendar: Calendar, job: Job, until: number): number {
  const end = job.ordered && job.todo.periodEnd ? toMin(job.todo.periodEnd) : -Infinity
  return end > calendar.now ? Math.min(until, end) : until
}

/** The time in front of a floor that has fallen since `was`, open to that later one alone. */
export function openedBy(calendar: Calendar, job: Job, was: number | undefined, work: Workload): Span[] {
  if (was === undefined || was <= job.notBefore) return []
  const open = subtract(calendar.openSpans({ schedule: job.todo.scheduleId }, true), work.spans)
  return within(open, { start: Math.max(job.notBefore, calendar.earliest), end: was })
}

/** Freed time, with what a fallen floor opens to this job. */
export const withOpened = (freed: readonly Span[], opened: readonly Span[]): readonly Span[] =>
  opened.length === 0 ? freed : merge([...freed, ...opened])

/* ── In front of what stays put (FR-012) ────────────────────────────────────── */

/** The first start of a later one's blocks that the placer does not move, of those still ahead. */
function heldStart(after: After, job: Job, { kept, movable }: Standing): number {
  let first = Infinity
  for (const block of kept) {
    if (block.todoId !== job.todo.id || block.start < after.calendar.earliest || block.start >= first) continue
    if (block.source === "fixed" || (block.id !== null && !(job.schedulable && movable.has(block)))) first = block.start
  }
  return first
}

/**
 * The latest a Todo may end for what comes after it and stays where it is, or Infinity. A later one that does not stay passes on its
 * own latest end, less its work.
 */
export function latestEnd(after: After, id: string, standing: Standing, known: Map<string, number> = new Map()): number {
  const answered = known.get(id)
  if (answered !== undefined) return answered
  // Infinity while it is worked out, which stops a loop. Kept after that: there are far more ways through the orders than Todos.
  known.set(id, Infinity)
  const ends = (after.ahead.get(id) ?? []).map((order) => {
    if (order.laterStart) return toMin(order.laterStart)
    const later = after.jobs.get(order.later)
    if (!later || later.todo.closed) return Infinity
    const held = heldStart(after, later, standing)
    return held < Infinity ? held : latestEnd(after, order.later, standing, known) - ceilGrid(later.need)
  })
  const end = ends.reduce((first, one) => Math.min(first, one), Infinity)
  known.set(id, end)
  return end
}

/** All the work of `filling` before `latest`, taken into `work`, or nothing at all. */
export function fillAhead(calendar: Calendar, work: Workload, filling: Filling, latest: number): Placement[] | null {
  const tried: Filling = { ...filling, used: new Map(filling.used) }
  const placed = fill(calendar, work.copy(), tried, latest)
  if (tried.left > 0) return null
  placed.forEach((span) => work.add(span))
  filling.left = 0
  return placed
}

/** What a placement of a job's remaining work beside `blocks` starts from. */
export type Probe = (job: Job, blocks: readonly PlanBlock[]) => { work: Workload; filling: Filling }

/** A job that something stays in front of, with its blocks that end too late for it. */
interface Wanting {
  job: Job
  latest: number
  late: PlanBlock[]
}

function wanting(after: After, jobs: readonly Job[], standing: Standing): Wanting[] {
  const known = new Map<string, number>()
  return jobs.flatMap((job) => {
    const latest = job.schedulable ? latestEnd(after, job.todo.id, standing, known) : Infinity
    if (latest === Infinity) return []
    const late = standing.kept.filter((block) => block.todoId === job.todo.id && block.end > latest && standing.movable.has(block))
    return [{ job, latest, late }]
  })
}

/** Where all of a job's work goes before `latest` beside `blocks`, or null when it does not all fit. */
function fitting(after: After, job: Job, blocks: readonly PlanBlock[], latest: number, probe: Probe): PlanBlock[] | null {
  if (blocks.some((block) => block.todoId === job.todo.id && block.end > latest)) return null
  const { work, filling } = probe(job, blocks)
  const placed = fill(after.calendar, work, filling, latest)
  if (filling.left > 0) return null
  return placed.map(({ start, end }) => ({ start, end, id: null, todoId: job.todo.id, source: "placer", pinned: false, doneMin: 0, reason: null }))
}

/** The jobs that are one earlier one's members with this one, itself among them, in the order given. */
function together(after: After, job: Job, jobs: readonly Job[]): Job[] {
  const ids = new Set([job.todo.id])
  // A set takes what is added to it while it is walked.
  for (const id of ids) for (const order of after.ahead.get(id) ?? []) order.members.forEach((member) => ids.add(member))
  return jobs.filter((one) => ids.has(one.todo.id) && !one.todo.closed)
}

/** Whether all of a job's work can lie before `latest` beside `trial`, which takes what is placed of it. */
function goes(after: After, job: Job, latest: number, trial: PlanBlock[], probe: Probe): boolean {
  if (latest === Infinity) return true
  if (!job.schedulable) {
    const open = trial.filter((block) => block.todoId === job.todo.id && unfinished(after.calendar, block))
    return open.every((block) => block.end <= latest) && (job.need === 0 || covers(job, open))
  }
  const placed = fitting(after, heldBack(after, job, trial), trial, latest, probe)
  trial.push(...(placed ?? []))
  return placed !== null
}

/**
 * Whether the other members of an earlier one let this job go in front: they all fit there with it, or it has none. The work of each
 * is the earlier one's own (FR-019), and none goes in front without the rest.
 */
export function goTogether(after: After, job: Job, jobs: readonly Job[], standing: Standing, probe: Probe): boolean {
  const members = together(after, job, jobs)
  if (members.length < 2) return true
  const trial = [...standing.kept]
  return members.every((member) => goes(after, member, latestEnd(after, member.todo.id, standing), trial, probe))
}

/**
 * The blocks to let go so that earlier ones move in front of what stays put. They are tried together, earliest first, each beside where
 * the ones before it came out, and blocks are let go only when all of the earlier one's work fits in front.
 */
export function goingAhead(after: After, jobs: readonly Job[], standing: Standing, probe: Probe): PlanBlock[] {
  const tried = wanting(after, jobs, standing)
  if (tried.every(({ late }) => late.length === 0)) return []
  // Those of which some work stays behind. To begin with, where a member the placer cannot move has it there.
  const stuck = new Set<Job>()
  for (const { job } of tried) {
    const fixed = together(after, job, jobs).filter((member) => !member.schedulable)
    if (fixed.some((member) => !goes(after, member, latestEnd(after, member.todo.id, standing), [...standing.kept], probe))) stuck.add(job)
  }
  for (;;) {
    const late = new Set(tried.flatMap((one) => (stuck.has(one.job) ? [] : one.late)))
    const trial = standing.kept.filter((block) => !late.has(block))
    // One of several members that does not fit takes the others with it, which have been tried already: all are tried again.
    const again = tried.some((one) => {
      if (stuck.has(one.job) || goes(after, one.job, one.latest, trial, probe)) return false
      const members = together(after, one.job, jobs)
      members.forEach((member) => stuck.add(member))
      if (members.length > 1) return true
      trial.push(...one.late)
      return false
    })
    if (!again) return tried.flatMap((one) => (stuck.has(one.job) ? [] : one.late))
  }
}

/* ── What is not kept ───────────────────────────────────────────────────────── */

/** Where each later one could start on a calendar with these blocks, whether or not any of them is its own. */
export function orderFloors(calendar: Calendar, blocks: readonly PlanBlock[], jobs: readonly Job[]): ReadonlyMap<string, Floor> {
  const after = afterOf(calendar, jobs)
  return after ? floorsOf(after, withElsewhere(calendar, blocks)) : new Map()
}

export interface BrokenOrder {
  later: string
  earlier: string
  /** The later one's first block that starts before the earlier one ends; null for one a pass adds. */
  blockId: string | null
}

/** The blocks given, with those another calendar holds by hand when they are not among them. */
function withElsewhere(calendar: Calendar, blocks: readonly PlanBlock[]): PlanBlock[] {
  const ids = new Set(blocks.map((block) => block.id))
  const elsewhere = (calendar.snapshot.elsewhere ?? []).filter((block) => !ids.has(block.id))
  return [...blocks, ...elsewhere.map((block) => ({ ...block, start: toMin(block.start), end: toMin(block.end), reason: null }))]
}

/**
 * The orders a calendar with these blocks does not keep, once for each: `blockRefusal`'s companion for a whole set of changes
 * (FR-014). It reads only the Todos, orders and time of `calendar`, so the blocks may be any that are proposed. A caller that
 * has the calendar's jobs gives them, so they are not made again.
 */
export function brokenOrders(calendar: Calendar, blocks: readonly PlanBlock[], jobs?: readonly Job[]): BrokenOrder[] {
  if (!calendar.snapshot.orders?.length) return []
  const after = afterOf(calendar, jobs ?? calendar.snapshot.todos.map((todo) => makeJob(calendar, todo)))
  if (!after) return []
  const of = indexed(withElsewhere(calendar, blocks))
  return [...after.behind.values()].flat().flatMap((order) => {
    const job = after.jobs.get(order.later)
    if (!job || job.todo.closed) return []
    const floor = orderFloor(after, order, of)
    const [first] = of(order.later)
      .filter((block) => unfinished(calendar, block) && block.start < floor)
      .sort((a, b) => a.start - b.start)
    return first ? [{ later: order.later, earlier: order.earlier, blockId: first.id }] : []
  })
}
