/** The hard rules over many random calendars, from fixed seeds so a failure repeats. */

import { describe, expect, it } from "vitest"

import { buildCalendar, type Calendar } from "../free.js"
import { covers, overlaps, type Span } from "../intervals.js"
import { makeJob, type Job } from "../order.js"
import { place } from "../place.js"
import type { PlaceMode, PlacerBlock, PlacerSnapshot, PlacerTodo } from "../types.js"
import { toInstant, toMin } from "../zone.js"
import { applied, busy, meeting, snapshot, todo } from "./fixtures.js"

function seeded(seed: number) {
  let state = seed
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1))
  return { int, chance: (p: number) => next() < p, pick: <T>(items: readonly T[]) => items[int(0, items.length - 1)] }
}

type Random = ReturnType<typeof seeded>

// Ten days that straddle the spring change in the zone under test.
const BASE = Date.parse("2027-03-24T00:00:00.000Z") / 60_000

const when = (random: Random, days: number) => BASE + random.int(0, days) * 1440 + random.int(6, 21) * 60 + random.int(0, 11) * 5

function span(random: Random, days: number, longest: number) {
  const start = when(random, days)
  return [toInstant(start), toInstant(start + random.int(1, longest / 5) * 5)] as const
}

function randomTodo(random: Random, id: string): PlacerTodo {
  const deadline = random.chance(0.6)
    ? { due: { at: toInstant(when(random, 20)) }, kind: random.pick(["soft", "hard"] as const) }
    : null
  return todo(id, {
    priority: random.int(0, 3),
    estimateMin: random.int(1, 60) * 10,
    progressMin: random.chance(0.2) ? random.int(1, 20) * 5 : 0,
    minChunkMin: random.pick([null, 15, 60]),
    noChunks: random.chance(0.15),
    dailyCapMin: random.chance(0.15) ? random.pick([60, 120]) : null,
    scheduleId: random.chance(0.2) ? "any" : null,
    start: random.chance(0.15) ? { at: toInstant(when(random, 6)) } : null,
    autoSchedule: random.chance(0.9),
    closed: random.chance(0.05),
    fixed: random.chance(0.07) ? { start: toInstant(when(random, 9)), durationMin: random.pick([30, 60, 120]) } : null,
    deadline,
  })
}

function randomBlock(random: Random, id: string, todoId: string): PlacerBlock {
  const [start, end] = span(random, 9, 180)
  const pinned = random.chance(0.15)
  return { id, todoId, start, end, source: pinned ? "person" : "placer", pinned, doneMin: random.chance(0.05) ? 5 : 0 }
}

function randomCalendar(seed: number): { input: PlacerSnapshot; now: string } {
  const random = seeded(seed)
  const many = <T>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i))
  const todos = many(random.int(1, 12), (i) => randomTodo(random, `t${i}`))
  const input = snapshot({
    timeZone: "Europe/London",
    todos,
    external: many(random.int(0, 8), (i) => meeting(`m${i}`, ...span(random, 9, 120))),
    busy: many(random.int(0, 2), (i) =>
      busy(`b${i}`, ...span(random, 3, 90), { repeat: random.chance(0.5) ? { freq: "daily", interval: random.int(1, 3) } : null }),
    ),
    overrides: random.chance(0.3) ? [{ date: "2027-03-26", kind: "stop_early", ranges: [["09:00", "12:00"]] }] : [],
    blocks: many(random.int(0, 8), (i) => randomBlock(random, `k${i}`, random.pick(todos).id)),
    buffers: {
      beforeMeetingMin: random.pick([0, 15]),
      afterMeetingMin: random.pick([0, 10]),
      betweenBlocksMin: random.pick([0, 0, 10]),
      breakAfterMin: random.pick([null, null, 90]),
      breakMin: 15,
    },
  })
  return { input, now: toInstant(BASE + random.int(0, 2) * 1440 + random.int(0, 287) * 5) }
}

/** What the placer may move: not started, not pinned, nothing marked done on it. */
const movable = (block: PlacerBlock, now: string) => !block.pinned && block.doneMin === 0 && block.start >= now

const asSpan = (block: PlacerBlock): Span => ({ start: toMin(block.start), end: toMin(block.end) })

