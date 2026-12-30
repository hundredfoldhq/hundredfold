/**
 * What the plan says about each deadline (FR-030, FR-032, FR-033) and how full
 * each day is (FR-035). Deadline states are read from a replan dry run, never
 * from the blocks repair left where they were.
 */

import { brokenOrders } from "./after.js"
import type { Calendar } from "./free.js"
import { covers, intersect, merge, overlaps, subtract, total, within, type Span } from "./intervals.js"
import type { Job } from "./order.js"
import { unfinished, type Pass, type PlanBlock } from "./pass.js"
import type { AtRiskItem, DayLoad, DeadlineState, DeadlineStatus, LoadLevel, RiskReason, Unplaced, UnplacedWhy } from "./types.js"
import { addDays, formatClock, formatDay, formatDuration, toInstant, weekdayOf } from "../time.js"

function byTodo(blocks: readonly PlanBlock[]): Map<string, PlanBlock[]> {
  const groups = new Map<string, PlanBlock[]>()
  for (const block of blocks) {
    const group = groups.get(block.todoId)
    if (group) group.push(block)
    else groups.set(block.todoId, [block])
  }
  return groups
}

/** A Todo the feature was never used on has no state (spec A9). */
function takesPart(job: Job, blocks: readonly PlanBlock[]): boolean {
  const { todo } = job
  if (job.dueAt === null || todo.closed) return false
  return todo.autoSchedule || todo.fixed !== null || todo.estimateMin !== null || blocks.length > 0
}

/** A day the owner works on this schedule: it has hours, and they are not all off. */
function isWorkingDay(calendar: Calendar, job: Job, date: string): boolean {
  const { schedules, defaultScheduleId } = calendar.snapshot
  const id = job.todo.scheduleId ?? defaultScheduleId
  const weekly = schedules.find((schedule) => schedule.id === id)?.weekly ?? {}
  // A schedule with no hours at all leaves calendar days to count.
  if (!Object.values(weekly).some((ranges) => ranges.length > 0)) return true
  if (!weekly[weekdayOf(date)]?.length) return false
  const day = { start: calendar.zone.startOfDay(date), end: calendar.zone.startOfDay(addDays(date, 1)) }
  return !covers(calendar.away, day)
}

/** Work ending after this is at risk: the margin in working days before the deadline. */
function marginStart(calendar: Calendar, job: Job, dueAt: number): number {
  const { warnMarginDays } = calendar.snapshot.settings
  const margin = job.hard ? warnMarginDays.hard : warnMarginDays.soft
  if (margin === 0) return dueAt
  const due = job.todo.deadline!.due
  const { periodStart } = job.todo
  // A whole-day deadline is the end of its day, so the margin counts back to the end of a day. An occurrence's counts
  // from the moment its period ends, its last day included: over a weekend the two are a working day apart.
  let { date, minute } = "date" in due && periodStart === undefined ? { date: due.date, minute: 24 * 60 } : calendar.zone.local(dueAt)
  for (let counted = 0, walked = 0; counted < margin && walked < 366; walked++) {
    date = addDays(date, -1)
    if (isWorkingDay(calendar, job, date)) counted++
  }
  const start = calendar.zone.at(date, minute)
  // An occurrence's work belongs in its period. A margin as long as the period leaves no time that is early enough, so
  // a daily one would be at risk wherever it was placed: it is on time until its deadline.
  return periodStart !== undefined && start <= calendar.zone.startOfDay(periodStart) ? dueAt : start
}

function dueText(calendar: Calendar, job: Job, dueAt: number): string {
  const due = job.todo.deadline!.due
  if ("date" in due) return `the end of ${formatDay(due.date)}`
  const { date, minute } = calendar.zone.local(dueAt)
  return `${formatDay(date)} ${formatClock(minute)}`
}

interface Plan {
  calendar: Calendar
  groups: Map<string, PlanBlock[]>
  /** Unfinished blocks a person holds in place, and each Todo's other unfinished ones. */
  pinned: PlanBlock[]
  movable: PlanBlock[]
  floors: Pass["floors"]
}

const isHeld = (block: PlanBlock) => block.pinned || block.source === "fixed"

function planOf(calendar: Calendar, pass: Pass): Plan {
  const open = pass.blocks.filter((block) => unfinished(calendar, block))
  const held = { pinned: open.filter(isHeld), movable: open.filter((block) => !isHeld(block)) }
  return { calendar, groups: byTodo(pass.blocks), ...held, floors: pass.floors }
}

/** Each other Todo's minutes inside `rest`. Placed blocks never overlap, so none is counted twice. */
function takenByTodo(blocks: readonly PlanBlock[], rest: readonly Span[], own: string): { todoId: string; min: number }[] {
  const minutes = new Map<string, number>()
  const span = { start: rest[0]?.start ?? Infinity, end: rest.at(-1)?.end ?? -Infinity }
  for (const block of blocks) {
    // Most blocks lie outside what is left, and this runs for every one of them for every Todo at risk.
    if (block.todoId === own || !overlaps(block, span)) continue
    const min = total(within(rest, block))
    if (min > 0) minutes.set(block.todoId, (minutes.get(block.todoId) ?? 0) + min)
  }
  return [...minutes].map(([todoId, min]) => ({ todoId, min })).sort((a, b) => b.min - a.min)
}

