import { describe, expect, it } from "vitest"
import { busyForm, busyInput } from "../editors/busy-form"
import { clickSlot, dragSlot, firstSlot, moveSlot, resizeSlot, shiftSlotDay, slotPrefill, slotWords } from "../grid/slot"

describe("a slot", () => {
  it("is thirty minutes from the quarter hour of a click, the last one reaching midnight", () => {
    expect(clickSlot("2026-03-06", 0)).toMatchObject({ day: "2026-03-06", start: 0, end: 30 })
    expect(clickSlot("2026-03-06", 574)).toMatchObject({ day: "2026-03-06", start: 570, end: 600 })
    expect(clickSlot("2026-03-06", 1410)).toMatchObject({ day: "2026-03-06", start: 1410, end: 1440 })
    expect(clickSlot("2026-03-06", 1439)).toMatchObject({ day: "2026-03-06", start: 1410, end: 1440 })
  })

  it("is the quarter hours a drag covers, up or down, and one quarter hour at least", () => {
    expect(dragSlot("d", 600, 700)).toEqual({ day: "d", start: 600, end: 705 })
    expect(dragSlot("d", 700, 600)).toEqual({ day: "d", start: 600, end: 705 })
    expect(dragSlot("d", 601, 604)).toEqual({ day: "d", start: 600, end: 615 })
    expect(dragSlot("d", 1430, 5000)).toEqual({ day: "d", start: 1425, end: 1440 })
  })

  it("moves, grows and changes day by the keyboard, and stays inside what it may", () => {
    const slot = { day: "b", start: 600, end: 630 }
    expect(moveSlot(slot, 15)).toEqual({ day: "b", start: 615, end: 645 })
    expect(moveSlot(slot, -9999)).toEqual({ day: "b", start: 0, end: 30 })
    expect(moveSlot(slot, 9999)).toEqual({ day: "b", start: 1410, end: 1440 })
    expect(resizeSlot(slot, 15)).toEqual({ day: "b", start: 600, end: 645 })
    expect(resizeSlot(slot, -9999)).toEqual({ day: "b", start: 600, end: 615 })
    expect(resizeSlot(slot, 9999).end).toBe(1440)
    expect(shiftSlotDay(slot, 1, ["a", "b", "c"]).day).toBe("c")
    expect(shiftSlotDay(slot, 2, ["a", "b", "c"]).day).toBe("c")
    expect(shiftSlotDay(slot, -5, ["a", "b", "c"]).day).toBe("a")
  })

  it("begins, when the keyboard asks, at the next quarter hour today, else at the first working hour", () => {
    const days = [
      { day: "a", isToday: false, work: [[540, 1050]] as Array<[number, number]> },
      { day: "b", isToday: true, work: [[540, 1050]] as Array<[number, number]> },
    ]
    expect(firstSlot(days, 20 * 60 + 1)).toEqual({ day: "b", start: 1215, end: 1245 })
    expect(firstSlot(days, 23 * 60 + 59)).toEqual({ day: "b", start: 1410, end: 1440 })
    expect(firstSlot(days.slice(0, 1), 600)).toEqual({ day: "a", start: 540, end: 570 })
    expect(firstSlot([], 600)).toBeNull()
  })

  it("says its day and times", () => {
    expect(slotWords({ day: "2026-03-06", start: 570, end: 600 })).toBe("Friday 6 Mar, 09:30–10:00")
    expect(slotWords({ day: "2026-03-06", start: 1410, end: 1440 })).toBe("Friday 6 Mar, 23:30–24:00")
  })
})