function brokenByPlacement(calendar: Calendar, job: Job, block: Span): string[] {
  const inTime = job.hard && job.dueAt !== null && block.end <= job.dueAt
  const found: [string, boolean][] = [
    ["off the grid", block.start % 5 !== 0 || block.end % 5 !== 0],
    ["in the past", block.start < calendar.earliest],
    ["before its start", block.start < job.notBefore],
    ["outside its schedule", !inTime && !covers(calendar.scheduleSpans(job.todo.scheduleId), block)],
    ["in a buffer", !inTime && calendar.buffers.some((buffer) => overlaps(buffer, block))],
  ]
  return found.filter(([, broken]) => broken).map(([name]) => name)
}

/** A Todo that is not auto-scheduled keeps each block nothing fixed in place collides with. */
function untouchable(calendar: Calendar, input: PlacerSnapshot, plan: PlacerSnapshot, jobs: Map<string, Job>, now: string): string[] {
  const manual = (block: PlacerBlock) => {
    const { todo: item } = jobs.get(block.todoId)!
    return !item.autoSchedule && !item.closed && !item.fixed && movable(block, now)
  }
  const inTheWay = (block: PlacerBlock) => [
    ...calendar.meetings,
    ...calendar.away,
    ...plan.blocks.filter((other) => other.todoId !== block.todoId && !manual(other)).filter((other) => !movable(other, now)).map(asSpan),
    ...input.blocks.filter((other) => other.id !== block.id && manual(other)).map(asSpan),
  ]
  return input.blocks
    .filter((block) => manual(block) && !inTheWay(block).some((taken) => overlaps(taken, asSpan(block))))
    .filter((block) => !plan.blocks.some((other) => other.id === block.id && other.start === block.start && other.end === block.end))
    .map((block) => `manual ${block.id} ${block.start} was not left alone`)
}

/** Each fixed time still ahead has its block. */
function fixedTimes(input: PlacerSnapshot, plan: PlacerSnapshot, now: string): string[] {
  return input.todos.flatMap(({ id, closed, fixed }) => {
    if (closed || !fixed || toMin(fixed.start) + fixed.durationMin <= toMin(now)) return []
    const own = plan.blocks.filter((block) => block.todoId === id && block.source === "fixed")
    return own.length === 1 && own[0].start === fixed.start ? [] : [`${id} has ${own.length} blocks for its fixed time`]
  })
}

/** Every rule a result breaks, as readable lines. */
function violations(input: PlacerSnapshot, now: string, mode: PlaceMode): string[] {
  const calendar = buildCalendar(input, toMin(now))
  const jobs = new Map(input.todos.map((item) => [item.id, makeJob(calendar, item)]))
  const result = place(input, now, mode)
  const plan = applied(input, result)
  const found: string[] = []
  for (const block of input.blocks.filter((other) => !movable(other, now))) {
    const closedFuture = jobs.get(block.todoId)!.todo.closed && block.start >= now
    const after = plan.blocks.find((other) => other.id === block.id)
    if (!closedFuture && JSON.stringify(after) !== JSON.stringify(block)) found.push(`held ${block.id} changed`)
  }
  found.push(...untouchable(calendar, input, plan, jobs, now), ...fixedTimes(input, plan, now))
  for (const block of plan.blocks.filter((other) => movable(other, now))) {
    const hit = [...calendar.meetings, ...calendar.away].some((taken) => overlaps(taken, asSpan(block)))
    const clash = plan.blocks.some((other) => other !== block && other.end > now && overlaps(asSpan(other), asSpan(block)))
    if (hit || clash) found.push(`${block.id} ${block.start} overlaps ${hit ? "busy time" : "a block"}`)
  }
  // A fixed time is where its owner put it, schedule or not.
  for (const add of result.adds.filter((item) => item.source === "placer")) {
    for (const name of brokenByPlacement(calendar, jobs.get(add.todoId)!, { start: toMin(add.start), end: toMin(add.end) })) {
      found.push(`added ${add.todoId} ${add.start} is ${name}`)
    }
  }
  const again = place(plan, now, mode)
  for (const change of [...again.adds, ...again.moves, ...again.removes]) {
    found.push(`second run changes ${change.todoId} ${"start" in change ? change.start : ""}: ${change.reason}`)
  }
  return found
}

describe("hard rules on random calendars", () => {
  it.each(["repair", "replan"] as const)("%s breaks none of them", { timeout: 60_000 }, (mode) => {
    const failures: string[] = []
    for (let seed = 1; seed <= 300; seed++) {
      const { input, now } = randomCalendar(seed)
      failures.push(...violations(input, now, mode).map((line) => `seed ${seed}: ${line}`))
    }
    expect(failures.slice(0, 12)).toEqual([])
  })
})
