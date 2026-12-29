import { describe, expect, it } from "vitest"
import {
  cleanFieldValues,
  FILTER_FIELD_PARAMS,
  FILTER_FIELDS,
  dateRangeValue,
  dateValueFollowsClock,
  isDateValue,
  MAX_FIELD_VALUES,
  MAX_FIELD_VALUE_LENGTH,
  parseDateRange,
  readDateValue,
  readFieldFilters,
  writeFieldFilters,
} from "../todo-filter-params"

describe("field values", () => {
  it("trims, drops blanks and repeats, and keeps order", () => {
    expect(cleanFieldValues("label", [" bug ", "", "bug", "ui", "  "])).toEqual(["bug", "ui"])
  })

  it("keeps the gateway's caps: 50 values, 200 characters each", () => {
    const many = Array.from({ length: 80 }, (_, index) => `l${index}`)
    expect(cleanFieldValues("label", many)).toHaveLength(MAX_FIELD_VALUES)
    expect(cleanFieldValues("label", [`${"x".repeat(MAX_FIELD_VALUE_LENGTH)}`])).toHaveLength(1)
    expect(cleanFieldValues("label", [`${"x".repeat(MAX_FIELD_VALUE_LENGTH + 1)}`, "ok"])).toEqual(["ok"])
  })

  it("keeps only the priorities and sources the gateway knows", () => {
    expect(cleanFieldValues("priority", ["0", "3", "4", "-1", "high", "2.5"])).toEqual(["0", "3"])
    expect(cleanFieldValues("source", ["cron", "nope", "goal"])).toEqual(["cron", "goal"])
  })

  it("reads the sprint words in any case as the gateway's lower-case ones", () => {
    expect(cleanFieldValues("sprint", ["ACTIVE", "None", "Sprint 2"])).toEqual(["active", "none", "Sprint 2"])
  })

  it("drops blank values and the sprint word the gateway refuses as a filter", () => {
    expect(cleanFieldValues("label", ["", "  ", "bug"])).toEqual(["bug"])
    expect(cleanFieldValues("sprint", ["all", "ALL", "Sprint 2"])).toEqual(["Sprint 2"])
    expect(readFieldFilters(new URLSearchParams("sprint=all&label="))).toEqual({})
  })

  it("drops a label with no letter or digit, except the none word, and a value that is blank once control characters go", () => {
    expect(cleanFieldValues("label", ["---", "!!", "@none", "a-b", "\u00e9\u00e9", "lbl_0123456789ab"])).toEqual(["@none", "a-b", "lbl_0123456789ab"])
    expect(cleanFieldValues("agent", ["\u0000", " \t\n", "\u0001scout\u007f"])).toEqual(["scout"])
    expect(readFieldFilters(new URLSearchParams("label=%00&not.agent=%01%02"))).toEqual({})
  })
})

describe("field filters in a URL", () => {
  it("reads is and is not, and the plain name wins when a link carries both", () => {
    expect(readFieldFilters(new URLSearchParams("label=a&label=b&not.agent=x"))).toEqual({ label: { values: ["a", "b"] }, agent: { values: ["x"], not: true } })
    expect(readFieldFilters(new URLSearchParams("label=a&not.label=b"))).toEqual({ label: { values: ["a"] } })
  })

  it("reads the single assignee param as Agent, unless Agent is named", () => {
    expect(readFieldFilters(new URLSearchParams("assignee=scout"))).toEqual({ agent: { values: ["scout"] } })
    expect(readFieldFilters(new URLSearchParams("assignee=scout&not.agent=other"))).toEqual({ agent: { values: ["other"], not: true } })
  })

  it("writes what it reads", () => {
    const fields = { person: { values: ["@operator", "user:u1"], not: true }, sprint: { values: ["active"] } }
    const params = new URLSearchParams()
    writeFieldFilters(fields, params)
    expect(readFieldFilters(params)).toEqual(fields)
  })
})

describe("date filters", () => {
  it("takes the gateway's words for each date", () => {
    for (const word of ["today", "week", "month", "none", "ready", "later"]) expect(isDateValue("start", word)).toBe(true)
    for (const word of ["today", "week", "month", "none", "overdue"]) expect(isDateValue("due", word)).toBe(true)
    expect(isDateValue("due", "ready")).toBe(false)
    expect(isDateValue("start", "overdue")).toBe(false)
  })

  it("reads a range with either end open, and nothing malformed", () => {
    expect(parseDateRange("2026-12-20..2026-12-31")).toEqual({ from: "2026-12-20", to: "2026-12-31" })
    expect(parseDateRange("2026-12-20..")).toEqual({ from: "2026-12-20" })
    expect(parseDateRange("..2026-12-31")).toEqual({ to: "2026-12-31" })
    expect(parseDateRange("2026-12-20..2026-12-20")).toEqual({ from: "2026-12-20", to: "2026-12-20" })
    for (const bad of ["..", "2026-12-31..2026-12-20", "2026-02-31..", "2026-1-1..", "a..b", "2026-12-20", "2026-12-20..2026-12-21..2026-12-22"]) {
      expect(parseDateRange(bad)).toBeNull()
    }
  })

  it("builds a range value, or none when both ends are empty", () => {
    expect(dateRangeValue("2026-12-20", undefined)).toBe("2026-12-20..")
    expect(dateRangeValue(undefined, "2026-12-31")).toBe("..2026-12-31")
    expect(dateRangeValue(undefined, undefined)).toBeUndefined()
  })

  it("drops an unusable value on read", () => {
    expect(readDateValue("start", " week ")).toBe("week")
    expect(readDateValue("start", "soon")).toBeUndefined()
    expect(readDateValue("due", null)).toBeUndefined()
  })

  it("follows the clock for every word but none, and for no range", () => {
    for (const word of ["today", "week", "month", "ready", "later", "overdue"]) expect(dateValueFollowsClock(word)).toBe(true)
    expect(dateValueFollowsClock("none")).toBe(false)
    expect(dateValueFollowsClock("2026-12-20..2026-12-31")).toBe(false)
    expect(dateValueFollowsClock(undefined)).toBe(false)
  })
})

describe("the params a filtered URL can carry", () => {
  it("are every field, plain and not.<name>", () => {
    expect([...FILTER_FIELD_PARAMS].sort()).toEqual([...FILTER_FIELDS, ...FILTER_FIELDS.map((field) => `not.${field}`)].sort())
  })
})

describe("project refs", () => {
  it("takes any department name before a project slug or a dash", () => {
    const refs = ["platform:website", "platform:-", "Customer Success:onboarding", "R&D?:q3-plan", "ops:eu:web", `a:${"s".repeat(40)}`]
    expect(cleanFieldValues("project", refs)).toEqual(refs)
  })

  it("drops what names no project", () => {
    const refs = ["platform", ":website", "platform:", "platform:Web", "platform:-web", "platform:a b", "platform:a.b", "platform:a_b", `a:${"s".repeat(41)}`]
    expect(cleanFieldValues("project", refs)).toEqual([])
  })
})
