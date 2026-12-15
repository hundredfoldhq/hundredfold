import { describe, expect, it } from "vitest"
import type { WorkItemCompactWire } from "@/lib/api"
import { cardDispatchRow } from "../board/dispatch-row"

const NOW = new Date(2026, 11, 9, 10, 0).getTime() // a Wednesday

function item(over: Partial<WorkItemCompactWire>): WorkItemCompactWire {
  return { id: "TSK-1", title: "t", status: "backlog", assignee: null, department: null, source: "human", sourceRef: null, updatedAt: "2026-12-01T00:00:00.000Z", rank: null, ...over } as WorkItemCompactWire
}

describe("cardDispatchRow", () => {
  it("holds an un-armed Todo whose start date is ahead, saying when it starts", () => {
    const row = cardDispatchRow(item({ startAt: "2026-12-20T00:00:00.000Z", startDateOnly: true }), false, NOW)
    expect(row).toEqual({ disabled: true, reason: "Starts Dec 20" })
  })

  it("offers Dispatch now on an armed Todo, saying when it would have dispatched", () => {
    const at = new Date(2026, 11, 14, 9, 0).toISOString()
    const row = cardDispatchRow(item({ startAt: at, scheduledDispatch: { at, by: "operator" } }), false, NOW)
    expect(row).toEqual({ disabled: false, label: "Dispatch now", reason: "Dispatches Mon 09:00" })
  })

  it("names a whole day as that day, and a time in the reader's zone", () => {
    const whole = item({ startAt: "2026-12-14T00:00:00.000Z", startDateOnly: true, scheduledDispatch: { at: "2026-12-14T05:00:00.000Z", by: "operator" } })
    expect(cardDispatchRow(whole, false, NOW, "America/Los_Angeles")?.reason).toBe("Dispatches Mon")
    const timed = item({ startAt: "2026-12-14T05:00:00.000Z", scheduledDispatch: { at: "2026-12-14T05:00:00.000Z", by: "operator" } })
    expect(cardDispatchRow(timed, false, NOW, "America/New_York")?.reason).toBe("Dispatches Mon 00:00")
  })

  it("holds a whole day no longer once it has begun for the reader", () => {
    const today = item({ startAt: "2026-12-10T00:00:00.000Z", startDateOnly: true })
    const at = Date.parse("2026-12-09T12:00:00.000Z")
    expect(cardDispatchRow(today, false, at, "Pacific/Auckland")).toEqual({ disabled: false })
    expect(cardDispatchRow(today, false, at, "Europe/London")).toMatchObject({ disabled: true })
  })

  it("ignores a stale arm on a Todo that has left the backlog", () => {
    const at = new Date(2026, 11, 14, 9, 0).toISOString()
    expect(cardDispatchRow(item({ status: "blocked", startAt: at, scheduledDispatch: { at, by: "operator" } }), false, NOW)).toEqual({ disabled: false })
    expect(cardDispatchRow(item({ status: "executing", startAt: at, scheduledDispatch: { at, by: "operator" } }), false, NOW)).toBeNull()
  })

  it("is disabled while a press is settling, armed or not", () => {
    const at = new Date(2026, 11, 14, 9, 0).toISOString()
    expect(cardDispatchRow(item({ startAt: at, scheduledDispatch: { at, by: "operator" } }), true, NOW)).toEqual({ disabled: true, reason: "Starting Dispatcher…" })
  })

  it("offers nothing on a Todo being worked or closed", () => {
    expect(cardDispatchRow(item({ status: "executing" }), false, NOW)).toBeNull()
    expect(cardDispatchRow(item({ status: "done" }), false, NOW)).toBeNull()
  })

  it("offers plain Dispatch otherwise", () => {
    expect(cardDispatchRow(item({}), false, NOW)).toEqual({ disabled: false })
  })
})
