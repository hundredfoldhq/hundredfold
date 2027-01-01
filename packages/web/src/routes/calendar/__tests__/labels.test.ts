import { afterEach, describe, expect, it, vi } from "vitest"
import type { AtRiskWire, FixWire } from "@/lib/calendar-api"
import { busyName, fixLabel, riskLine } from "../labels"
import { dueLabel } from "../time"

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

describe("a due date in another year", () => {
  afterEach(() => { vi.useRealTimers() })

  const NOW = Date.parse("2026-12-01T12:00:00.000Z")

  it("names its month and year, and reads as before in this one", () => {
    expect(dueLabel("2026-12-15T00:00:00.000Z", true, "UTC", NOW)).toBe("Tue 15")
    expect(dueLabel("2026-12-15T16:00:00.000Z", false, "UTC", NOW)).toBe("Tue 15, 16:00")
    expect(dueLabel("2025-01-15T00:00:00.000Z", true, "UTC", NOW)).toBe("Wed 15 Jan 2025")
    expect(dueLabel("2028-01-15T23:59:00.000Z", false, "UTC", NOW)).toBe("Sat 15 Jan 2028, 23:59")
    // Already 2027 where this reader is.
    const eve = Date.parse("2026-12-31T23:30:00.000Z")
    expect(dueLabel("2027-01-01T00:00:00.000Z", true, "Asia/Tokyo", eve)).toBe("Fri 1")
    expect(dueLabel("2027-01-01T00:00:00.000Z", true, "Europe/London", eve)).toBe("Fri 1 Jan 2027")
  })

  it("says the year in an at-risk line and in the deadline a fix would set", () => {
    vi.setSystemTime(NOW)
    const late = (dueAt: string) => riskLine({ kind: "deadline", todoId: "TSK-1", title: "t", state: "at_risk", shortfallMin: 0, dueAt } as AtRiskWire, "UTC", "UTC").detail
    expect(late("2028-01-15T16:00:00.000Z")).toBe("due Sat 15 Jan 2028, 16:00")
    expect(late("2028-01-16T00:00:00.000Z")).toBe("due Sat 15 Jan 2028")
    expect(late("2026-12-15T16:00:00.000Z")).toBe("due Tue 15, 16:00")
    const move = (dueAt: string, dateOnly: boolean) => fixLabel({ kind: "move_deadline", dueAt, dateOnly } as FixWire, "UTC")
    expect(move("2028-01-27T00:00:00.000Z", true)).toBe("Move deadline to Thu 27 Jan 2028")
    expect(move("2028-01-27T16:00:00.000Z", false)).toBe("Move deadline to Thu 27 Jan 2028, 16:00")
    expect(move("2026-12-17T00:00:00.000Z", true)).toBe("Move deadline to Thu 17 Dec")
  })
})
