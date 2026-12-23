import { describe, expect, it } from "vitest"
import type { BlockWire, PreviewWire } from "@/lib/calendar-api"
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

/* A preview of a repeat with no fixed time is drawn at the time the calendar chose, and says so (the days to come). */

describe("the card of a preview the calendar gave a time", () => {
  const preview = (patch: Partial<PreviewWire> = {}): PreviewWire =>
    ({ seriesId: "ser_1", date: "2026-03-10", start: "2026-03-10T12:30:00.000Z", end: "2026-03-10T13:30:00.000Z", title: "Stretch", private: false, ...patch })
  const text = (item: PreviewWire) => cardText({ kind: "preview", preview: item } as never, calendarFixture({ previews: [item] }))

  it("says the time was chosen where there is room, and is still a repeat that is not a Todo yet", () => {
    expect(text(preview({ planned: true }))).toMatchObject({ title: "Stretch", sub: "Repeating, not a Todo yet", detail: "Time chosen by the calendar", tone: "preview" })
  })

  it("says nothing more of one at a fixed time", () => {
    expect(text(preview()).detail).toBe("")
  })
})
