/** What holds over many random calendars with orders, from fixed seeds so a failure repeats (SC-001). */

import { describe, expect, it } from "vitest"

import { brokenOrders } from "../after.js"
import { buildCalendar } from "../free.js"
import { place, placeSince } from "../place.js"
import type { PlaceMode, PlacerBlock, PlacerOrder, PlacerResult, PlacerSnapshot, PlacerTodo } from "../types.js"
import { toInstant, toMin } from "../../time.js"
import { after } from "./order-fixtures.js"
import { applied, at, block, busy, meeting, MONDAY_8AM, snapshot, timesOf, todo } from "./fixtures.js"

/** The generator of `invariants.test.ts`, seeded far apart: its small seeds all give one Todo. */
function seeded(seed: number) {
  let state = seeded.spread(seed)
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1))
  return { int, chance: (p: number) => next() < p, pick: <T>(items: readonly T[]) => items[int(0, items.length - 1)]!, next }
}
seeded.spread = (seed: number) => (seed * 48271 * 7919) % 2147483647

type Random = ReturnType<typeof seeded>

// Ten days that straddle the spring change in the zone under test.
const BASE = Date.parse("2027-03-24T00:00:00.000Z") / 60_000

const when = (random: Random, days: number) => BASE + random.int(0, days) * 1440 + random.int(6, 21) * 60 + random.int(0, 11) * 5

function span(random: Random, days: number, longest: number) {
  const start = when(random, days)
  return [toInstant(start), toInstant(start + random.int(1, longest / 5) * 5)] as const
}

const hex = (random: Random) => random.int(0x10000000, 0x7ffffffe).toString(16)

function randomPreferred(random: Random): Pick<PlacerTodo, "preferred"> {
  if (!random.chance(0.25)) return {}
  return { preferred: { time: `${String(random.int(7, 21)).padStart(2, "0")}:${random.pick(["00", "30", "45"])}`, flexMin: random.pick([30, 60, 120, 1440]) } }
}

