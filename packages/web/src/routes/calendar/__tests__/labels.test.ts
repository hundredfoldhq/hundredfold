import { describe, expect, it } from "vitest"
import { busyName } from "../labels"

describe("what blocked time is called", () => {
  it("calls whole days with no title, and an earlier release's Time off, Days off", () => {
    expect(busyName({ kind: "unavailable", title: null, allDay: true })).toBe("Days off")
    expect(busyName({ kind: "unavailable", title: "Time off", allDay: true })).toBe("Days off")
    expect(busyName({ kind: "unavailable", title: "Fridays off", allDay: true })).toBe("Fridays off")
  })

  it("calls an untitled Block time that, and other untitled time Busy; a row from before kinds has none", () => {
    expect(busyName({ kind: "block", title: null, allDay: false })).toBe("Block time")
    expect(busyName({ kind: "unavailable", title: null, allDay: false })).toBe("Busy")
    expect(busyName({ title: null, allDay: false } as never)).toBe("Busy")
    expect(busyName({ kind: "event", title: "Standup", allDay: false })).toBe("Standup")
  })
})
