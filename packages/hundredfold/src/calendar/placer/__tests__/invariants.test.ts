/** The hard rules over many random calendars, from fixed seeds so a failure repeats. */

import { describe, expect, it } from "vitest"

import { buildCalendar, type Calendar } from "../free.js"
import { covers, overlaps, type Span } from "../intervals.js"
import { makeJob, type Job } from "../order.js"
import { runPass, toPlanBlock, type PlanBlock } from "../pass.js"
import { place, placeSince, type OpenTime } from "../place.js"
import type { PlaceMode, PlacerBlock, PlacerSnapshot, PlacerTodo } from "../types.js"
import { toInstant, toMin } from "../../time.js"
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

/** A time of day to aim at, for about a quarter of the Todos that have no fixed time: every rule holds for them as for the rest. */
function randomPreferred(random: Random): Pick<PlacerTodo, "preferred"> {
  if (!random.chance(0.25)) return {}
  return { preferred: { time: `${String(random.int(7, 21)).padStart(2, "0")}:${random.pick(["00", "30", "45"])}`, flexMin: random.pick([30, 60, 120, 1440]) } }
}

function randomTodo(random: Random, id: string): PlacerTodo {
  // Some deadlines fall past the horizon.
  const deadline = random.chance(0.6)
    ? { due: { at: toInstant(when(random, random.chance(0.2) ? 60 : 20)) }, kind: random.pick(["soft", "hard"] as const) }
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
    ...randomPreferred(random),
  })
}

function randomBlock(random: Random, id: string, todoId: string): PlacerBlock {
  const [start, end] = span(random, 9, 180)
  const pinned = random.chance(0.15)
  const source = !pinned ? random.pick(["placer", "run"] as const) : random.pick(["person", "google"] as const)
  // Google and marked work are not held to the 5-minute grid.
  const offGrid = source === "google" ? toInstant(toMin(end) + random.int(1, 4)) : end
  return { id, todoId, start, end: offGrid, source, pinned, doneMin: random.chance(0.05) ? random.int(1, 30) : 0 }
}

/** A fixed block as an earlier run left it, at the fixed time or since outdated. */
function fixedBlock(random: Random, item: PlacerTodo): PlacerBlock[] {
  if (!item.fixed || random.chance(0.4)) return []
  const start = toMin(item.fixed.start) + random.pick([0, 0, 30, -60])
  const end = start + random.pick([item.fixed.durationMin, 45])
  const times = { start: toInstant(start), end: toInstant(end) }
  return [{ id: `f-${item.id}`, todoId: item.id, ...times, source: "fixed", pinned: true, doneMin: 0 }]
}

function randomCalendar(seed: number): { input: PlacerSnapshot; now: string; later: string } {
  // A small seed's first draws are small too, so each calendar would have one Todo: the seed is spread over the range first.
  const random = seeded((seed * 48271 * 7919) % 2147483647)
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
    blocks: [
      ...many(random.int(0, 8), (i) => randomBlock(random, `k${i}`, random.pick(todos).id)),
      ...todos.flatMap((item) => fixedBlock(random, item)),
    ],
    buffers: {
      beforeMeetingMin: random.pick([0, 15]),
      afterMeetingMin: random.pick([0, 10]),
      betweenBlocksMin: random.pick([0, 0, 10]),
      breakAfterMin: random.pick([null, null, 90]),
      breakMin: 15,
    },
  })
  const now = BASE + random.int(0, 2) * 1440 + random.int(0, 287) * 5
  return { input, now: toInstant(now), later: toInstant(now + random.int(1, 900)) }
}

/** What the placer may move: not started, not pinned, nothing marked done on it. */
const movable = (block: PlacerBlock, now: string) =>
  !block.pinned && block.source !== "fixed" && block.doneMin === 0 && block.start >= now

const asSpan = (block: PlacerBlock): Span => ({ start: toMin(block.start), end: toMin(block.end) })

function brokenByPlacement(calendar: Calendar, job: Job, block: Span): string[] {
  // Rules stretch only for a deadline within reach.
  const inTime = job.hard && job.dueAt !== null && job.dueAt <= calendar.horizonEnd && block.end <= job.dueAt
  const found: [string, boolean][] = [
    ["off the grid", block.start % 5 !== 0 || block.end % 5 !== 0],
    ["in the past", block.start < calendar.earliest],
    ["before its start", block.start < job.notBefore],
    ["outside its schedule", !inTime && !covers(calendar.scheduleSpans(job.todo.scheduleId), block)],
    ["in a buffer", !inTime && calendar.buffers.some((buffer) => overlaps(buffer, block))],
  ]
  return found.filter(([, broken]) => broken).map(([name]) => name)
}

