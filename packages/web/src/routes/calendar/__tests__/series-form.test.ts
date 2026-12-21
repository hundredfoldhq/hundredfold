import { describe, expect, it } from "vitest"
import type { SeriesInput } from "@/lib/calendar-api"
import { asNew, seriesForm, seriesInput, takeTyped, typedIn } from "../series/series-form"
import { ruleText, seriesDetail, seriesWarning, stackText } from "../series/series-text"
import { occurrenceIndex } from "../use-series"
import { seriesFixture } from "./series-fixtures"

describe("the series form", () => {
  const filled = { ...seriesForm(undefined, "2026-03-06", "ops"), title: "Weekly review" }

  it("sends the gateway what it holds, leaving the owner's defaults to it and the stack limit to a must-do", () => {
    expect(seriesInput(filled)).toEqual({
      board: "ops", template: { title: "Weekly review", estimateMin: null }, rule: { freq: "weekly", interval: 1 }, fixedTime: null,
      kind: "must_do", startsOn: "2026-03-06", endsOn: null, paused: false,
    })
    expect(seriesInput({ ...filled, stackLimit: "3", estimateMin: 45 })).toMatchObject({ stackLimit: 3, template: { estimateMin: 45 } })
    const skippable = seriesInput({ ...filled, kind: "skippable", freq: "weekly", days: ["mon", "fri"], fixedTime: "07:00", stackLimit: "3" })
    expect(skippable).toEqual(expect.objectContaining({ kind: "skippable", fixedTime: "07:00", rule: { freq: "weekly", interval: 1, days: ["mon", "fri"] }, template: { title: "Weekly review", estimateMin: null } }))
    expect(skippable).not.toHaveProperty("stackLimit")
  })

  it("sends a preferred time in the template with how far it may move, and none with a fixed time", () => {
    const around = seriesInput({ ...filled, preferredTime: "12:30", preferredFlex: "120" })
    expect(around).toMatchObject({ fixedTime: null, template: { title: "Weekly review", preferredTime: "12:30", preferredFlexMin: 120 } })
    // A fixed time is what a repeat has when it has both: the editor never sends both, and nor does the form.
    expect(seriesInput({ ...filled, preferredTime: "12:30", fixedTime: "07:00" })).toMatchObject({ fixedTime: "07:00", template: { title: "Weekly review", estimateMin: null } })
    expect((seriesInput({ ...filled, preferredTime: "12:30", fixedTime: "07:00" }) as { template: object }).template).not.toHaveProperty("preferredTime")
    expect((seriesInput(filled) as { template: object }).template).not.toHaveProperty("preferredTime")
  })

  it("takes a preferred time off a repeat that had one by sending none, and reads one from the repeat", () => {
    const had = seriesFixture({ template: { title: "Walk", estimateMin: 30, preferredTime: "12:30", preferredFlexMin: 30 } })
    const form = seriesForm(had, "2026-03-06", "ops")
    expect(form).toMatchObject({ preferredTime: "12:30", preferredFlex: "30", preferredWas: true })
    expect(seriesInput({ ...form, preferredTime: "" })).toMatchObject({ template: { preferredTime: null } })
    expect(seriesInput(form)).toMatchObject({ template: { preferredTime: "12:30", preferredFlexMin: 30 } })
    expect(seriesForm(seriesFixture(), "2026-03-06", "ops")).toMatchObject({ preferredTime: "", preferredFlex: "60", preferredWas: false })
  })

  it("says a repeat's preferred time under its title", () => {
    expect(seriesDetail(seriesFixture({ template: { title: "Walk", estimateMin: 60, preferredTime: "12:30", preferredFlexMin: 60 } }))).toBe("Every Fri · around 12:30 · 1h")
    expect(seriesDetail(seriesFixture({ fixedTime: "07:00", template: { title: "Walk", estimateMin: 60 } }))).toBe("Every Fri · at 07:00 · 1h")
    // Any time that day names no clock, whatever it is held with.
    expect(seriesDetail(seriesFixture({ template: { title: "Walk", estimateMin: 60, preferredTime: "00:00", preferredFlexMin: 1440 } }))).toBe("Every Fri · any time that day · 1h")
  })

  it.each([
    ["a preferred time that is not a time", { preferredTime: "noon" }, "Give the time like 12:30"],
    ["no title", { title: " " }, "Give it a title"],
    ["no board", { board: "" }, "Choose a board"],
    ["a rule interval of 0", { interval: "0" }, "Repeat every a number from 1 to 99"],
    ["a month day of 32", { freq: "monthly" as const, monthDay: "32" }, "The day of the month is from 1 to 31"],
    ["a stack limit of 0", { stackLimit: "0" }, "The stack limit is from 1 to 100"],
    ["an end before the start", { endsOn: "2026-03-01" }, "It cannot end before it starts"],
  ])("refuses %s", (_, patch, message) => expect(seriesInput({ ...filled, ...patch })).toBe(message))

  it("takes what is typed in a picker and not set there, and will not be saved with what it cannot use", () => {
    const typed = { ...filled, ...typedIn(filled, "fixed", { patch: { fixedTime: "08:00", preferredTime: "" } }) }
    expect(takeTyped(typed)).toEqual({ ...filled, fixedTime: "08:00" })
    const wrong = takeTyped({ ...typed, ...typedIn(typed, "cap", { text: "x", problem: "Daily cap: no" }) })
    expect(wrong).toMatchObject({ fixedTime: "08:00", typed: { cap: { text: "x" } } })
    expect(seriesInput(wrong)).toBe("Daily cap: no")
    expect(seriesInput({ ...wrong, ...typedIn(wrong, "cap") })).toMatchObject({ fixedTime: "08:00" })
    expect(asNew(wrong, false).typed).toEqual({})
  })

  it("names the agent when it starts one, says so when it stops, and says nothing of it otherwise", () => {
    const template = (patch: Partial<typeof filled>) => (seriesInput({ ...filled, ...patch }) as { template: object }).template
    expect(template({ start: true, employee: "ada" })).toEqual({ title: filled.title.trim(), estimateMin: null, assignee: "ada", autoStart: true })
    const was = { ...filled.was, employee: "ada", start: true }
    expect(template({ start: false, employee: "ada", was })).toEqual({ title: filled.title.trim(), estimateMin: null, autoStart: false })
    expect(template({ start: false, employee: "", was })).toMatchObject({ assignee: null, autoStart: false })
    // Left as it was, neither is said: a board member, who may set neither, can still save the rest.
    expect(template({ start: true, employee: "ada", was })).toEqual({ title: filled.title.trim(), estimateMin: null })
    expect(template({})).not.toHaveProperty("autoStart")
    expect(seriesInput({ ...filled, start: true, employee: "" })).toBe("Choose the agent to start")
  })

  describe("the template's scheduling fields, priority and description", () => {
    const FULL = {
      title: "Report", body: "The **numbers**", priority: 3, estimateMin: 240, minChunkMin: 60, noChunks: false, dailyCapMin: 120, scheduleId: "sch_evenings", deadlineKind: "hard" as const,
    }
    const template = (form: ReturnType<typeof seriesForm>) => (seriesInput(form) as SeriesInput).template

    it("reads each one the template has, and what a Todo has by itself for one it does not name", () => {
      expect(seriesForm(seriesFixture({ template: FULL }), "2026-03-06", "")).toMatchObject({
        body: "The **numbers**", priority: 3, estimateMin: 240, minChunkMin: 60, noChunks: false, dailyCapMin: 120, scheduleId: "sch_evenings", deadlineKind: "hard",
      })
      expect(seriesForm(seriesFixture(), "2026-03-06", "")).toMatchObject({
        body: null, priority: 2, estimateMin: 60, minChunkMin: null, noChunks: false, dailyCapMin: null, scheduleId: null, deadlineKind: "soft",
      })
    })

    it("names only what was changed, so a save wipes nothing and is not refused for hours that are gone", () => {
      const form = seriesForm(seriesFixture({ template: FULL }), "2026-03-06", "")
      expect(template({ ...form, title: "Monthly report" })).toEqual({ title: "Monthly report", estimateMin: 240 })
      expect(template({ ...form, noChunks: true })).toEqual({ title: "Report", estimateMin: 240, noChunks: true })
    })

    it("says so when one is put back to the calendar's own", () => {
      const form = seriesForm(seriesFixture({ template: FULL }), "2026-03-06", "")
      expect(template({ ...form, body: null, priority: 2, minChunkMin: null, dailyCapMin: null, scheduleId: null, deadlineKind: "soft" })).toEqual({
        title: "Report", estimateMin: 240, body: null, priority: 2, minChunkMin: null, dailyCapMin: null, scheduleId: null, deadlineKind: "soft",
      })
    })

    it("comes back from the gateway as it was sent", () => {
      const sent = template({ ...filled, body: "Notes", priority: 1, minChunkMin: 30, dailyCapMin: 60, scheduleId: "sch_1", deadlineKind: "hard" })
      const again = seriesForm(seriesFixture({ template: sent }), "2026-03-06", "")
      expect(again).toMatchObject({ body: "Notes", priority: 1, minChunkMin: 30, noChunks: false, dailyCapMin: 60, scheduleId: "sch_1", deadlineKind: "hard" })
      expect(template(again)).toEqual({ title: "Weekly review", estimateMin: null })
    })

    it("says all of it again for a second repeat begun from this one, with nobody to start for a board member", () => {
      const form = seriesForm(seriesFixture({ parentId: "TSK-5", template: { ...FULL, assignee: "ada", autoStart: true } }), "2026-03-06", "")
      const { noChunks: _same, ...said } = FULL
      expect(template(asNew(form, false))).toEqual({ ...said, assignee: "ada", autoStart: true })
      expect(template(asNew(form, true))).toEqual(said)
    })
  })

  it("reads an existing series back into the form", () => {
    const form = seriesForm(seriesFixture({ rule: { freq: "monthly", interval: 2, monthDay: 15 }, endsOn: "2026-12-31", paused: true }), "2026-03-06", "")
    expect(form).toMatchObject({ freq: "monthly", interval: "2", monthDay: "15", endsOn: "2026-12-31", paused: true, board: "ops", title: "Weekly review" })
  })
})

