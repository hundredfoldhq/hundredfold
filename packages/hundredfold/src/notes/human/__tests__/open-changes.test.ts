import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MAX_CHANGE_BYTES, OpenChanges } from "../open-changes.js"
import { UNRECORDED } from "../record-codec.js"

const MINUTE = 60_000
const PERSON = { person: "user:1" }
const kept = (size: number) => ({ record: Uint8Array.of(1), trace: Uint8Array.of(1), size, blocks: [], shown: true, effect: 0 })

let over: string[]
let changes: OpenChanges

beforeEach(() => {
  vi.useFakeTimers()
  over = []
  changes = new OpenChanges((id) => {
    over.push(id)
    changes.forget([id])
  })
})
afterEach(() => vi.useRealTimers())

/** One update by the person, in their open change. */
const typed = (size = 100): string => changes.took(PERSON, changes.idFor(PERSON), kept(size)).change.id

describe("when an open change is over", () => {
  it("is after 5 quiet minutes, and not before", () => {
    const id = typed()
    vi.advanceTimersByTime(5 * MINUTE - 1)
    expect(typed()).toBe(id)
    vi.advanceTimersByTime(5 * MINUTE - 1)
    expect(over).toEqual([])
    vi.advanceTimersByTime(1)
    expect(over).toEqual([id])
    expect(typed()).not.toBe(id)
  })

  it("is, for somebody who does not stop, at the first pause after 30 minutes", () => {
    const id = typed()
    for (let second = 0; second < 31 * 60; second += 2) {
      vi.advanceTimersByTime(2_000)
      expect(typed()).toBe(id)
    }
    expect(over).toEqual([])
    vi.advanceTimersByTime(3_000)
    expect(over).toEqual([id])
  })

  it("is at once when its records are large", () => {
    const id = typed(MAX_CHANGE_BYTES / 2)
    vi.advanceTimersByTime(0)
    expect(over).toEqual([])
    typed(MAX_CHANGE_BYTES / 2 + 1)
    vi.advanceTimersByTime(0)
    expect(over).toEqual([id])
  })
})

describe("a change part of which was not recorded", () => {
  it("still says what is no line among the blocks of what is recorded after", () => {
    const id = changes.idFor(PERSON)
    changes.took(PERSON, id, UNRECORDED)
    const later = { ...kept(1), blocks: ["frame", "words"], things: ["frame"], written: ["words"] }
    expect(changes.took(PERSON, id, later)).toMatchObject({ lost: true, blocks: ["frame", "words"], things: ["frame"], written: ["words"] })
  })
})