function randomTodo(random: Random): PlacerTodo {
  const deadline = random.chance(0.6)
    ? { due: { at: toInstant(when(random, random.chance(0.2) ? 60 : 20)) }, kind: random.pick(["soft", "hard"] as const) }
    : null
  return todo(hex(random), {
    priority: random.int(0, 3),
    estimateMin: random.int(1, 30) * 10,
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

function randomBlock(random: Random, todoId: string): PlacerBlock {
  const [start, end] = span(random, 9, 180)
  const pinned = random.chance(0.15)
  const source = !pinned ? random.pick(["placer", "run"] as const) : random.pick(["person", "google"] as const)
  return { id: hex(random), todoId, start, end, source, pinned, doneMin: random.chance(0.05) ? random.int(1, 30) : 0 }
}

/** Orders that close no loop: the earlier one of each comes before its later one in one shuffled line. */
function randomOrders(random: Random, todos: readonly PlacerTodo[]): PlacerOrder[] {
  const line = [...todos].sort(() => random.next() - 0.5).map((item) => item.id)
  const found = new Map<string, PlacerOrder>()
  for (let i = random.int(1, 10); i > 0 && line.length > 1; i--) {
    const later = random.int(1, line.length - 1)
    const earlier = random.chance(0.6) ? later - 1 : random.int(0, later - 1)
    const members = random.chance(0.15) && earlier > 0 ? [line[earlier]!, line[earlier - 1]!] : [line[earlier]!]
    found.set(`${line[later]} ${line[earlier]}`, after(line[later]!, line[earlier]!, {
      members,
      must: random.chance(0.5),
      ...(random.chance(0.25) ? { due: { at: toInstant(when(random, 12)) } } : {}),
      ...(random.chance(0.15) ? { pair: true as const } : {}),
    }))
  }
  return [...found.values()]
}

interface Case {
  input: PlacerSnapshot
  now: string
}

function randomCalendar(seed: number): Case {
  const random = seeded(seed)
  const many = <T>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i))
  const todos = many(random.int(2, 12), () => randomTodo(random))
  const input = snapshot({
    timeZone: "Europe/London",
    todos,
    external: many(random.int(0, 8), (i) => meeting(`m${i}`, ...span(random, 9, 120))),
    busy: many(random.int(0, 2), (i) => busy(`b${i}`, ...span(random, 3, 90), { repeat: random.chance(0.5) ? { freq: "daily", interval: random.int(1, 3) } : null })),
    blocks: many(random.int(0, 8), () => randomBlock(random, random.pick(todos).id)),
    orders: randomOrders(random, todos),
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

/** The blocks as they stand once a result is applied, with ids of their own as the store gives them. */
function apply(input: PlacerSnapshot, result: PlacerResult, random: Random): PlacerSnapshot {
  const known = new Set(input.blocks.map((one) => one.id))
  const plan = applied(input, result)
  return { ...plan, blocks: plan.blocks.map((one) => (known.has(one.id) ? one : { ...one, id: hex(random) })) }
}

const movable = (one: PlacerBlock, now: string) => !one.pinned && (one.source === "placer" || one.source === "run") && one.doneMin === 0 && one.start >= now

const placeable = (item: PlacerTodo) => item.autoSchedule && !item.closed && !item.fixed

/**
 * A later one's movable blocks that an order does not allow, told from the plan alone: each starts no sooner than every planned block of
 * the earlier one ends. Under "must", an earlier one with work not planned gives no time, or none before its due date. One with no work
 * left holds nothing back under "Comes after", whatever blocks it still has.
 */
function tooSoon(plan: PlacerSnapshot, now: string): string[] {
  const todos = new Map(plan.todos.map((item) => [item.id, item]))
  return plan.orders!.flatMap((order) => {
    const later = todos.get(order.later)!
    if (!placeable(later)) return []
    const members = order.members.map((id) => todos.get(id)!).filter((item) => !item.closed)
    const open = (id: string) => plan.blocks.filter((one) => one.todoId === id && one.end > now)
    const owing = members.filter((item) => item.fixed || item.estimateMin! > item.progressMin)
    const ends = owing.length === 0 ? [] : members.flatMap((item) => open(item.id).map((one) => one.end))
    const planned = (item: PlacerTodo) => open(item.id).reduce((sum, one) => sum + toMin(one.end) - toMin(one.start) - one.doneMin, 0)
    const full = owing.length > 0 && owing.every((item) => (item.fixed ? open(item.id).length > 0 : planned(item) >= item.estimateMin! - item.progressMin))
    const due = order.due && "at" in order.due && order.due.at > now ? order.due.at : null
    return plan.blocks
      .filter((one) => one.todoId === later.id && movable(one, now))
      .filter((one) => ends.some((end) => end > one.start) || (order.must && !full && (due === null || one.start < due)))
      .map((one) => `${later.id} at ${one.start} is before ${order.earlier}`)
  })
}

const changes = (result: PlacerResult) => result.adds.length + result.moves.length + result.removes.length

/** How many repairs it takes to change nothing, up to ten. */
function settles({ input, now }: Case, random: Random): boolean {
  let plan = input
  for (let repair = 0; repair < 10; repair++) {
    const result = place(plan, now, "repair")
    if (changes(result) === 0) return true
    plan = apply(plan, result, random)
  }
  return false
}

/** What a person or the clock holds, which no placement may move. */
function moved({ input, now }: Case, plan: PlacerSnapshot): string[] {
  const closed = new Set(input.todos.filter((item) => item.closed).map((item) => item.id))
  return input.blocks
    .filter((one) => (one.pinned || (one.start < now && one.end > now)) && !closed.has(one.todoId))
    .filter((one) => JSON.stringify(plan.blocks.find((other) => other.id === one.id)) !== JSON.stringify(one))
    .map((one) => `held ${one.id} changed`)
}

const SEEDS = 600

const brokenAtStart = ({ input, now }: Case) =>
  brokenOrders(buildCalendar(input, toMin(now)), input.blocks.map((one) => ({ ...one, start: toMin(one.start), end: toMin(one.end), reason: null }))).length

describe("orders on random calendars", () => {
  it("tries many orders, chains and orders broken from the start", () => {
    let orders = 0
    let chains = 0
    let broken = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const found = randomCalendar(seed)
      const laters = new Set(found.input.orders!.map((order) => order.later))
      orders += found.input.orders!.length
      chains += found.input.orders!.filter((order) => order.members.some((id) => laters.has(id))).length
      broken += brokenAtStart(found)
    }
    expect(orders).toBeGreaterThan(1500)
    expect(chains).toBeGreaterThan(300)
    expect(broken).toBeGreaterThan(200)
  })

  it.each(["repair", "replan"] as const)("keeps every one after one %s, and moves nothing that is held", { timeout: 60_000 }, (mode: PlaceMode) => {
    const failures: string[] = []
    for (let seed = 1; seed <= SEEDS; seed++) {
      const found = randomCalendar(seed)
      const plan = apply(found.input, place(found.input, found.now, mode), seeded(seed))
      failures.push(...[...tooSoon(plan, found.now), ...moved(found, plan)].map((line) => `seed ${seed}: ${line}`))
    }
    expect(failures.slice(0, 8)).toEqual([])
  })

  it("settles within ten repairs wherever the same calendar without orders does", { timeout: 120_000 }, () => {
    const failures: number[] = []
    let neither = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const found = randomCalendar(seed)
      if (settles(found, seeded(seed))) continue
      if (settles({ ...found, input: { ...found.input, orders: undefined } }, seeded(seed))) failures.push(seed)
      else neither++
    }
    expect(failures).toEqual([])
    expect(neither).toBeLessThan(SEEDS / 100)
  })
})

it("moves an earlier one up into freed time, and a later one aimed at a time of day behind it in the same repair", () => {
  const input = snapshot({
    todos: [todo("P"), todo("E"), todo("L", { preferred: { time: "09:00", flexMin: 60 } })],
    blocks: [
      block("p", "P", at(4, "09:00"), at(4, "12:00"), { pinned: true, source: "person" }),
      block("e", "E", at(4, "12:00"), at(4, "13:00")),
      block("l", "L", at(4, "13:00"), at(4, "14:00")),
    ],
    orders: [after("L", "E")],
  })
  let open = placeSince(input, MONDAY_8AM, "repair", undefined).open
  let plan: PlacerSnapshot = { ...input, todos: input.todos.slice(1), blocks: input.blocks.slice(1) }
  const seen: string[][] = []
  for (let repair = 0; repair < 3; repair++) {
    const result = placeSince(plan, MONDAY_8AM, "repair", open)
    plan = applied(plan, result)
    open = result.open
    seen.push([...timesOf(plan, "E"), ...timesOf(plan, "L")])
  }
  expect(seen).toEqual(Array.from({ length: 3 }, () => ["4 09:00-10:00", "4 10:00-11:00"]))
})

// The time a snapshot reserves is added as it is by the first pass. The next repair would find it as rows like any other, and move it.
it("leaves nothing for a second repair where reserved time holds work aimed at a time of day", () => {
  const input = snapshot({
    todos: [
      todo("t1", { estimateMin: 190, noChunks: true, preferred: { time: "08:30", flexMin: 60 } }),
      todo("t2", { deadline: { due: { at: at(1, "12:00") }, kind: "soft" } }),
    ],
    standing: [{ todoId: "t1", start: at(4, "10:00"), end: at(4, "13:10"), reason: "Reserved" }],
    buffers: { beforeMeetingMin: 0, afterMeetingMin: 0, betweenBlocksMin: 0, breakAfterMin: 90, breakMin: 15 },
  })
  const first = placeSince(input, MONDAY_8AM, "repair", undefined)
  const plan = applied({ ...input, standing: undefined }, first)
  const second = placeSince(plan, MONDAY_8AM, "repair", first.open)
  expect([...second.adds, ...second.moves, ...second.removes]).toEqual([])
})
