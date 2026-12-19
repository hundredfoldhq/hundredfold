import { describe, expect, it } from "vitest"
import type { LastRunWire, RunWire } from "@/lib/calendar-api"
import { answerBeside, changeSpan, historyRows, outcomeText, schedulerState, skipText, startedText, undoableRun, undoText } from "../runs/run-text"
import { lastRun, run } from "./fixtures"

const NOW = { zone: "UTC", now: Date.parse("2026-03-06T12:00:00.000Z") }
const NEXT = "2026-03-06T13:00:00.000Z"
const state = (patch: Partial<LastRunWire> | null, rest: { nextRunAt?: string | null; configProblems?: string[]; runsHeld?: string } = {}) =>
  schedulerState({ lastRun: patch && lastRun(patch), nextRunAt: NEXT, configProblems: [], runsHeld: null, ...rest }, NOW)

describe("the scheduler's line", () => {
  it.each<[string, Partial<LastRunWire> | null, string, string]>([
    ["never run", null, "Not run yet", "Next\u00a0~13:00"],
    ["running", { status: "running", endedAt: null }, "Running", "Started 11:02"],
    ["finished with changes", { changeCount: 3 }, "Up to date", "Last run 11:02 · 3 changes · next\u00a0~13:00"],
    ["finished with none", { changeCount: 0 }, "Up to date", "Last run 11:02 · No changes · next\u00a0~13:00"],
    ["failed", { status: "failed", failReason: "no_submit" }, "Failed", "Last run 11:02 · Ended without a plan · next\u00a0~13:00"],
    ["failed without its tools", { status: "failed", failReason: "tools_missing" }, "Failed", "Last run 11:02 · Its tools did not attach · next\u00a0~13:00"],
    ["stopped at its deadline", { status: "failed", failReason: "deadline" }, "Stopped", "Last run 11:02 · Stopped at its deadline · next\u00a0~13:00"],
    ["not started", { status: "refused" }, "Not started", "Last run 11:02 · Its session could not be started · next\u00a0~13:00"],
    ["cut off by a restart", { status: "interrupted" }, "Interrupted", "Last run 11:02 · The gateway restarted during it · next\u00a0~13:00"],
    ["undone", { status: "undone" }, "Undone", "Last run 11:02 · What it changed was put back · next\u00a0~13:00"],
  ])("says in words: %s", (_name, patch, label, line) => {
    expect(state(patch)).toMatchObject({ label, line })
  })

  it("is on hold while the config file has a problem, and promises no next run", () => {
    const held = state({ changeCount: 1 }, { configProblems: ["engine x is not allowed"] })
    expect(held).toMatchObject({ label: "On hold", warn: true })
    expect(held.line).not.toContain("next")
    // A run started before the file went wrong is still going.
    expect(state({ status: "running" }, { configProblems: ["x"] }).label).toBe("Running")
  })

  it("is on hold for a model with no known price without blaming the file, unless that is wrong too", () => {
    const runsHeld = "The price of the model x is not known"
    const held = state({ changeCount: 1 }, { runsHeld })
    expect(held).toMatchObject({ label: "On hold", warn: true, held: true, line: "Its model's price is not known · Last run 11:02 · 1 change" })
    expect(state(null, { runsHeld, configProblems: ["x"] }).line).toBe("Its config file has a problem")
  })

  it("names the day of a run that was not today, and says when none is due", () => {
    expect(state({ startedAt: "2026-03-04T11:02:00.000Z" }, { nextRunAt: null }).line).toBe("Last run Wed 4 Mar, 11:02 · No changes · no run scheduled")
  })
})

describe("the answer to Run now", () => {
  it("is nothing for a run that started, and a reason for each that did not", () => {
    expect(startedText({ runId: "run_1" })).toBeNull()
    expect(startedText({ skipped: "daily_cap" })).toContain("used its runs for today")
    expect(startedText({ skipped: "config_problem" })).toContain("config file has a problem")
    expect(startedText({ skipped: "unpriced_model" })).toContain("price of the model is not known")
    // The two cases in which the gateway does owe a run say so.
    expect(startedText({ skipped: "concurrency" })).toContain("starts shortly after one of them finishes")
    expect(startedText({ followUp: true })).toContain("Another follows")
    // Beside a line that already says what holds it, the reason is not said again; any other answer stands.
    const held = startedText({ skipped: "unpriced_model" })
    expect(answerBeside(held, true)).toBe("Not started: it is on hold until this is put right.")
    expect(answerBeside(held, false)).toBe(held)
    expect(answerBeside(startedText({ skipped: "daily_cap" }), true)).toContain("used its runs for today")
    expect(answerBeside(null, true)).toBeNull()
  })
})