/**
 * A Todo that is not auto-scheduled keeps each block that no block fixed in place or hand-kept lies over. A meeting, busy time
 * or time off is no reason to let one go: it stays and is listed as a clash (call C63).
 */
function untouchable(input: PlacerSnapshot, plan: PlacerSnapshot, jobs: Map<string, Job>, now: string): string[] {
  const manual = (block: PlacerBlock) => {
    const { todo: item } = jobs.get(block.todoId)!
    return !item.autoSchedule && !item.closed && !item.fixed && movable(block, now)
  }
  const inTheWay = (block: PlacerBlock) => [
    ...plan.blocks.filter((other) => other.id !== block.id && !movable(other, now)).map(asSpan),
    ...input.blocks.filter((other) => other.id !== block.id && manual(other)).map(asSpan),
  ]
  return input.blocks
    .filter((block) => manual(block) && !inTheWay(block).some((taken) => overlaps(taken, asSpan(block))))
    .filter((block) => !plan.blocks.some((other) => other.id === block.id && other.start === block.start && other.end === block.end))
    .map((block) => `manual ${block.id} ${block.start} was not left alone`)
}

/** Daily caps hold, and a Todo that wants one block gets at most one new one. */
function chunkRules(calendar: Calendar, plan: PlacerSnapshot, jobs: Map<string, Job>, added: Map<string, string[]>): string[] {
  return [...added].flatMap(([todoId, starts]) => {
    const job = jobs.get(todoId)!
    const found = job.todo.noChunks && starts.length > 1 ? [`${todoId} wants one block and got ${starts.length}`] : []
    for (const start of starts) {
      const day = calendar.zone.dateOf(toMin(start))
      const minutes = plan.blocks
        .filter((block) => block.todoId === todoId && calendar.zone.dateOf(toMin(block.start)) === day)
        .filter((block) => toMin(block.end) > calendar.now)
        .reduce((sum, block) => sum + toMin(block.end) - toMin(block.start), 0)
      if (job.dailyCap !== null && minutes > job.dailyCap) found.push(`${todoId} has ${minutes} min on ${day}, over its cap`)
    }
    return found
  })
}

/** Each fixed time still ahead has its block. */
function fixedTimes(input: PlacerSnapshot, plan: PlacerSnapshot, now: string): string[] {
  return input.todos.flatMap(({ id, closed, fixed }) => {
    if (closed || !fixed || toMin(fixed.start) + fixed.durationMin <= toMin(now)) return []
    // Blocks of an earlier fixed time that already started stay as history.
    const own = plan.blocks.filter((block) => block.todoId === id && block.source === "fixed" && toMin(block.end) > toMin(now))
    const current = own.filter((block) => block.start === fixed.start)
    const rivals = own.filter((block) => block !== current[0] && block.start >= now)
    return current.length === 1 && rivals.length === 0 ? [] : [`${id} has ${own.length} blocks for its fixed time`]
  })
}

/** How many calendars each test draws. */
const SEEDS = 400

/**
 * Placing an unchanged calendar again at the same moment may still move work: a Todo is judged and filled at its own turn, before later
 * ones have moved, and a re-plan keeps what the one before put within the freeze window. Of 40,000 calendars drawn this way none moved
 * more than once again. That is what was seen: nothing in the placer holds it to a number. A repair of a calendar with work aimed at a
 * time of day goes on until nothing moves, so it leaves the next one nothing.
 */
const SETTLES_WITHIN = 1

/** Whether any work here is aimed at a time of day; any time that day (1440) is none. */
const aims = (input: PlacerSnapshot) =>
  input.todos.some((item) => item.preferred && item.preferred.flexMin < 1440 && item.autoSchedule && !item.closed && !item.fixed)

/**
 * What still changes after `allowed` more placements of `plan`; nothing once one of them changes nothing. Each is told what the one
 * before left open, as the live calendar tells it.
 */
