import { describe, expect, it } from "vitest"
import { deadlineLimit, formatTodoDate, instantOf, isOverdue, shownDate, startsLater, todoDateOf, wireDate } from "../todo-dates"

describe("a Todo's dates", () => {
  it("shows a date-only value as the UTC date of its instant in every zone", () => {
    for (const zone of ["Pacific/Pago_Pago", "UTC", "Pacific/Kiritimati"]) {
      // What the old picker wrote for a due date (noon) and a start date (midnight), now flagged date-only.
      expect(formatTodoDate("2026-12-16T12:00:00.000Z", true, zone)).toBe("Dec 16")
      expect(formatTodoDate("2026-12-16T00:00:00.000Z", true, zone)).toBe("Dec 16")
    }
  })

  it("shows a timed value in the user's zone, with its time", () => {
    expect(formatTodoDate("2026-12-16T23:30:00.000Z", false, "UTC")).toBe("Dec 16, 23:30")
    expect(formatTodoDate("2026-12-16T23:30:00.000Z", false, "Asia/Tokyo")).toBe("Dec 17, 08:30")
    expect(formatTodoDate("2026-07-16T12:00:00.000Z", false, "Europe/London")).toBe("Jul 16, 13:00")
    expect(formatTodoDate("not a date", false, "UTC")).toBe("")
  })

  it("sends a bare date for a whole day and a time without an offset otherwise", () => {
    expect(wireDate({ day: "2026-12-16", time: null })).toBe("2026-12-16")
    expect(wireDate({ day: "2026-12-16", time: "09:30" })).toBe("2026-12-16T09:30")
  })

  it("draws what the gateway will store: the zone's instant, across both kinds of clock change", () => {
    expect(instantOf({ day: "2026-12-16", time: null }, "Asia/Tokyo")).toBe("2026-12-16T00:00:00.000Z")
    expect(instantOf({ day: "2026-12-16", time: "09:00" }, "Asia/Tokyo")).toBe("2026-12-16T00:00:00.000Z")
    // 01:30 is skipped on 29 March in London, and happens twice on 25 October.
    expect(instantOf({ day: "2026-03-29", time: "01:30" }, "Europe/London")).toBe("2026-03-29T01:30:00.000Z")
    expect(instantOf({ day: "2026-10-25", time: "01:30" }, "Europe/London")).toBe("2026-10-25T00:30:00.000Z")
  })

  it("reads a Todo's own flags, and marks a chosen day date-only", () => {
    const item = { dueAt: "2026-12-16T12:00:00.000Z", dueDateOnly: true, startAt: "2026-12-14T09:00:00.000Z" }
    expect(todoDateOf(item, "dueAt", "UTC")).toEqual({ day: "2026-12-16", time: null })
    expect(todoDateOf(item, "startAt", "UTC")).toEqual({ day: "2026-12-14", time: "09:00" })
    expect(todoDateOf({}, "dueAt", "UTC")).toBeNull()
    expect(shownDate("dueAt", { day: "2026-12-16", time: null }, "UTC")).toEqual({ dueAt: "2026-12-16T00:00:00.000Z", dueDateOnly: true })
    expect(shownDate("startAt", { day: "2026-12-16", time: "08:00" }, "UTC")).toEqual({ startAt: "2026-12-16T08:00:00.000Z", startDateOnly: false })
    expect(shownDate("startAt", null, "UTC")).toEqual({ startAt: null, startDateOnly: false })
  })

  it("is overdue after the whole day, or once the time has passed", () => {
    const noon = Date.parse("2026-12-16T12:00:00.000Z")
    expect(isOverdue("2026-12-16T00:00:00.000Z", true, "UTC", noon)).toBe(false)
    expect(isOverdue("2026-12-15T12:00:00.000Z", true, "UTC", noon)).toBe(true)
    // Already the 17th where the user is.
    expect(isOverdue("2026-12-16T00:00:00.000Z", true, "Pacific/Kiritimati", noon)).toBe(true)
    expect(isOverdue("2026-12-16T11:59:00.000Z", false, "UTC", noon)).toBe(true)
    expect(isOverdue("2026-12-16T12:01:00.000Z", false, "UTC", noon)).toBe(false)
  })

  it("starts later until a whole day begins where the user is, or until a time passes", () => {
    const noon = Date.parse("2026-12-16T12:00:00.000Z")
    expect(startsLater("2026-12-17T00:00:00.000Z", true, "UTC", noon)).toBe(true)
    expect(startsLater("2026-12-17T00:00:00.000Z", true, "Pacific/Kiritimati", noon)).toBe(false)
    expect(startsLater("2026-12-16T12:01:00.000Z", false, "Pacific/Kiritimati", noon)).toBe(true)
    expect(startsLater("2026-12-16T12:00:00.000Z", false, "UTC", noon)).toBe(false)
  })

  it("a whole-day deadline allows any time of that day where the user is, and a timed one up to its time", () => {
    const whole = { dueAt: "2026-12-16T12:00:00.000Z", dueDateOnly: true }
    expect(deadlineLimit(whole, "America/New_York")).toBe("2026-12-17T04:59:00.000Z")
    expect(deadlineLimit({ dueAt: "2026-12-16T12:00:00.000Z" }, "America/New_York")).toBe("2026-12-16T12:00:00.000Z")
    expect(deadlineLimit({ dueAt: null }, "UTC")).toBeNull()
  })
})
