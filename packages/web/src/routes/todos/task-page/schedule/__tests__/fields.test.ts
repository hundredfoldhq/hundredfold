import { describe, expect, it } from "vitest"
import type { TodoScheduleWire } from "@/lib/todo-schedule-api"
import { formatMinutes, parseMinutes } from "../duration"
import { repeatFields, scheduleFields } from "../fields"

const view = (over: Partial<TodoScheduleWire> = {}): TodoScheduleWire => ({
  todoId: "TSK-1", owner: "@operator", estimateMin: null, estimateKind: null, progressMin: 0, remainingMin: null,
  autoSchedule: false, minChunkMin: null, noChunks: false, dailyCapMin: null, scheduleId: null, deadlineKind: "soft",
  fixedStart: null, fixedDurationMin: null, version: 3, ...over,
})

const field = (over: Partial<TodoScheduleWire>, key: string, hasDueDate = true) =>
  scheduleFields(view(over), [{ id: "work", name: "Work hours" }], hasDueDate).find((entry) => entry.key === key)!

describe("durations", () => {
  it("writes minutes the way the rail shows them", () => {
    expect([formatMinutes(45), formatMinutes(120), formatMinutes(250)]).toEqual(["45m", "2h", "4h 10m"])
  })

  it("reads what people type, and refuses what it cannot", () => {
    for (const [text, minutes] of [["90", 90], ["45m", 45], ["1h", 60], ["1h 30m", 90], ["1h30", 90], ["1.5h", 90], ["1:15", 75]] as const) {
      expect(parseMinutes(text)).toBe(minutes)
    }
    for (const text of ["", "soon", "1:75", "-5", "1.5"]) expect(parseMinutes(text)).toBeNull()
  })
})

describe("the deadline's kind", () => {
  const keys = (over: Partial<TodoScheduleWire>, hasDueDate = true) =>
    scheduleFields(view(over), undefined, hasDueDate).map((entry) => entry.key)

  it("is offered for a due date somebody set, and not for the end of a repeat's period, which nobody set", () => {
    expect(keys({})).toContain("deadline")
    expect(keys({ dueFromRepeat: false })).toContain("deadline")
    // "Soft" would say a deadline was chosen: it was only the day the period ends.
    expect(keys({ dueFromRepeat: true })).not.toContain("deadline")
    expect(keys({}, false)).not.toContain("deadline")
  })
})

describe("scheduling fields", () => {
  it("marks an estimate nobody confirmed, and offers to confirm it", () => {
    for (const [estimateKind, mark] of [["suggested", "Suggested"], ["default", "Default"]] as const) {
      const estimate = field({ estimateMin: 45, estimateKind }, "estimate")
      expect([estimate.value, estimate.mark]).toEqual(["~45m", mark])
      expect(estimate.choices[0]).toMatchObject({ key: "confirm", patch: { estimateKind: "confirmed" } })
    }
    const confirmed = field({ estimateMin: 45, estimateKind: "confirmed" }, "estimate")
    expect([confirmed.value, confirmed.mark]).toEqual(["45m", undefined])
    expect(confirmed.choices.map((choice) => choice.key)).not.toContain("confirm")
  })

  it("confirms an estimate that is picked or typed, even one equal to the guess", () => {
    const estimate = field({ estimateMin: 30, estimateKind: "default" }, "estimate")
    expect(estimate.choices.find((choice) => choice.key === "30")!.patch).toEqual({ estimateMin: 30, estimateKind: "confirmed" })
    expect(estimate.custom!.patch(50)).toEqual({ estimateMin: 50, estimateKind: "confirmed" })
  })

  it("says how chunking, the cap, progress and the schedule stand", () => {
    expect(field({}, "chunk").value).toBe("Default")
    expect(field({ noChunks: true, minChunkMin: 30 }, "chunk").value).toBe("Don't split")
    // Choosing a size turns splitting back on.
    expect(field({ noChunks: true }, "chunk").choices.find((choice) => choice.key === "60")!.patch).toEqual({ minChunkMin: 60, noChunks: false })
    expect(field({ dailyCapMin: 120 }, "cap").value).toBe("2h a day")
    expect(field({ estimateMin: 360, progressMin: 250 }, "progress").value).toBe("4h 10m of 6h")
    expect(field({ progressMin: 20 }, "progress").value).toBe("20m done")
    expect(field({ scheduleId: "work" }, "schedule").value).toBe("Work hours")
    expect(field({ scheduleId: null }, "schedule").value).toBe("Default")
    // Not "Schedule" (the group's own name) and not a word that says the hours are for work.
    expect(field({}, "schedule").label).toBe("Hours")
  })

  it("offers the deadline's kind only when there is a due date", () => {
    expect(field({ deadlineKind: "hard" }, "deadline").value).toBe("Hard")
    expect(field({}, "deadline", false)).toBeUndefined()
  })

  it("never calls a set schedule it cannot name the default, and offers no choice where none can be read", () => {
    const named = (scheduleId: string | null, readable?: []) => scheduleFields(view({ scheduleId }), readable, true).find((f) => f.key === "schedule")!
    expect(named("s-1")).toMatchObject({ value: "Custom", readOnly: true })
    expect(named(null)).toMatchObject({ value: "Default", readOnly: true })
    expect(named("s-gone", [])).toMatchObject({ value: "Custom", readOnly: false })
  })
})

describe("a repeating Todo's scheduling fields", () => {
  const plain = { estimateMin: null, minChunkMin: null, noChunks: false, dailyCapMin: null, scheduleId: null, deadlineKind: "soft" as const }

  it("are the Todo's own, in the same order, words and choices, without the progress only a Todo makes", () => {
    const schedules = [{ id: "work", name: "Work hours" }]
    const todo = scheduleFields(view(plain), schedules, true).filter((entry) => entry.key !== "progress")
    const repeat = repeatFields(plain, schedules)
    expect(repeat.map((entry) => [entry.key, entry.label])).toEqual(todo.map((entry) => [entry.key, entry.label]))
    for (const key of ["chunk", "cap", "schedule", "deadline"]) {
      const of = (fields: typeof repeat | typeof todo) => fields.find((entry) => entry.key === key)!
      expect(of(repeat).value).toBe(of(todo).value)
      expect(of(repeat).choices).toEqual(of(todo).choices)
    }
  })

  it("has the calendar's default for an estimate, which is none of its own", () => {
    const estimate = (estimateMin: number | null) => repeatFields({ ...plain, estimateMin }, []).find((entry) => entry.key === "estimate")!
    expect(estimate(null).value).toBe("Default")
    expect(estimate(null).choices[0]).toEqual({ key: "default", label: "Calendar default", checked: true, patch: { estimateMin: null } })
    expect([estimate(45).value, estimate(45).mark]).toEqual(["45m", undefined])
    expect(estimate(null).custom!.patch(50)).toEqual({ estimateMin: 50 })
  })
})
