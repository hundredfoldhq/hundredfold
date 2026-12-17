import { describe, expect, it } from "vitest"
import { formatDispatch, formatNight, nextClockTime, formatFullDispatch, formatFullWhen, formatWhen, MAX_SCHEDULE_DAYS, nextStep, parseClock, schedulePresets, scheduleRefusal, startsWords, stepClock } from "../schedule-time"

// Local-time constructor: the helpers read the viewer's zone, so the fixtures are built in it too.
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min)
const ids = (now: Date) => schedulePresets(now).map((p) => p.id)

describe("schedulePresets", () => {
  it("offers the six choices on a weekday morning", () => {
    const wednesday = at(2026, 12, 9, 10, 20)
    expect(ids(wednesday)).toEqual(["hour", "evening", "tomorrow", "monday", "midnight", "1am"])
    const byId = Object.fromEntries(schedulePresets(wednesday).map((p) => [p.id, p.at]))
    expect(byId.hour).toEqual(at(2026, 12, 9, 11, 20))
    expect(byId.evening).toEqual(at(2026, 12, 9, 18, 0))
    expect(byId.tomorrow).toEqual(at(2026, 12, 10, 9, 0))
    expect(byId.monday).toEqual(at(2026, 12, 14, 9, 0))
    expect(byId.midnight).toEqual(at(2026, 12, 10, 0, 0))
    expect(byId["1am"]).toEqual(at(2026, 12, 10, 1, 0))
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

describe("the 1am preset (next 01:00)", () => {
  const oneAm = (now: Date, zone?: string) => schedulePresets(now, zone).find((p) => p.id === "1am")!
  const London = "Europe/London"

  it("is tonight's 01:00 when it is late evening, so the night after the evening it was pressed", () => {
    expect(oneAm(at(2026, 12, 16, 23, 30)).at).toEqual(at(2026, 12, 17, 1, 0))
    expect(oneAm(at(2026, 12, 16, 12, 0)).at).toEqual(at(2026, 12, 17, 1, 0))
  })

  it("is today's 01:00 when it is early morning and 01:00 is still ahead", () => {
    expect(oneAm(at(2026, 12, 17, 0, 30)).at).toEqual(at(2026, 12, 17, 1, 0))
    expect(oneAm(at(2026, 12, 17, 0, 0)).at).toEqual(at(2026, 12, 17, 1, 0))
  })

  it("is tomorrow's 01:00 once 01:00 has come, exactly at it included", () => {
    expect(oneAm(at(2026, 12, 17, 1, 0)).at).toEqual(at(2026, 12, 18, 1, 0))
    expect(oneAm(at(2026, 12, 17, 1, 1)).at).toEqual(at(2026, 12, 18, 1, 0))
    expect(oneAm(new Date(at(2026, 12, 17, 1, 0).getTime() + 30_000)).at).toEqual(at(2026, 12, 18, 1, 0))
    expect(oneAm(new Date(at(2026, 12, 17, 1, 0).getTime() - 1)).at).toEqual(at(2026, 12, 17, 1, 0))
  })

  it("rolls over a month and a year end", () => {
    expect(oneAm(at(2026, 12, 31, 14, 0)).at).toEqual(at(2027, 1, 1, 1, 0))
    expect(oneAm(at(2027, 2, 28, 3, 0)).at).toEqual(at(2027, 3, 1, 1, 0))
  })

  it("reads 01:00 on the clock of the zone it is given, not the browser's", () => {
    // 23:30 UTC on 16 Dec is 10:30 on the 17th in Auckland (UTC+13): the next 01:00 there is the 18th, 12:00 UTC the 17th.
    expect(oneAm(new Date("2026-12-16T23:30:00Z"), "Pacific/Auckland").at.toISOString()).toBe("2026-12-17T12:00:00.000Z")
    // 00:30 in New York (UTC-5) on the 17th: 01:00 there is half an hour away.
    expect(oneAm(new Date("2026-12-17T05:30:00Z"), "America/New_York").at.toISOString()).toBe("2026-12-17T06:00:00.000Z")
  })

  it("is 01:00 local on the night the clocks go back (the hour repeats: the first one)", () => {
    // 25 Oct 2026, London: 02:00 BST becomes 01:00 GMT, so 01:00 happens at 00:00Z (BST) and again at 01:00Z (GMT).
    const night = oneAm(new Date("2026-10-24T20:00:00Z"), London).at
    expect(night.toISOString()).toBe("2026-10-25T00:00:00.000Z")
    expect(formatNight(night, London)).toBe("Sun 25 Oct, 01:00")
    // Once the first 01:00 has passed, the next one is the following night's, not the repeat.
    expect(oneAm(new Date("2026-10-25T00:30:00Z"), London).at.toISOString()).toBe("2026-10-26T01:00:00.000Z")
  })

  it("lands where the gateway would put it on the night the clocks go forward (01:00 does not exist)", () => {
    // 29 Mar 2026, London: 01:00 GMT jumps to 02:00 BST, so there is no 01:00; the instant is 02:00 BST, the same 01:00Z.
    const night = oneAm(new Date("2026-03-28T20:00:00Z"), London).at
    expect(night.toISOString()).toBe("2026-03-29T01:00:00.000Z")
    expect(formatNight(night, London)).toBe("Sun 29 Mar, 02:00")
  })

  it("keeps the ordinary night either side of a change", () => {
    expect(oneAm(new Date("2026-03-27T20:00:00Z"), London).at.toISOString()).toBe("2026-03-28T01:00:00.000Z")
    expect(oneAm(new Date("2026-03-29T20:00:00Z"), London).at.toISOString()).toBe("2026-03-30T00:00:00.000Z")
  })
})

describe("nextClockTime and the Midnight preset", () => {
  it("is the next 00:00, tomorrow's from late evening and from exactly midnight", () => {
    expect(nextClockTime(at(2026, 12, 16, 23, 59), "00:00")).toEqual(at(2026, 12, 17, 0, 0))
    expect(nextClockTime(at(2026, 12, 17, 0, 0), "00:00")).toEqual(at(2026, 12, 18, 0, 0))
    expect(schedulePresets(at(2026, 12, 16, 22, 0)).find((p) => p.id === "midnight")?.at).toEqual(at(2026, 12, 17, 0, 0))
  })
})

describe("formatNight", () => {
  it("says the day and the clock: Thu 17 Dec, 01:00", () => {
    expect(formatNight(at(2026, 12, 17, 1, 0))).toBe("Thu 17 Dec, 01:00")
    expect(formatNight(at(2026, 12, 1, 0, 0))).toBe("Tue 1 Dec, 00:00")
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
      ["midnight", "2026-12-10T11:00:00.000Z"],
      ["1am", "2026-12-10T12:00:00.000Z"],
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