describe("a run a board member's allowance stopped", () => {
  const words = "This member's limit is $0, so none of their employees' work or scheduler runs start. An owner can raise it."
  const stopped = (id: string, hour: string, summary: string | null): RunWire =>
    run({ id, status: "skipped", skipReason: "monthly_cost_cap", summary, startedAt: `2026-03-06T${hour}:00:00.000Z` })

  it("names the real reason, not the skip reason it is filed under, in the run, the history and Run now", () => {
    const mine = stopped("a", "11", words)
    expect(outcomeText(mine, 0)).toBe(words)
    expect(outcomeText(stopped("b", "10", null), 0)).toBe("The spending limit was reached")
    const [row] = historyRows([mine])
    expect(row).toMatchObject({ kind: "skips", words })
    expect(skipText("monthly_cost_cap", 1, words)).toBe(words)
    expect(skipText("monthly_cost_cap", 3, words)).toBe(`${words} (3 checks)`)
    expect(startedText({ skipped: "monthly_cost_cap", why: words })).toBe(`Not started: ${words}`)
    expect(startedText({ skipped: "monthly_cost_cap" })).toBe("Not started: the scheduler's spending limit has been reached.")
  })

  it("is not folded with a run stopped by the scheduler's own limit, which says something else", () => {
    const rows = historyRows([stopped("a", "11", words), stopped("b", "10", null), stopped("c", "09", null)])
    expect(rows.map((row) => (row.kind === "skips" ? [row.words, row.count] : row.kind))).toEqual([[words, 1], [null, 2]])
  })
})

describe("the history", () => {
  const quiet = (id: string, hour: string): RunWire => run({ id, status: "skipped", skipReason: "unchanged", startedAt: `2026-03-06T${hour}:00:00.000Z` })

  const skipped = (id: string, hour: string): RunWire => ({ ...quiet(id, hour), skipReason: "daily_cap" })

  it("folds skips in a row for one reason, and only those", () => {
    const rows = historyRows([quiet("a", "11"), quiet("b", "10"), run({ id: "c" }), quiet("d", "08"), skipped("e", "07"), skipped("f", "06")])
    expect(rows.map((row) => (row.kind === "run" ? row.run.id : [row.reason, row.count, row.from.slice(11, 13), row.to.slice(11, 13)]))).toEqual([["unchanged", 2, "10", "11"], "c", ["unchanged", 1, "08", "08"], ["daily_cap", 2, "06", "07"]])
  })

  it("offers undo for the last applied run alone, and for none while one is going", () => {
    const runs = [run({ id: "f", status: "failed" }), run({ id: "a" }), run({ id: "b" })]
    expect(undoableRun(runs)).toBe("a")
    expect(undoableRun([run({ id: "r", status: "running" }), ...runs])).toBeNull()
    expect(undoableRun([run({ id: "u", status: "undone" })])).toBeNull()
  })
})

describe("a change", () => {
  const span = (from: string, to: string) => ({ start: `2026-03-06T${from}:00.000Z`, end: `2026-03-06T${to}:00.000Z` })
  const moved = { op: "move", todoId: "TSK-1", blockId: "b1", before: span("08:00", "09:00"), after: span("10:00", "11:00"), why: "" } as const
  const sized = { op: "estimate", todoId: "TSK-2", blockId: null, before: { estimateMin: 30, estimateKind: "default" }, after: { estimateMin: 90, estimateKind: "suggested" }, why: "" } as const

  it("says where it was and went, and where undoing puts it", () => {
    expect(changeSpan(moved, "UTC")).toEqual({ from: "Fri 6 · 08:00", to: "Fri 6 · 10:00" })
    expect(changeSpan({ ...moved, op: "remove", after: null }, "UTC")).toEqual({ from: "Fri 6 · 08:00", to: "Removed" })
    expect(changeSpan({ ...moved, op: "place", before: null }, "UTC")).toEqual({ from: undefined, to: "Fri 6 · 10:00" })
    expect(changeSpan(sized, "UTC")).toEqual({ from: "Estimate ~30m", to: "~1h 30m" })
    const item = (op: "move" | "estimate" | "place", todoId: string, blockId: string | null) => undoText({ op, todoId, blockId, title: null }, [moved, sized], "UTC")
    expect(item("move", "TSK-1", "b1")).toBe("Back to Fri 6 · 08:00")
    expect(item("estimate", "TSK-2", null)).toBe("Estimate back to ~30m")
    expect(item("place", "TSK-3", "b3")).toBe("Taken off the calendar")
    // The record may not name it yet.
    expect(item("move", "TSK-9", "b9")).toBe("Back where it was")
  })
})