function unsettled(plan: PlacerSnapshot, open: OpenTime, now: string, mode: PlaceMode, allowed: number): string[] {
  let current = plan
  let since = open
  for (let more = 0; ; more++) {
    const again = placeSince(current, now, mode, since)
    const changes = [...again.adds, ...again.moves, ...again.removes]
    if (changes.length === 0) return []
    if (more === allowed) {
      return changes.map((change) => `run ${more + 2} changes ${change.todoId} ${"start" in change ? change.start : ""}: ${change.reason}`)
    }
    current = applied(current, again)
    since = again.open
  }
}

/** Every rule a result breaks, as readable lines. */
function violations(input: PlacerSnapshot, now: string, mode: PlaceMode, openBefore?: OpenTime): string[] {
  const calendar = buildCalendar(input, toMin(now))
  const jobs = new Map(input.todos.map((item) => [item.id, makeJob(calendar, item)]))
  const result = placeSince(input, now, mode, openBefore)
  const plan = applied(input, result)
  const found: string[] = []
  // Fixed blocks follow their Todo's fixed time; `fixedTimes` checks them.
  for (const block of input.blocks.filter((other) => !movable(other, now) && other.source !== "fixed")) {
    const closedFuture = jobs.get(block.todoId)!.todo.closed && block.start >= now
    const after = plan.blocks.find((other) => other.id === block.id)
    // A block the placer or a run placed that ended unworked gives way, and only to its Todo's work planned from now on (FR-031): placed
    // again in this pass, or held already by a block that has not ended.
    const lapsed = (block.source === "placer" || block.source === "run") && !block.pinned && block.doneMin === 0 && block.end <= now
    const move = result.moves.find((other) => other.blockId === block.id)
    const planned = plan.blocks.some((other) => other.todoId === block.todoId && other.end > now)
    const reasons = [move?.reason, result.removes.find((other) => other.blockId === block.id)?.reason]
    const gave = lapsed && planned && reasons.some((reason) => reason?.startsWith("Ended without being worked") ?? false)
    if (!closedFuture && !gave && JSON.stringify(after) !== JSON.stringify(block)) found.push(`held ${block.id} changed`)
  }
  found.push(...untouchable(input, plan, jobs, now), ...fixedTimes(input, plan, now))
  for (const block of plan.blocks.filter((other) => movable(other, now))) {
    // A block of a Todo nothing plans again stays under a meeting, and the clash is listed (C63).
    const kept = jobs.get(block.todoId)?.todo
    const stays = kept !== undefined && !kept.autoSchedule && !kept.closed
    const hit = !stays && [...calendar.meetings, ...calendar.away].some((taken) => overlaps(taken, asSpan(block)))
    const clash = plan.blocks.some((other) => other !== block && other.end > now && overlaps(asSpan(other), asSpan(block)))
    if (hit || clash) found.push(`${block.id} ${block.start} overlaps ${hit ? "busy time" : "a block"}`)
  }
  // A fixed time is where its owner put it, schedule or not.
  const added = new Map<string, string[]>()
  for (const add of result.adds.filter((item) => item.source === "placer")) {
    added.set(add.todoId, [...(added.get(add.todoId) ?? []), add.start])
    for (const name of brokenByPlacement(calendar, jobs.get(add.todoId)!, { start: toMin(add.start), end: toMin(add.end) })) {
      found.push(`added ${add.todoId} ${add.start} is ${name}`)
    }
  }
  found.push(...chunkRules(calendar, plan, jobs, added))
  const unexplained = [...result.adds, ...result.moves, ...result.removes].filter((change) => !change.reason)
  found.push(...unexplained.map((change) => `a change to ${change.todoId} has no reason`))
  // The calendars drawn here with nothing aimed at a time of day hold after one repair too. Not every such calendar does.
  found.push(...unsettled(plan, result.open, now, mode, mode === "repair" ? 0 : SETTLES_WITHIN))
  // The repairs that follow a re-plan.
  if (mode === "replan") found.push(...unsettled(plan, result.open, now, "repair", SETTLES_WITHIN))
  return found
}

it("draws calendars with several Todos", () => {
  const counts = Array.from({ length: SEEDS }, (_, i) => randomCalendar(i + 1).input.todos.length).sort((a, b) => a - b)
  expect(counts[SEEDS / 2]).toBeGreaterThan(3)
})

