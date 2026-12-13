import { describe, expect, it } from "vitest"
import type { WorkItemCompactWire } from "@/lib/api"
import { cardDispatchRow } from "../board/dispatch-row"

const NOW = new Date(2026, 11, 9, 10, 0).getTime() // a Wednesday

function item(over: Partial<WorkItemCompactWire>): WorkItemCompactWire {
  return { id: "TSK-1", title: "t", status: "backlog", assignee: null, department: null, source: "human", sourceRef: null, updatedAt: "2026-12-01T00:00:00.000Z", rank: null, ...over } as WorkItemCompactWire
}

describe("cardDispatchRow", () => {
  it("holds an un-armed Todo whose start date is ahead, saying when it starts", () => {
    const row = cardDispatchRow(item({ startAt: new Date(2026, 11, 20).toISOString() }), false, NOW)
    expect(row).toEqual({ disabled: true, reason: "Starts Dec 20" })
  })

  it("offers Dispatch now on an armed Todo, saying when it would have dispatched", () => {
    const at = new Date(2026, 11, 14, 9, 0).toISOString()
    const row = cardDispatchRow(item({ startAt: at, scheduledDispatch: { at, by: "operator" } }), false, NOW)
    expect(row).toEqual({ disabled: false, label: "Dispatch now", reason: "Dispatches Mon 09:00" })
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
