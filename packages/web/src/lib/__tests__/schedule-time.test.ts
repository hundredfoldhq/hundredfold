import { describe, expect, it } from "vitest"
import { formatDispatch, formatFullDispatch, formatFullWhen, formatWhen, MAX_SCHEDULE_DAYS, nextStep, parseClock, schedulePresets, scheduleRefusal, startsWords, stepClock } from "../schedule-time"

// Local-time constructor: the helpers read the viewer's zone, so the fixtures are built in it too.
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min)
const ids = (now: Date) => schedulePresets(now).map((p) => p.id)

describe("schedulePresets", () => {
  it("offers the four choices on a weekday morning", () => {
    const wednesday = at(2026, 12, 9, 10, 20)
    expect(ids(wednesday)).toEqual(["hour", "evening", "tomorrow", "monday"])
    const byId = Object.fromEntries(schedulePresets(wednesday).map((p) => [p.id, p.at]))
    expect(byId.hour).toEqual(at(2026, 12, 9, 11, 20))
    expect(byId.evening).toEqual(at(2026, 12, 9, 18, 0))
    expect(byId.tomorrow).toEqual(at(2026, 12, 10, 9, 0))
    expect(byId.monday).toEqual(at(2026, 12, 14, 9, 0))
  })

  it("drops This evening from 17:00 on", () => {
    expect(ids(at(2026, 12, 9, 16, 59))).toContain("evening")
    expect(ids(at(2026, 12, 9, 17, 0))).not.toContain("evening")
  })

  it("keeps In 1 hour on the minute and across midnight", () => {
    const late = schedulePresets(at(2026, 12, 9, 23, 30, ))[0]
    expect(late.at).toEqual(at(2026, 12, 10, 0, 30))
  })

  it("drops Monday when Monday is tomorrow, and means next week on a Monday", () => {
    expect(ids(at(2026, 12, 13, 10, 0))).not.toContain("monday") // a Sunday
    const monday = schedulePresets(at(2026, 12, 14, 10, 0)).find((p) => p.id === "monday")
    expect(monday?.at).toEqual(at(2026, 12, 21, 9, 0))
    const saturday = schedulePresets(at(2026, 12, 12, 10, 0)).find((p) => p.id === "monday")
    expect(saturday?.at).toEqual(at(2026, 12, 14, 9, 0))
  })
})

describe("parseClock", () => {
  it.each([
    ["9", 9, 0], ["09:30", 9, 30], ["9:05", 9, 5], ["930", 9, 30], ["0930", 9, 30], ["9.30", 9, 30],
    ["9pm", 21, 0], ["12am", 0, 0], ["12:15 pm", 12, 15], ["23:59", 23, 59], [" 7:00 ", 7, 0],
  ])("reads %s", (text, hour, minute) => expect(parseClock(text)).toEqual({ hour, minute }))

  it.each(["", "24:00", "9:60", "13pm", "0pm", "abc", "9:3", "1:2:3"])("refuses %j", (text) => expect(parseClock(text)).toBeNull())
})

describe("stepClock", () => {
  it("steps by a quarter hour and wraps inside the day", () => {
    expect(stepClock(9, 0, 1)).toEqual({ hour: 9, minute: 15 })
    expect(stepClock(9, 0, -1)).toEqual({ hour: 8, minute: 45 })
    expect(stepClock(23, 45, 1)).toEqual({ hour: 0, minute: 0 })
    expect(stepClock(0, 0, -1)).toEqual({ hour: 23, minute: 45 })
  })

  it("lands on the next grid line from an off-grid time", () => {
    expect(stepClock(9, 7, 1)).toEqual({ hour: 9, minute: 15 })
    expect(stepClock(9, 7, -1)).toEqual({ hour: 9, minute: 0 })
  })
})

describe("nextStep", () => {
  it("rounds up to the next quarter hour, a minute ahead at least", () => {
    expect(nextStep(at(2026, 12, 9, 10, 7))).toEqual(at(2026, 12, 9, 10, 15))
    expect(nextStep(at(2026, 12, 9, 10, 15))).toEqual(at(2026, 12, 9, 10, 30))
    expect(nextStep(at(2026, 12, 9, 10, 59))).toEqual(at(2026, 12, 9, 11, 0))
  })
})

describe("formatWhen", () => {
  const now = at(2026, 12, 9, 10, 0) // a Wednesday
  it("says today, tomorrow and the weekday, then the date", () => {
    expect(formatWhen(at(2026, 12, 9, 18, 0).toISOString(), now)).toBe("Today 18:00")
    expect(formatWhen(at(2026, 12, 10, 9, 0).toISOString(), now)).toBe("Tomorrow 09:00")
    expect(formatWhen(at(2026, 12, 14, 9, 0).toISOString(), now)).toBe("Mon 09:00")
    expect(formatWhen(at(2026, 12, 16, 9, 0).toISOString(), now)).toBe("Dec 16, 09:00")
    expect(formatWhen(at(2027, 1, 4, 9, 5).toISOString(), now)).toBe("Jan 4, 2027, 09:05")
  })
  it("returns what it cannot read", () => expect(formatWhen("not a date", now)).toBe("not a date"))
})