// Work here slides up behind a Todo aimed at a time of day, which then moves again. Left to later repairs that took 18, 14 and 12 more.
it.each([2790, 39181, 22104])("one repair settles calendar %i, and reports it as the next one would", (seed) => {
  const { input, now } = randomCalendar(seed)
  const { adds: _adds, moves: _moves, removes: _removes, ...said } = placeSince(input, now, "repair", undefined)
  const again = placeSince(applied(input, placeSince(input, now, "repair", undefined)), now, "repair", said.open)
  expect(again).toEqual({ adds: [], moves: [], removes: [], ...said })
})

// Where one pass is not enough, what a repair says is of all its passes: the times they end at, why each block left where it was, and
// the deadlines of the calendar as it ends. The meetings go from a calendar that was placed.
it.each([
  [12, [
    "t3 03-25T07:00 to 03-25T07:50: Earlier time was freed; earliest free time in Any time, due Tue 6 Apr",
    "t1 03-25T09:00 to 03-25T10:20: Earlier time was freed; earliest free time in Work hours, due Tue 27 Apr",
    "t5 03-25T10:30 to 03-25T13:50: Earlier time was freed; earliest free time in Any time",
    "t3 03-25T14:00 to 03-25T16:25: Earlier time was freed; earliest free time in Any time, due Tue 6 Apr",
    "t3 03-25T20:55 to 03-25T21:55: Earlier time was freed; earliest free time in Any time, due Tue 6 Apr",
    "t3 03-26T13:05 to 03-26T15:10: Earlier time was freed; earliest free time in Any time, due Tue 6 Apr",
  ], ["t4 will_miss 510: Needs 8h 30m before Fri 23 Apr 16:55, 169h free"]],
  [28, [
    "t4 03-25T13:20 to 03-25T14:50: Earlier time was freed; earliest free time in Any time; no room before the deadline",
    "t4 03-25T15:05 to 03-25T16:35: Earlier time was freed; earliest free time in Any time; no room before the deadline",
    "t4 03-25T16:50 to 03-25T18:05: Earlier time was freed; earliest free time in Any time; no room before the deadline",
    "t3 03-25T18:10 to 03-25T18:25: Was away from its preferred time; placed around 19:00, as the Todo prefers, in Any time, due Sun 11 Apr",
    "t3 03-26T17:20 to 03-26T18:45: Was away from its preferred time; placed around 19:00, as the Todo prefers, in Any time, due Sun 11 Apr",
  ], ["t4 missed 320: Deadline passed: Wed 24 Mar 20:30"]],
  [2004, [
    "t4 03-26T11:00 to 03-26T12:00: Was away from its preferred time; no room around 14:30 on Fri; placed at 11:00, due Tue 13 Apr",
    "t5 03-25T12:40 to 03-25T13:25: Earliest free time in Work hours",
    "t5 03-26T10:15 to 03-26T10:40: Earliest free time in Work hours",
  ], ["t1 will_miss 198: Needs 4h 30m before Sun 28 Mar 07:50, 0m free", "t2 will_miss 410: Needs 6h 50m before Mon 29 Mar 22:10, 2h 35m free"]],
])("a repair of calendar %i, its meetings gone, ends and explains itself as pinned", (seed, changes, deadlines) => {
  const { input, now } = randomCalendar(seed)
  const placed = placeSince(input, now, "repair", undefined)
  const result = placeSince({ ...applied(input, placed), external: [] }, now, "repair", placed.open)
  expect(result.removes).toEqual([])
  expect([...result.moves, ...result.adds].map((change) => `${change.todoId} ${change.start.slice(5, 16)} to ${change.end.slice(5, 16)}: ${change.reason}`)).toEqual(changes)
  expect(result.deadlines.flatMap(({ todoId, state, shortfallMin, why }) => (why ? [`${todoId} ${state} ${shortfallMin}: ${why.text}`] : []))).toEqual(deadlines)
})

it("a calendar with nothing aimed at a time of day may still move on its second repair, and then settles", () => {
  const { input, now } = randomCalendar(1054)
  expect(aims(input)).toBe(false)
  const first = placeSince(input, now, "repair", undefined)
  const plan = applied(input, first)
  expect(unsettled(plan, first.open, now, "repair", 0)).not.toEqual([])
  expect(unsettled(plan, first.open, now, "repair", SETTLES_WITHIN)).toEqual([])
})