/** Where the time before a deadline went, and how much of it is left (FR-033). */
function whyAtRisk(plan: Plan, job: Job, dueAt: number): Omit<RiskReason, "text"> {
  const { calendar } = plan
  const own = Math.max(calendar.now, job.notBefore)
  const floor = plan.floors?.get(job.todo.id)?.at ?? -Infinity
  const window = { start: Math.max(own, floor), end: dueAt }
  let rest = window.end > window.start ? within(calendar.scheduleSpans(job.todo.scheduleId), window) : []
  const take = (spans: readonly Span[]) => {
    const taken = total(intersect(rest, spans))
    if (taken > 0) rest = subtract(rest, spans)
    return taken
  }
  const offMin = take(calendar.away)
  const busyMin = take(calendar.meetings)
  const bufferMin = take(calendar.buffers)
  const pinnedMin = take(merge(plan.pinned.filter((block) => block.todoId !== job.todo.id)))
  const todos = takenByTodo(plan.movable, rest, job.todo.id)
  const freeMin = Math.max(0, total(rest) - todos.reduce((sum, other) => sum + other.min, 0))
  return { neededMin: job.need, freeMin, taken: { offMin, busyMin, bufferMin, pinnedMin, todos }, ...(floor > own ? { order: true } : {}) }
}

interface Fit {
  dueAt: number
  /** Where the Todo's last unfinished block ends. */
  lastEnd: number
  shortfallMin: number
}

function fitOf(plan: Plan, job: Job, dueAt: number): Fit {
  const { calendar } = plan
  const open = (plan.groups.get(job.todo.id) ?? []).filter((block) => unfinished(calendar, block))
  const before = open.reduce((sum, block) => sum + Math.max(0, Math.min(block.end, dueAt) - block.start - block.doneMin), 0)
  const need = job.schedulable ? job.need : 0
  const lastEnd = open.reduce((latest, block) => Math.max(latest, block.end), -Infinity)
  return { dueAt, lastEnd, shortfallMin: Math.max(0, need - before) }
}

function stateOf(calendar: Calendar, job: Job, fit: Fit): DeadlineState {
  if (calendar.now >= fit.dueAt) return "missed"
  // Past the reach of the dry run, unplaced work says nothing about the deadline.
  if (fit.lastEnd > fit.dueAt || (fit.shortfallMin > 0 && fit.dueAt <= calendar.end)) return "will_miss"
  return fit.lastEnd > marginStart(calendar, job, fit.dueAt) ? "at_risk" : "on_track"
}

function statusOf(plan: Plan, job: Job, dueAt: number): DeadlineStatus {
  const { calendar } = plan
  const fit = fitOf(plan, job, dueAt)
  const state = stateOf(calendar, job, fit)
  const shortfallMin = state === "missed" && job.schedulable ? job.need : state === "on_track" ? 0 : fit.shortfallMin
  const status = { todoId: job.todo.id, state, dueAt: toInstant(dueAt), shortfallMin }
  if (state === "on_track") return { ...status, why: null }
  const why = whyAtRisk(plan, job, dueAt)
  const when = dueText(calendar, job, dueAt)
  const text =
    state === "missed"
      ? `Deadline passed: ${when}`
      : `Needs ${formatDuration(why.neededMin)} before ${when}, ${formatDuration(why.freeMin)} free`
  return { ...status, why: { ...why, text: why.order ? `${text}; it comes after another Todo` : text } }
}

export function deadlineStatuses(calendar: Calendar, pass: Pass): DeadlineStatus[] {
  const plan = planOf(calendar, pass)
  return pass.jobs
    .filter((job) => takesPart(job, plan.groups.get(job.todo.id) ?? []))
    .map((job) => statusOf(plan, job, job.dueAt!))
}

/** Hard deadlines the plain order leaves at risk; FR-027 puts them first. */
export function hardAtRisk(calendar: Calendar, pass: Pass): Set<string> {
  const plan = planOf(calendar, pass)
  // Their states alone: saying why a deadline is at risk costs far more than telling that it is.
  const hard = pass.jobs.filter((job) => job.hard && job.schedulable && takesPart(job, plan.groups.get(job.todo.id) ?? []))
  return new Set(
    hard.filter((job) => stateOf(calendar, job, fitOf(plan, job, job.dueAt!)) !== "on_track").map((job) => job.todo.id),
  )
}

function whyUnplaced(calendar: Calendar, job: Job): UnplacedWhy {
  if (job.sprintWait) return "sprint_not_started"
  if (total(calendar.scheduleSpans(job.todo.scheduleId)) === 0) return "no_schedule"
  if (job.dueAt !== null && job.dueAt > calendar.horizonEnd) return "beyond_horizon"
  return job.todo.noChunks ? "no_single_slot" : "no_free_time"
}