describe("what a slot opens an editor with", () => {
  it("is the slot as it is where the reader and the calendar share a zone, and midnight reads as the end of its own day", () => {
    expect(slotPrefill({ day: "2026-03-06", start: 570, end: 600 }, "UTC", "UTC")).toMatchObject({ day: "2026-03-06", start: "09:30", end: "10:00" })
    expect(slotPrefill({ day: "2026-03-06", start: 1410, end: 1440 }, "UTC", "UTC")).toMatchObject({ day: "2026-03-06", start: "23:30", end: "24:00" })
  })

  it("is the calendar's clock for the instant the reader pointed at, on the calendar's day", () => {
    // Auckland (UTC+13 in March) reads 09:00 on the 7th, which is 12:00 on the 6th in Los Angeles.
    expect(slotPrefill({ day: "2026-03-07", start: 540, end: 600 }, "Pacific/Auckland", "America/Los_Angeles")).toMatchObject({ day: "2026-03-06", start: "12:00", end: "13:00" })
    expect(slotPrefill({ day: "2026-03-06", start: 840, end: 870 }, "Europe/London", "America/New_York")).toMatchObject({ day: "2026-03-06", start: "09:00", end: "09:30" })
  })

  it("follows a day the clocks change in the calendar's zone, where the two readers are hours apart", () => {
    // New York moves its clocks at 07:00 UTC on 8 March 2026: 01:30 there is 06:30 UTC, and 07:30 UTC is 03:30.
    expect(slotPrefill({ day: "2026-03-08", start: 390, end: 450 }, "UTC", "America/New_York")).toMatchObject({ day: "2026-03-08", start: "01:30", end: "03:30" })
    // And back in the autumn, when 06:30 UTC on 1 November is the second 01:30 and 07:30 UTC is 02:30.
    expect(slotPrefill({ day: "2026-11-01", start: 390, end: 450 }, "UTC", "America/New_York")).toMatchObject({ day: "2026-11-01", start: "01:30", end: "02:30" })
  })

  it("follows a day the clocks change in the reader's zone", () => {
    // London skips 01:00 to 02:00 on 29 March 2026. A grid time inside the skipped hour is read on, as the gateway reads it, and an
    // end that would then come before its start keeps the slot's length instead.
    expect(slotPrefill({ day: "2026-03-29", start: 90, end: 120 }, "Europe/London", "UTC")).toMatchObject({ day: "2026-03-29", start: "01:30", end: "02:00" })
    expect(slotPrefill({ day: "2026-03-29", start: 30, end: 60 }, "Europe/London", "UTC")).toMatchObject({ day: "2026-03-29", start: "00:30", end: "01:00" })
  })

  it("keeps the end it was pointed at when the calendar's clocks go back inside it and the reader's do not", () => {
    // In London 00:45 UTC on 25 October 2026 is 01:45, and 01:15 UTC is 01:15 again, the second time round.
    const pointed = slotPrefill({ day: "2026-10-24", start: 20 * 60 + 45, end: 21 * 60 + 15 }, "America/New_York", "Europe/London")
    expect(pointed).toMatchObject({ day: "2026-10-25", start: "01:45", end: "01:15" })
    const form = busyForm(undefined, pointed.day, "Europe/London", "block", pointed)
    expect(busyInput(form, undefined, "Europe/London", "block")).toMatchObject({ start: "2026-10-25T00:45:00.000Z", end: "2026-10-25T01:15:00.000Z" })
    // An hour by the clock's own reading of nothing at all: 01:30 to 01:30.
    const same = slotPrefill({ day: "2026-10-24", start: 20 * 60 + 30, end: 21 * 60 + 30 }, "America/New_York", "Europe/London")
    expect(busyInput(busyForm(undefined, same.day, "Europe/London", "unavailable", same), undefined, "Europe/London", "unavailable"))
      .toMatchObject({ start: "2026-10-25T00:30:00.000Z", end: "2026-10-25T01:30:00.000Z" })
    // Once a time is changed, the times are read as they are written.
    expect(busyInput({ ...form, start: "00:30", end: "01:00", endsOn: null }, undefined, "Europe/London", "block")).toMatchObject({ start: "2026-10-24T23:30:00.000Z", end: "2026-10-25T00:00:00.000Z" })
  })
})
