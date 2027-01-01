/** Every step of a pass that finds time starts a later one no earlier than its floor (research R3). */

import { describe, expect, it } from "vitest"

import { placeSince } from "../place.js"
import type { PlacerSnapshot } from "../types.js"
import { after } from "./order-fixtures.js"
import { applied, at, block, hard, meeting, MONDAY_8AM, run, snapshot, soft, timesOf, todo } from "./fixtures.js"

const pinned = (todoId: string, from: string, to: string, day = 4) => block(`k-${todoId}`, todoId, at(day, from), at(day, to), { pinned: true, source: "person" })

/** E holds its hour by hand from `from`, and L must come after it. */
function behindPinned(from: string, to: string, later: Parameters<typeof todo>[1] = {}, parts: Partial<PlacerSnapshot> = {}): PlacerSnapshot {
  return snapshot({ todos: [todo("E"), todo("L", later)], blocks: [pinned("E", from, to)], orders: [after("L", "E")], ...parts })
}

describe("the floor at every step that finds time", () => {
  it("fills after what it comes after, and says so without naming it", () => {
    const { result, plan } = run(behindPinned("09:00", "10:00"))
    expect(timesOf(plan, "L")).toEqual(["4 10:00-11:00"])
    expect(result.adds[0]!.reason).toBe("Earliest free time in Work hours, after what it comes after")
  })

  it("does not keep a preview's time that is before the floor", () => {
    const early = run(behindPinned("10:00", "11:00", { keeps: [{ start: at(4, "09:00"), end: at(4, "10:00") }] }))
    expect(timesOf(early.plan, "L")).toEqual(["4 11:00-12:00"])
    const later = run(behindPinned("10:00", "11:00", { keeps: [{ start: at(4, "14:00"), end: at(4, "15:00") }] }))
    expect(timesOf(later.plan, "L")).toEqual(["4 14:00-15:00"])
  })

  it("aims at a preferred time no earlier than the floor", () => {
    const preferred = { preferred: { time: "09:00", flexMin: 60 } }
    expect(timesOf(run(behindPinned("11:00", "12:00", preferred)).plan, "L")).toEqual(["4 12:00-13:00"])
  })

  it("moves work nearer its preferred time only as far as the floor", () => {
    const input = behindPinned("11:00", "12:00", { preferred: { time: "09:00", flexMin: 60 } })
    const away = { ...input, blocks: [...input.blocks, block("l", "L", at(4, "15:00"), at(4, "16:00"))] }
    expect(timesOf(run(away).plan, "L")).toEqual(["4 12:00-13:00"])
  })

  it("does not take a hard deadline's wider hours before the floor", () => {
    const { plan } = run(behindPinned("09:00", "18:00", { deadline: hard(at(4, "20:00")) }))
    expect(timesOf(plan, "L")).toEqual(["4 18:00-19:00"])
  })

  it("leaves a day whose room after the floor is shorter than the smallest block", () => {
    const { plan } = run(behindPinned("16:00", "17:00", { estimateMin: 120, minChunkMin: 60 }))
    expect(timesOf(plan, "L")).toEqual(["5 09:00-11:00"])
  })

  it("puts work that takes no chunks in one block after the floor", () => {
    const { plan } = run(behindPinned("12:00", "13:00", { estimateMin: 120, noChunks: true }))
    expect(timesOf(plan, "L")).toEqual(["4 13:00-15:00"])
  })

  it("does not move a block up for its deadline when the floor leaves none of it in time", () => {
    const input = behindPinned("11:00", "12:00", { deadline: soft(at(4, "12:00")) })
    const late = { ...input, blocks: [...input.blocks, block("l", "L", at(4, "14:00"), at(4, "15:00"))] }
    const { result, plan } = run(late)
    expect(timesOf(plan, "L")).toEqual(["4 14:00-15:00"])
    expect(result.moves).toEqual([])
  })

  it("moves a block up for its deadline as far as the earlier one's block as it stands", () => {
    const input = behindPinned("10:00", "11:00", { deadline: soft(at(4, "12:00")) })
    const late = { ...input, blocks: [...input.blocks, block("l", "L", at(4, "14:00"), at(4, "15:00"))] }
    expect(timesOf(run(late).plan, "L")).toEqual(["4 11:00-12:00"])
  })

  it("slides into freed time no further than the floor", () => {
    const input = behindPinned("10:00", "11:00", {}, { external: [meeting("m", at(4, "08:00"), at(4, "13:00"), { bufferAfterMin: 0 })] })
    const planned = { ...input, blocks: [...input.blocks, block("l", "L", at(4, "13:00"), at(4, "14:00"))] }
    const before = placeSince(planned, MONDAY_8AM, "repair", undefined)
    const freed = placeSince({ ...planned, external: [] }, MONDAY_8AM, "repair", before.open)
    expect(timesOf(applied(planned, freed), "L")).toEqual(["4 11:00-12:00"])
  })
})

