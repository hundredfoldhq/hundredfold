/**
 * What orders cost (SC-005): 200 open Todos and 50 orders, against the same calendar without them. Timing says nothing on a
 * busy machine, so this runs only when asked: `PLACER_TIMING=1 vitest run src/calendar/placer/__tests__/orders-speed.test.ts`.
 */

import { describe, expect, it } from "vitest"

import { placeSince } from "../place.js"
import type { PlaceMode, PlacerBlock, PlacerOrder, PlacerSnapshot, PlacerTodo } from "../types.js"
import { after, roundsOf } from "./order-fixtures.js"
import { ANY, applied, at, meeting, MONDAY_8AM, snapshot, soft, todo, WORK } from "./fixtures.js"

let state = 4242
const next = () => (state = (state * 48271) % 2147483647) / 2147483647
const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1))
const hex = () => int(0x10000000, 0x7ffffffe).toString(16)

function manyTodos(count: number, longest: number): PlacerTodo[] {
  return Array.from({ length: count }, () => todo(hex(), {
    priority: int(0, 3),
    estimateMin: int(1, longest) * 15,
    deadline: next() < 0.6 ? soft(at(int(5, 17), "17:00")) : null,
    ...(next() < 0.2 ? { preferred: { time: `${String(int(8, 19)).padStart(2, "0")}:00`, flexMin: 60 } } : {}),
  }))
}

const meetings = () => Array.from({ length: 20 }, (_, i) => {
  const day = 4 + (i % 12)
  const hour = String(int(8, 19)).padStart(2, "0")
  return meeting(`m${i}`, at(day, `${hour}:00`), at(day, `${hour}:30`))
})

/** A chain of the first `links` Todos, and pairs of others, none sharing a Todo: 50 orders in all. */
function manyOrders(todos: readonly PlacerTodo[], links: number): PlacerOrder[] {
  const chain = todos.slice(0, links)
  const rest = todos.slice(links)
  return [
    ...chain.slice(1).map((later, i) => after(later.id, chain[i]!.id, { must: i % 2 === 0 })),
    ...Array.from({ length: 51 - links }, (_, i) => after(rest[i * 2 + 1]!.id, rest[i * 2]!.id, { must: false })),
  ]
}

const planned = (input: PlacerSnapshot) => applied(input, placeSince(input, MONDAY_8AM, "repair", undefined))

const startOf = (blocks: readonly PlacerBlock[], todoId: string) => blocks.filter((block) => block.todoId === todoId).map((block) => block.start).sort()[0]!

/** Orders between two Todos whose blocks stand the wrong way round, taking no Todo another order has. */
function reversed(plan: PlacerSnapshot, orders: readonly PlacerOrder[], count: number): PlacerOrder[] {
  const used = new Set(orders.flatMap((order) => [order.later, order.earlier]))
  const free = plan.todos.filter((item) => !used.has(item.id) && plan.blocks.some((block) => block.todoId === item.id))
  free.sort((a, b) => startOf(plan.blocks, a.id).localeCompare(startOf(plan.blocks, b.id)))
  return Array.from({ length: count }, (_, i) => after(free[i]!.id, free[free.length - 1 - i]!.id, { must: false }))
}

interface Scenario {
  name: string
  /** The calendar to repair, with its orders. */
  input: PlacerSnapshot
}

/**
 * A chain planned back to back from the first morning, whose first one then moves: each link is broken only once the one before it
 * has been placed again.
 */
function movedChain(longest: number, links: number): Scenario[] {
  state = 4242
  const ahead = { estimateMin: 60, priority: 3, preferred: undefined, deadline: soft(at(5, "12:00")) }
  const todos = manyTodos(200, longest).map((item, i): PlacerTodo => (i < links ? { ...item, ...ahead } : item))
  const base = snapshot({ schedules: [ANY, WORK], defaultScheduleId: "any", todos, external: meetings().slice(8) })
  const kept = planned({ ...base, orders: manyOrders(todos, links) })
  const first = kept.blocks.find((block) => block.todoId === todos[0]!.id)!
  const grown = kept.todos.map((item) => (item.id === todos[0]!.id ? { ...item, estimateMin: 120 } : item))
  return [
    { name: `a chain of ${links} back to back, a meeting on its first`, input: { ...kept, external: [...kept.external, meeting("zz", first.start, first.end)] } },
    { name: `a chain of ${links} back to back, its first grows`, input: { ...kept, todos: grown } },
  ]
}