describe("hard rules on random calendars", () => {
  it.each(["repair", "replan"] as const)("%s breaks none of them", { timeout: 60_000 }, (mode) => {
    const failures: string[] = []
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { input, now, later } = randomCalendar(seed)
      failures.push(...violations(input, now, mode).map((line) => `seed ${seed}: ${line}`))
      // Then the same calendar once time has passed over the plan.
      const first = placeSince(input, now, mode, undefined)
      failures.push(...violations(applied(input, first), later, mode, first.open).map((line) => `seed ${seed} later: ${line}`))
    }
    expect(failures.slice(0, 12)).toEqual([])
  })
})

/** What a repair that fills freed time does wrong: a rule broken by what it moved, work moved later or lost, or a second look that moves more. */
function slideFaults(before: PlacerSnapshot, input: PlacerSnapshot, now: string): string[] {
  const calendar = buildCalendar(input, toMin(now))
  const jobs = new Map(input.todos.map((item) => [item.id, makeJob(calendar, item)]))
  const still = applied(input, place(input, now, "repair"))
  const openBefore = placeSince(before, now, "repair", undefined).open
  const result = placeSince(input, now, "repair", openBefore)
  const plan = applied(input, result)
  const found: string[] = []
  // One pass each, with and without the freed time: where work aimed at a time of day then moves again is for the passes after it.
  const onePass = (since?: OpenTime) =>
    runPass(calendar, { mode: "repair", urgent: new Set(), until: () => calendar.horizonEnd, openBefore: since, from: input.blocks.map(toPlanBlock) }).blocks
  const [unfilled, filled] = [onePass(), onePass(openBefore)]
  const ahead = (blocks: readonly PlanBlock[], todoId: string) => blocks.filter((block) => block.todoId === todoId && block.end > calendar.now)
  const total = (spans: readonly Span[]) => spans.reduce((sum, span) => sum + span.end - span.start, 0)
  // Each five minutes of a Todo's work, in time order: none is later for the time having been filled.
  const steps = (spans: readonly Span[]) => spans.flatMap(({ start, end }) => Array.from({ length: Math.ceil((end - start) / 5) }, (_, i) => start + i * 5)).sort((a, b) => a - b)
  for (const { id } of input.todos) {
    const [was, is] = [ahead(unfilled, id), ahead(filled, id)]
    if (total(was) !== total(is)) found.push(`${id} had ${total(was)} min and has ${total(is)}`)
    const old = steps(was)
    if (steps(is).some((step, index) => step > old[index]!)) found.push(`${id} has work later than it was`)
  }
  for (const block of input.blocks.filter((other) => !movable(other, now) && other.source !== "fixed")) {
    const [was, is] = [still, plan].map((one) => JSON.stringify(one.blocks.find((other) => other.id === block.id)))
    if (was !== is) found.push(`held ${block.id} changed`)
  }
  const placed = plan.blocks.filter((block) => movable(block, now) && !still.blocks.some((other) => other.todoId === block.todoId && other.start === block.start && other.end === block.end))
  for (const block of placed) {
    found.push(...brokenByPlacement(calendar, jobs.get(block.todoId)!, asSpan(block)).map((name) => `${block.todoId} ${block.start} is ${name}`))
    const taken = [...calendar.meetings, ...calendar.away, ...plan.blocks.filter((other) => other !== block && other.end > now).map(asSpan)]
    if (taken.some((span) => overlaps(span, asSpan(block)))) found.push(`${block.todoId} ${block.start} overlaps what is taken`)
  }
  const again = placeSince(plan, now, "repair", result.open)
  for (const change of [...again.adds, ...again.moves, ...again.removes]) found.push(`second run changes ${change.todoId}: ${change.reason}`)
  return found
}

it("fills time that opens without breaking a rule, moving work later or losing any", { timeout: 60_000 }, () => {
  const failures: string[] = []
  let slid = 0
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { input, now } = randomCalendar(seed)
    const planned = applied(input, place(input, now, "repair"))
    // Everything that held time from outside goes at once: the meetings, the busy time and the short day.
    const opened = { ...planned, external: [], busy: [], overrides: [] }
    failures.push(...slideFaults(planned, opened, now).map((line) => `seed ${seed}: ${line}`))
    slid += placeSince(opened, now, "repair", placeSince(planned, now, "repair", undefined).open).moves.filter((move) => move.reason.startsWith("Earlier time was freed")).length
  }
  expect(failures.slice(0, 12)).toEqual([])
  expect(slid).toBeGreaterThan(100)
})