/** E at 13:00 with L behind it at 14:00, placed once, so that what was open and each floor are known. */
function inOrder(extra: Partial<PlacerSnapshot> = {}) {
  const input = snapshot({
    todos: [todo("E"), todo("L")],
    blocks: [block("e", "E", at(4, "13:00"), at(4, "14:00")), block("l", "L", at(4, "14:00"), at(4, "15:00"))],
    orders: [after("L", "E")],
    ...extra,
  })
  const placed = placeSince(input, MONDAY_8AM, "repair", undefined)
  return { input, open: placed.open }
}

/** E marked done at 09:10: it is closed, and its order says nothing any more. */
function earlierDone(input: PlacerSnapshot): PlacerSnapshot {
  const todos = input.todos.map((item) => (item.id === "E" ? { ...item, closed: true, finished: true as const } : item))
  const orders = input.orders!.filter((order) => order.earlier !== "E")
  return { ...input, todos, orders: orders.length > 0 ? orders : undefined }
}

const AT_0910 = at(4, "09:10")

describe("a floor that falls", () => {
  it("is remembered for each later one, and only where there are orders", () => {
    expect(inOrder().open.floors).toEqual(new Map([["L", Date.parse(at(4, "14:00")) / 60_000]]))
    expect(placeSince(snapshot(), MONDAY_8AM, "repair", undefined).open.floors).toBeUndefined()
  })

  it("moves the later one up when the earlier one is done early and its was the last order", () => {
    const { input, open } = inOrder()
    const done = earlierDone(input)
    const result = placeSince(done, AT_0910, "repair", open)
    expect(result.open.floors).toBeUndefined()
    expect(timesOf(applied(done, result), "L")).toEqual(["4 09:10-10:10"])
  })

  it("moves it up as far when other orders remain and it has gone from among them", () => {
    const { input, open } = inOrder({
      todos: [todo("E"), todo("L"), todo("P"), todo("Q")],
      blocks: [
        block("e", "E", at(4, "13:00"), at(4, "14:00")),
        block("l", "L", at(4, "14:00"), at(4, "15:00")),
        pinned("P", "15:00", "16:00"),
        pinned("Q", "16:00", "17:00"),
      ],
      orders: [after("L", "E"), after("Q", "P")],
    })
    const done = earlierDone(input)
    const result = placeSince(done, AT_0910, "repair", open)
    expect(result.open.floors!.has("L")).toBe(false)
    expect(timesOf(applied(done, result), "L")).toEqual(["4 09:10-10:10"])
  })

  it("moves it up when its order is set aside, and leaves the earlier one where it is", () => {
    const { input, open } = inOrder()
    const aside = { ...input, orders: undefined }
    const plan = applied(aside, placeSince(aside, AT_0910, "repair", open))
    expect(timesOf(plan, "L")).toEqual(["4 09:10-10:10"])
    expect(timesOf(plan, "E")).toEqual(["4 13:00-14:00"])
  })

  it("frees that time for the later one alone", () => {
    const { input, open } = inOrder({
      todos: [todo("E"), todo("L"), todo("X")],
      blocks: [
        block("e", "E", at(4, "13:00"), at(4, "14:00")),
        block("x", "X", at(4, "14:00"), at(4, "15:00")),
        block("l", "L", at(4, "15:00"), at(4, "16:00")),
      ],
    })
    const done = earlierDone(input)
    const plan = applied(done, placeSince(done, AT_0910, "repair", open))
    expect(timesOf(plan, "L")).toEqual(["4 09:10-10:10"])
    // X takes what the done Todo's block left, as any work does, and none of the time the order had kept.
    expect(timesOf(plan, "X")).toEqual(["4 13:00-14:00"])
  })

  it("follows an earlier one that slides up in the same pass", () => {
    const { input, open } = inOrder({ external: [meeting("m", at(4, "09:00"), at(4, "13:00"), { bufferAfterMin: 0 })] })
    const freed = { ...input, external: [] }
    const plan = applied(freed, placeSince(freed, MONDAY_8AM, "repair", open))
    expect(timesOf(plan, "E")).toEqual(["4 09:00-10:00"])
    expect(timesOf(plan, "L")).toEqual(["4 10:00-11:00"])
  })

  it("moves nothing after a restart, when what was open is not known", () => {
    const { input } = inOrder()
    const done = earlierDone(input)
    const plan = applied(done, placeSince(done, AT_0910, "repair", undefined))
    expect(timesOf(plan, "L")).toEqual(["4 14:00-15:00"])
  })
})