describe("what a series says about itself", () => {
  it("names its rule", () => {
    expect(ruleText({ freq: "daily", interval: 1 })).toBe("Every day")
    expect(ruleText({ freq: "weekly", interval: 1, days: ["mon", "wed", "fri"] })).toBe("Every Mon, Wed and Fri")
    expect(ruleText({ freq: "weekly", interval: 2, days: ["fri"] })).toBe("Every 2 weeks on Fri")
    // Said in the week's order, whatever order they were chosen in, and all seven as what they are.
    expect(ruleText({ freq: "weekly", interval: 1, days: ["fri", "mon", "wed"] })).toBe("Every Mon, Wed and Fri")
    expect(ruleText({ freq: "weekly", interval: 1, days: ["mon", "wed", "fri", "sat", "sun", "tue", "thu"] })).toBe("Every day")
    expect(ruleText({ freq: "weekly", interval: 2, days: ["mon", "wed", "fri", "sat", "sun", "tue", "thu"] })).toBe("Every 2 weeks, on every day")
    expect(ruleText({ freq: "monthly", interval: 1, monthDay: 1 })).toBe("Every month on the 1st")
    expect(ruleText({ freq: "monthly", interval: 3, monthDay: 22 })).toBe("Every 3 months on the 22nd")
  })

  it("says what stacks and what is wrong, in words", () => {
    expect(stackText(2)).toBe("×2 overdue")
    expect(stackText(1)).toBe("Overdue")
    expect(stackText(0)).toBe("")
    expect(seriesWarning(seriesFixture({ atRisk: { kind: "stack_full", open: 5, limit: 5, waiting: 3 } }))).toBe("Stack full (5 of 5): 3 waiting")
    expect(seriesWarning(seriesFixture({ problem: { code: "board_unreadable", message: "x" } }))).toContain("no longer readable")
    expect(seriesWarning(seriesFixture({ problem: { code: "board_read_only", message: "x" } }))).toBe("You can no longer add to its board, so it makes nothing")
    expect(seriesWarning(seriesFixture({ problem: { code: "board_archived", message: "x" } }))).toBe("Its board is archived, so it makes nothing")
    expect(seriesDetail(seriesFixture({ fixedTime: "07:00", paused: true }))).toBe("Every Fri · at 07:00 · 1h · Paused")
  })

  it("indexes each occurrence by its Todo, the oldest open one heading the stack", () => {
    const index = occurrenceIndex([seriesFixture()])
    expect([...index.values()].map((info) => [info.occurrence.todoId, info.head])).toEqual([["TSK-10", false], ["TSK-11", true], ["TSK-12", false]])
  })
})