function unplacedOf(calendar: Calendar, pass: Pass, job: Job): Unplaced {
  const item = { todoId: job.todo.id, min: pass.left.get(job.todo.id)! }
  const why = whyUnplaced(calendar, job)
  const waitsFor = pass.waits?.get(job.todo.id)
  // A sprint not started and a schedule with no hours hold with or without an order.
  if (waitsFor && why !== "sprint_not_started" && why !== "no_schedule") return { ...item, why: "waiting_for_order", waitsFor }
  return { ...item, why }
}

export function unplacedWork(calendar: Calendar, pass: Pass): Unplaced[] {
  return pass.jobs.filter((job) => pass.left.has(job.todo.id)).map((job) => unplacedOf(calendar, pass, job))
}

/** Overlapping pins and fixed times, and commitments laid over them (FR-030). */
function conflicts(calendar: Calendar, pass: Pass): AtRiskItem[] {
  // A block of a Todo that is not auto-scheduled stays where it is, so a clash with it is listed as one with a pin (call C63).
  const manual = new Set(pass.jobs.filter((job) => !job.todo.autoSchedule && !job.todo.closed).map((job) => job.todo.id))
  const held = pass.blocks
    .filter((block) => (isHeld(block) || manual.has(block.todoId)) && unfinished(calendar, block))
    .sort((a, b) => a.start - b.start)
  const found = new Map<string, AtRiskItem>()
  held.forEach((block, index) => {
    const report = (kind: "todo" | "busy" | "external" | "override", id: string) => {
      const item: AtRiskItem = { kind: "conflict", todoId: block.todoId, blockId: block.id, with: { kind, id } }
      found.set(`${block.id ?? block.todoId}\n${kind}\n${id}`, item)
    }
    held.slice(index + 1).filter((other) => overlaps(block, other)).forEach((other) => report("todo", other.todoId))
    calendar.commitments.filter((time) => overlaps(block, time)).forEach((time) => report(time.kind, time.id))
  })
  return [...found.values()]
}

function needsEstimate(job: Job): boolean {
  return job.schedulable && (job.todo.estimateMin === null || job.todo.estimateKind === "default")
}

const NOT_A_FAULT: ReadonlySet<UnplacedWhy> = new Set(["beyond_horizon", "sprint_not_started", "waiting_for_order"])

export function atRiskList(calendar: Calendar, pass: Pass, deadlines: DeadlineStatus[], unplaced: Unplaced[]): AtRiskItem[] {
  const late = deadlines.flatMap(({ todoId, state, shortfallMin }): AtRiskItem[] =>
    state === "on_track" ? [] : [{ kind: "deadline", todoId, state, shortfallMin }],
  )
  const waiting = unplaced
    // None is a fault: the work is further out than the plan, or it waits for its sprint to start or for what it comes after.
    .filter((item) => !NOT_A_FAULT.has(item.why))
    .map((item): AtRiskItem => ({ kind: "unplaced", ...item }))
  const guesses = pass.jobs.filter(needsEstimate).map((job): AtRiskItem => ({ kind: "needs_estimate", todoId: job.todo.id }))
  const outOfOrder = brokenOrders(calendar, pass.blocks, pass.jobs).map(({ later, earlier, blockId }): AtRiskItem => ({ kind: "out_of_order", todoId: later, blockId, earlier }))
  return [...late, ...waiting, ...guesses, ...conflicts(calendar, pass), ...outOfOrder]
}

/** The level follows the percentage as shown, so the two never disagree at the edge. */
function levelOf(calendar: Calendar, plannedMin: number, freeMin: number, loadPercent: number | null): LoadLevel {
  if (plannedMin > freeMin) return "over"
  return loadPercent !== null && loadPercent >= calendar.snapshot.settings.dayLoadWarnPercent ? "near" : "ok"
}

/** Planned work against the free time of the default schedule and any other used that day. */
function loadOf(calendar: Calendar, date: string, blocks: readonly PlanBlock[], jobs: Map<string, Job>): DayLoad {
  const day = { start: calendar.zone.startOfDay(date), end: calendar.zone.startOfDay(addDays(date, 1)) }
  const today = blocks.filter((block) => overlaps(block, day))
  const planned = today.reduce((sum, block) => sum + Math.min(block.end, day.end) - Math.max(block.start, day.start), 0)
  const schedules = new Set([null, ...today.map((block) => jobs.get(block.todoId)?.todo.scheduleId ?? null)])
  const hours = merge([...schedules].flatMap((id) => within(calendar.scheduleSpans(id), day)))
  const freeMin = total(subtract(subtract(hours, calendar.away), calendar.meetings))
  const loadPercent = freeMin > 0 ? Math.round((planned * 100) / freeMin) : null
  return { date, freeMin, plannedMin: planned, loadPercent, level: levelOf(calendar, planned, freeMin, loadPercent) }
}

export function dayLoads(calendar: Calendar, pass: Pass): DayLoad[] {
  const jobs = new Map(pass.jobs.map((job) => [job.todo.id, job]))
  return Array.from({ length: calendar.snapshot.settings.horizonDays }, (_, offset) =>
    loadOf(calendar, addDays(calendar.today, offset), pass.blocks, jobs),
  )
}