/** `longest` is the longest estimate in quarter hours: 5 fits the two weeks planned, 8 is far more work than they hold. */
function scenarios(longest: number): Scenario[] {
  state = 4242
  const todos = manyTodos(200, longest)
  const base = snapshot({ schedules: [ANY, WORK], defaultScheduleId: "any", todos, external: meetings() })
  const orders = manyOrders(todos, 10)
  const kept = planned({ ...base, orders })
  const oneLess = orders.slice(0, -1)
  const oneLessPlan = planned({ ...base, orders: oneLess })
  // The earlier one of a "Comes after" gets more work: it ends where it did until the pass places the rest, after its later one.
  const grown = orders.slice(9).find((order) => kept.blocks.some((block) => block.todoId === order.earlier && startOf(kept.blocks, order.later) >= block.end))!
  const more = kept.todos.map((item) => (item.id === grown.earlier ? { ...item, estimateMin: item.estimateMin! + 240, deadline: null } : item))
  // A chain of 10 planned the other way round, then turned: it stands from its end to its start.
  const turned = orders.map((order, i) => (i < 9 ? after(order.earlier, order.later, { must: order.must }) : order))
  const backwards = planned({ ...base, orders: turned })
  return [
    { name: "none broken", input: kept },
    { name: "one broken at the start", input: { ...oneLessPlan, orders: [...oneLess, ...reversed(oneLessPlan, oneLess, 1)] } },
    { name: "one only the placement breaks", input: { ...kept, todos: more } },
    { name: "a chain of 10 back to front", input: { ...backwards, orders } },
    ...movedChain(longest, 10),
    ...movedChain(longest, 20),
  ]
}

const median = (times: number[]) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)]!

const quartiles = (times: number[]) => {
  const sorted = [...times].sort((a, b) => a - b)
  return `${median(times).toFixed(0)} ms (${sorted[Math.floor(sorted.length / 4)]!.toFixed(0)}-${sorted[Math.floor((sorted.length * 3) / 4)]!.toFixed(0)})`
}

function time(input: PlacerSnapshot, mode: PlaceMode): number {
  const started = performance.now()
  placeSince(input, MONDAY_8AM, mode, undefined)
  return performance.now() - started
}

const RUNS = 25

const notKept = (input: PlacerSnapshot, mode: PlaceMode) =>
  placeSince(input, MONDAY_8AM, mode, undefined).atRisk.filter((item) => item.kind === "out_of_order").length

/** SC-005: 1.5 times where one placement is enough, 3 where the plan has to be made again. */
const limitFor = (passes: number) => (passes === 1 ? 1.5 : 3)

/** Both timed in turn in one process, so a busy machine slows them alike. */
function compare(input: PlacerSnapshot, mode: PlaceMode): { passes: number; ratio: number; line: string } {
  const bare = { ...input, orders: undefined }
  const without: number[] = []
  const kept: number[] = []
  for (let run = 0; run < RUNS; run++) {
    without.push(time(bare, mode))
    kept.push(time(input, mode))
  }
  const ratio = median(kept) / median(without)
  // A repair reads its deadlines from a re-plan, so either may be what needs the second placement.
  const passes = Math.max(roundsOf(input, mode), roundsOf(input, "replan"))
  return { passes, ratio, line: `${passes} pass(es); without ${quartiles(without)}, with ${quartiles(kept)}, ${ratio.toFixed(2)} times` }
}

describe.skipIf(!process.env.PLACER_TIMING)("what orders cost", () => {
  it.each([["work that fits", 5], ["more work than fits", 8]] as const)("plans 200 Todos with 50 orders, %s, within the limit", { timeout: 600_000 }, (name, longest) => {
    const lines: string[] = []
    const over: string[] = []
    for (const scenario of scenarios(longest)) {
      // The calendar is warm before anything is timed.
      for (let run = 0; run < RUNS; run++) time(scenario.input, "repair")
      for (const mode of ["repair", "replan"] as const) {
        const { passes, ratio, line } = compare(scenario.input, mode)
        expect(notKept(scenario.input, mode)).toBe(0)
        const told = `${name}, ${scenario.name}, ${mode}: ${line}`
        lines.push(told)
        if (passes > 3 || ratio > limitFor(passes)) over.push(told)
      }
    }
    process.stdout.write(`${lines.join("\n")}\n`)
    expect(over).toEqual([])
  })
})
