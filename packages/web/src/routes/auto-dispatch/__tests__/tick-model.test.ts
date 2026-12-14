import { describe, expect, it } from "vitest"
import type { TickRecord } from "@/lib/api-auto-dispatch"
import { capacityGlance } from "../usage-projection"
import { countGroups, decisionsOf, groupOf, lastWalkedTick, tickGlyph, tickHeadline } from "../tick-model"

const tick = (entries: TickRecord["entries"]): TickRecord => ({ at: "2026-12-01T10:00:00.000Z", trigger: "schedule", outcome: "ok", summary: "", entries })

describe("tick decisions", () => {
  it("sorts each entry kind into its verdict group", () => {
    expect(groupOf({ kind: "dispatch", reason: "", outcome: "started the Todo Dispatcher" })).toBe("started")
    expect(groupOf({ kind: "dispatch", reason: "" })).toBe("other")
    expect(groupOf({ kind: "release", reason: "", outcome: "moved to backlog" })).toBe("ready")
    expect(groupOf({ kind: "park", reason: "", outcome: "parked until Monday" })).toBe("gated")
    // A Todo the walk never got to is not one it found unclear.
    expect(groupOf({ kind: "undecided", reason: "" })).toBe("undecided")
    expect(groupOf({ kind: "unclear", reason: "" })).toBe("unclear")
    expect(groupOf({ kind: "refused", reason: "" })).toBe("refused")
    expect(groupOf({ kind: "error", reason: "" })).toBe("other")
  })

  it("keeps only per-Todo entries, in group order and stable within a group", () => {
    const decisions = decisionsOf(tick([
      { kind: "ready", workItemId: "A-1", reason: "" },
      { kind: "nothing", reason: "no open Todos" },
      { kind: "stuck", workItemId: "A-2", reason: "" },
      { kind: "ready", workItemId: "A-3", reason: "" },
      { kind: "dispatch", workItemId: "A-4", reason: "", outcome: "started the Todo Dispatcher" },
    ]))
    expect(decisions.map((decision) => decision.workItemId)).toEqual(["A-4", "A-2", "A-1", "A-3"])
    expect(countGroups(decisions)).toEqual({ started: 1, stuck: 1, ready: 2 })
  })

  it("headlines a tick's starts and the Todos it left for a person, once each", () => {
    const { started, needsPerson } = tickHeadline(tick([
      { kind: "stuck", workItemId: "A-2", reason: "" },
      { kind: "unclear", workItemId: "A-5", reason: "" },
      { kind: "stuck", workItemId: "A-2", reason: "again" },
      { kind: "dispatch", workItemId: "A-4", reason: "", outcome: "started the Todo Dispatcher" },
      { kind: "refused", workItemId: "A-6", reason: "" },
    ]))
    expect(started.map((decision) => decision.workItemId)).toEqual(["A-4"])
    expect(needsPerson.map((decision) => decision.workItemId)).toEqual(["A-2", "A-5"])
    expect(tickHeadline(undefined)).toEqual({ started: [], needsPerson: [] })
  })

  it("does not count a Todo the walk never decided as needing a person", () => {
    const { needsPerson } = tickHeadline(tick([
      { kind: "undecided", workItemId: "A-1", reason: "no decision was made on it this tick" },
      { kind: "unclear", workItemId: "A-2", reason: "" },
    ]))
    expect(needsPerson.map((decision) => decision.workItemId)).toEqual(["A-2"])
  })

  it("finds the newest tick that walked the board, past skipped and failed ones", () => {
    const walked = tick([{ kind: "stuck", workItemId: "A-2", reason: "" }])
    const busy: TickRecord = { ...tick([]), outcome: "busy" }
    const failedBlind: TickRecord = { ...tick([{ kind: "undecided", workItemId: "A-1", reason: "" }, { kind: "error", reason: "turn failed" }]), outcome: "failed" }
    const failedPartway: TickRecord = { ...tick([{ kind: "dispatch", workItemId: "A-3", reason: "", outcome: "started the Todo Dispatcher" }, { kind: "undecided", workItemId: "A-1", reason: "" }]), outcome: "failed" }
    expect(lastWalkedTick([busy, failedBlind, walked])).toBe(walked)
    expect(lastWalkedTick([failedPartway, walked])).toBe(failedPartway)
    expect(lastWalkedTick([busy])).toBeUndefined()
    // A tick that ran to the end walked the board even when it decided nothing.
    const quiet: TickRecord = { ...tick([{ kind: "nothing", reason: "no open Todos" }]) }
    expect(lastWalkedTick([quiet, walked])).toBe(quiet)
  })

  it("reads the tick outcome as a run glyph", () => {
    expect(tickGlyph("ok")).toBe("ok")
    expect(tickGlyph("invalid-rules")).toBe("error")
    expect(tickGlyph("busy")).toBe("none")
  })
})

describe("the capacity glance", () => {
  const now = Date.parse("2026-12-01T12:00:00.000Z")
  const reset5h = Math.floor((now + 2 * 3_600_000) / 1000)
  const reset7d = Math.floor((now + 3 * 86_400_000) / 1000)
  const sample = (minutesAgo: number, five: number, week: number) => ({
    at: now - minutesAgo * 60_000,
    windows: [{ name: "5h", usedPercent: five, resetsAt: reset5h }, { name: "7d", usedPercent: week, resetsAt: reset7d }],
  })

  it("gives each window's last reading, and a run-out time only when the line reaches 100 before the reset", () => {
    const glance = capacityGlance([sample(60, 40, 50), sample(40, 60, 50), sample(20, 80, 50), sample(0, 90, 50)], now)
    expect(glance.map((window) => [window.name, window.usedPercent])).toEqual([["5h", 90], ["7d", 50]])
    expect(glance[0].exhaustsAt).toBeGreaterThan(now)
    expect(glance[1].exhaustsAt).toBeUndefined()
  })

  it("reads a window whose reset has passed as unknown", () => {
    const stale = { at: now - 60_000, windows: [{ name: "5h", usedPercent: 70, resetsAt: Math.floor((now - 1000) / 1000) }] }
    expect(capacityGlance([stale], now)).toEqual([{ name: "5h", usedPercent: null }])
    expect(capacityGlance([], now)).toEqual([{ name: "5h", usedPercent: null }])
  })
})
