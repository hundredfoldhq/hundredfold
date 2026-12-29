import { describe, expect, it } from "vitest"
import type { WorkItemCompactWire, WorkItemDetailWire, WorkItemFullWire, WorkItemOpenDetailWire } from "@/lib/api"
import { stopReasonOf } from "../util"
import { reasonOf } from "../board/card"
import { event } from "./fixtures/task-wire"

/* A second guard escalates on its own (a Todo blocked again
 * and again for the same reason). Both why-lines read the escalation event's
 * `reason`, so an unmapped one renders blank exactly where the operator needs
 * to know why the work stopped. */

const escalation = (reason: string) =>
  event("e1", "escalated", "2026-08-13T08:00:00.000Z", {
    toStatus: "blocked",
    detail: { reason, blockKind: "dependency", recurrences: 2 },
  })

const detail = (reason: string): WorkItemDetailWire => ({
  workItem: { id: "TSK-12", status: "blocked" } as WorkItemFullWire,
  spendUsd: 0,
  events: [escalation(reason)],
})

describe("the escalation why-line", () => {
  it.each([
    ["block_loop_detected", "Blocked again for the same reason"],
    ["max-rounds-exhausted", "Review rounds exhausted"],
  ])("reads %s on the board card", (reason, expected) => {
    expect(stopReasonOf(detail(reason).events, "blocked")).toMatchObject({ note: expected })

    const item = { id: "TSK-12", status: "blocked" } as WorkItemCompactWire
    expect(reasonOf(item, { events: [escalation(reason)] } as WorkItemOpenDetailWire)).toBe(expected)
  })

  it("is the same after the Todo was closed and that was undone", () => {
    const events = [
      escalation("block_loop_detected"),
      event("e2", "status_change", "2026-08-13T09:00:00.000Z", { fromStatus: "blocked", toStatus: "done", detail: { note: "closed" } }),
      event("e3", "status_change", "2026-08-13T09:00:05.000Z", { fromStatus: "done", toStatus: "blocked", detail: { undoneClose: "e2" } }),
    ]
    const item = { id: "TSK-12", status: "blocked" } as WorkItemCompactWire
    expect(reasonOf(item, { events, blockReason: null } as WorkItemOpenDetailWire)).toBe("Blocked again for the same reason")
    expect(stopReasonOf(events, "blocked").event?.id).toBe("e1")
  })

  it("still prefers the blocker's own note when there is one", () => {
    const withNote: WorkItemDetailWire = {
      ...detail("block_loop_detected"),
      events: [
        event("e1", "escalated", "2026-08-13T08:00:00.000Z", {
          toStatus: "blocked",
          detail: { reason: "block_loop_detected", note: "the upstream API is still down" },
        }),
      ],
    }
    expect(stopReasonOf(withNote.events, "blocked").note).toBe("the upstream API is still down")
  })

  it("reads a migrated escalation's reason from the move into escalated", () => {
    const migrated: WorkItemDetailWire = {
      ...detail("block_loop_detected"),
      events: [
        event("e1", "status_change", "2026-08-13T08:00:00.000Z", { toStatus: "escalated" as never, detail: { note: "which vendor?" } }),
        event("e2", "status_change", "2026-10-01T20:53:00.000Z", { fromStatus: "escalated" as never, toStatus: "blocked", actor: "migration", detail: { reason: "retired-status", declared: true } }),
      ],
    }
    expect(stopReasonOf(migrated.events, "blocked").note).toBe("which vendor?")
    expect(reasonOf({ id: "TSK-12", status: "blocked" } as WorkItemCompactWire, { events: migrated.events } as WorkItemOpenDetailWire)).toBe("which vendor?")
  })

  it("keeps the escalation's own reason when the gateway's blockReason is null: a guard writes no comment", () => {
    const item = { id: "TSK-12", status: "blocked" } as WorkItemCompactWire
    const events = [escalation("block_loop_detected")]
    expect(reasonOf(item, { events, blockReason: null } as WorkItemOpenDetailWire)).toBe("Blocked again for the same reason")
  })

  it("reads the gateway's blockReason when the payload carries one, and nothing when a plain move has none", () => {
    const item = { id: "TSK-12", status: "blocked" } as WorkItemCompactWire
    const events = [escalation("block_loop_detected")]
    const reason = { text: "Need the vendor keys", source: "comment" as const, commentId: "wic_aaaaaaaaaaaa", actor: "mason", at: "2026-08-13T08:00:00.000Z" }
    expect(reasonOf(item, { events, blockReason: reason } as WorkItemOpenDetailWire)).toBe("Need the vendor keys")
    expect(reasonOf(item, { events, blockReason: { ...reason, source: "note", text: "  Legacy note  " } } as WorkItemOpenDetailWire)).toBe("Legacy note")
    const plainMove = [event("e1", "status_change", "2026-08-13T08:00:00.000Z", { toStatus: "blocked", detail: {} })]
    expect(reasonOf(item, { events: plainMove, blockReason: null } as WorkItemOpenDetailWire)).toBeNull()
  })

  it("reads no reason for a Todo that is not blocked", () => {
    const reason = { text: "stale", source: "note" as const, actor: null, at: "2026-08-13T08:00:00.000Z" }
    expect(reasonOf({ id: "TSK-12", status: "executing" } as WorkItemCompactWire, { events: [], blockReason: reason } as unknown as WorkItemOpenDetailWire)).toBeNull()
  })
})
