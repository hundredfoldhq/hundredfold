import { describe, expect, it } from "vitest"
import type { BlockWire } from "@/lib/calendar-api"
import { cardText } from "../grid/card-text"
import { calendarFixture } from "./fixtures"

/* A block of a Todo with a preferred time says so where its card has room (plan call G10.5). */

const block = (patch: Partial<BlockWire> = {}): BlockWire => ({
  id: "wb_1", todoId: "TSK-1", title: "Walk the dog", start: "2026-03-09T12:30:00.000Z", end: "2026-03-09T13:00:00.000Z", source: "placer",
  pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})

const text = (patch: Partial<BlockWire>) => {
  const item = block(patch)
  return cardText({ kind: "block", block: item } as never, calendarFixture({ blocks: [item] }))
}

describe("the card of a block of a Todo with a preferred time", () => {
  it("says around the time, apart from the rest of what it says so the card may leave it out", () => {
    expect(text({ preferredTime: "12:30" })).toMatchObject({ around: "around 12:30", detail: "" })
    expect(text({ preferredTime: "12:30" }).sub).toContain("around 12:30")
  })

  it("says nothing for a Todo with none, a block at its fixed time or a block that is done", () => {
    expect(text({}).around).toBeUndefined()
    expect(text({ preferredTime: "12:30", source: "fixed" }).around).toBeUndefined()
    expect(text({ preferredTime: "12:30", doneMin: 30 }).around).toBeUndefined()
  })
})