describe("scheduleRefusal", () => {
  const now = at(2026, 12, 9, 10, 0)
  it("refuses a time that has passed and one beyond the horizon", () => {
    expect(scheduleRefusal(at(2026, 12, 9, 9, 59), now)).toBe("That time has passed.")
    expect(scheduleRefusal(now, now)).toBe("That time has passed.")
    expect(scheduleRefusal(new Date(now.getTime() + (MAX_SCHEDULE_DAYS + 1) * 86_400_000), now)).toMatch(/within 366 days/)
    expect(scheduleRefusal(at(2026, 12, 9, 10, 1), now)).toBeNull()
  })
  it("refuses a time after the latest allowed", () => {
    expect(scheduleRefusal(at(2026, 12, 12, 9, 0), now, at(2026, 12, 11, 12, 0).toISOString())).toBe("That is after the due date.")
    expect(scheduleRefusal(at(2026, 12, 11, 9, 0), now, at(2026, 12, 11, 12, 0).toISOString())).toBeNull()
  })
})

describe("startsWords and formatFullWhen", () => {
  const now = at(2026, 12, 9, 10, 20) // a Wednesday

  it("words the chip as prose: the day word is lower-case after Starts, a weekday keeps its capital", () => {
    expect(startsWords(formatWhen(at(2026, 12, 9, 18).toISOString(), now))).toBe("Starts today 18:00")
    expect(startsWords(formatWhen(at(2026, 12, 10, 9).toISOString(), now))).toBe("Starts tomorrow 09:00")
    expect(startsWords(formatWhen(at(2026, 12, 14, 9).toISOString(), now))).toBe("Starts Mon 09:00")
    expect(startsWords(formatWhen(at(2026, 12, 28, 9).toISOString(), now))).toBe("Starts Dec 28, 09:00")
  })

  it("gives the full date, year and 24-hour time for a tooltip", () => {
    expect(formatFullWhen(at(2026, 12, 14, 9).toISOString())).toBe("Mon, Dec 14, 2026, 09:00")
    expect(formatFullWhen("not a date")).toBe("not a date")
  })
})

describe("in a time zone that is not the browser's", () => {
  const ZONE = "Pacific/Auckland" // UTC+13 in December
  const now = new Date("2026-12-09T12:00:00Z") // Thu 10 Dec, 01:00 there

  it("reads a time, its day and the presets there", () => {
    expect(formatWhen("2026-12-09T20:00:00Z", now, ZONE)).toBe("Today 09:00")
    expect(formatWhen("2026-12-10T20:00:00Z", now, ZONE)).toBe("Tomorrow 09:00")
    expect(formatFullWhen("2026-12-09T20:00:00Z", ZONE)).toBe("Thu, Dec 10, 2026, 09:00")
    expect(schedulePresets(now, ZONE).map((preset) => [preset.id, preset.at.toISOString()])).toEqual([
      ["hour", "2026-12-09T13:00:00.000Z"],
      ["evening", "2026-12-10T05:00:00.000Z"],
      ["tomorrow", "2026-12-10T20:00:00.000Z"],
      ["monday", "2026-12-13T20:00:00.000Z"],
    ])
  })
})

describe("formatDispatch", () => {
  const now = new Date("2026-12-09T12:00:00Z")
  // A whole day that begins at midnight in London, read by someone in New York, where that is the evening before.
  const whole = { startAt: "2026-12-20T00:00:00.000Z", startDateOnly: true }

  it("names a whole day as that day in every zone, with no time", () => {
    for (const zone of ["Europe/London", "America/New_York", "Pacific/Auckland"]) {
      expect(formatDispatch(whole, "2026-12-20T00:00:00.000Z", zone, now)).toBe("Dec 20")
      expect(formatFullDispatch(whole, "2026-12-20T00:00:00.000Z", zone)).toBe("Sun, Dec 20, 2026")
    }
    const tomorrow = { startAt: "2026-12-10T00:00:00.000Z", startDateOnly: true }
    expect(startsWords(formatDispatch(tomorrow, "2026-12-10T05:00:00.000Z", "America/New_York", now))).toBe("Starts tomorrow")
  })

  it("names a time in the reader's zone", () => {
    const timed = { startAt: "2026-12-09T18:00:00.000Z", startDateOnly: false }
    expect(formatDispatch(timed, timed.startAt, "America/New_York", now)).toBe("Today 13:00")
    expect(formatFullDispatch(timed, timed.startAt, "America/New_York")).toBe("Wed, Dec 9, 2026, 13:00")
  })
})
