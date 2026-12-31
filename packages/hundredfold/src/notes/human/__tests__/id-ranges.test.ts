/** Ids kept as ranges, against the same ids kept one at a time. */
import { describe, expect, it } from "vitest"
import type { Span, UnitId } from "../change-types.js"
import { idsAt, IdRanges, type Range } from "../id-ranges.js"
import { random } from "./note-random.js"

const spread = (ranges: Range[]): number[] => ranges.flatMap(([from, to]) => Array.from({ length: to - from }, (_, i) => from + i))
const clocks = (from: number, length: number): number[] => Array.from({ length }, (_, i) => from + i)

describe("id ranges", () => {
  function added(ranges: IdRanges, held: Set<string>, id: UnitId, length: number): void {
    ranges.add(id, length)
    for (const clock of clocks(id[1], length)) held.add(`${id[0]}:${clock}`)
  }

  /** The same stretch asked of both. */
  function asked(ranges: IdRanges, held: Set<string>, id: UnitId, length: number, at: string): void {
    const all = clocks(id[1], length)
    const there = (clock: number): boolean => held.has(`${id[0]}:${clock}`)
    expect(spread(ranges.within(id, length)), at).toEqual(all.filter(there))
    expect(spread(ranges.without(id, length)), at).toEqual(all.filter((clock) => !there(clock)))
    expect(ranges.has(id), at).toBe(there(id[1]))
  }

  it("answer for any stretch as a list of single ids would, added to between the questions", () => {
    const rng = random(7)
    for (let round = 0; round < 300; round++) {
      const ranges = new IdRanges()
      const held = new Set<string>()
      for (let step = 0; step < 30; step++) {
        const id: UnitId = [rng.below(2), rng.below(80)]
        const length = 1 + rng.below(9)
        if (rng.chance(0.5)) asked(ranges, held, id, length, `round ${round}`)
        else added(ranges, held, id, length)
      }
    }
  })

  it("name the ids that stand at stretches of places in an order", () => {
    const order: Span[] = [[1, 10, 3], [2, 0, 2], [1, 20, 4]]
    expect(idsAt(order, [[1, 1], [2, 4], [8, 1]])).toEqual([[1, 11, 1], [1, 12, 1], [2, 0, 2], [1, 20, 1], [1, 23, 1]])
    expect(idsAt(order, [[0, 9]])).toEqual(order)
    expect(idsAt(order, [[8, 5]])).toEqual([[1, 23, 1]])
  })
})
