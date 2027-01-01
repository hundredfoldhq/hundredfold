import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { takeSeat, type AppSeat } from "./running"

let seats: AppSeat[]
let runs: boolean[]

function sit(count: number): void {
  for (let at = seats.length, to = at + count; at < to; at += 1) {
    runs[at] = false
    seats[at] = takeSeat((running) => { runs[at] = running })
  }
}
const running = () => runs.flatMap((on, at) => (on ? [at] : []))
const width = (phone: boolean) => vi.stubGlobal("matchMedia", () => ({ matches: phone }))

beforeEach(() => {
  seats = []
  runs = []
  width(false)
})
afterEach(() => {
  for (const seat of seats) seat.leave()
  vi.unstubAllGlobals()
})

describe("which apps in a note run", () => {
  it("is those on screen, and no more than four, or two on a phone", () => {
    sit(6)
    expect(running()).toEqual([])
    for (const seat of seats) seat.seen(true)
    expect(running()).toEqual([0, 1, 2, 3])
    for (const seat of seats) seat.leave()
    seats = []
    runs = []
    width(true)
    sit(3)
    for (const seat of seats) seat.seen(true)
    expect(running()).toEqual([0, 1])
  })

  it("goes on for one that is scrolled away, until its place is needed", () => {
    sit(5)
    for (const seat of seats.slice(0, 4)) seat.seen(true)
    seats[0]!.seen(false)
    expect(running()).toEqual([0, 1, 2, 3])
    seats[4]!.seen(true)
    expect(running()).toEqual([1, 2, 3, 4])
  })

  it("is the one that is pressed, in the place of the one on screen longest, and never of the one in use", () => {
    sit(6)
    for (const seat of seats) seat.seen(true)
    seats[0]!.inUse(true)
    seats[5]!.press()
    expect(running()).toEqual([0, 2, 3, 5])
  })

  it("is another once one has gone", () => {
    sit(5)
    for (const seat of seats) seat.seen(true)
    seats[1]!.leave()
    expect(running().filter((at) => at !== 1)).toEqual([0, 2, 3, 4])
  })
})
