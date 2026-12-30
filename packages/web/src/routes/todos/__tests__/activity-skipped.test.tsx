import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { buildActivity } from "../task-page/activity-feed"
import { WhisperLine, whisperOf } from "../task-page/whisper"
import { stopReasonOf } from "../util"
import { event } from "./fixtures/task-wire"

/* A Todo the calendar skipped because an earlier one was (specs/024-calendar-order, FR-031, FR-032). */

const skip = (detail: Record<string, unknown>) =>
  event("e2", "status_change", "2026-03-06T09:00:00.000Z", { fromStatus: "blocked", toStatus: "cancelled", detail: { reason: "stored words", ...detail } })
const back = event("e3", "status_change", "2026-03-06T10:00:00.000Z", { fromStatus: "cancelled", toStatus: "blocked", detail: { undoneClose: "e2" } })

const line = (detail: Record<string, unknown>) =>
  render(<MemoryRouter><WhisperLine event={skip(detail)} byName={new Map()} /></MemoryRouter>).container.textContent

describe("the history line of a skip for an earlier Todo", () => {
  it("names the earlier one, with the way to it", () => {
    expect(line({ skippedFor: "TSK-7" })).toContain("skipped it because TSK-7 was skipped")
    expect(screen.getByRole("link", { name: "TSK-7" }).getAttribute("href")).toBe("/todos/TSK-7")
  })

  it("names nothing of one the reader may not open", () => {
    expect(line({ skippedFor: null })).toContain("skipped it because a Todo you can't open was skipped")
    expect(screen.queryByRole("link")).toBeNull()
  })

  it("is not how any other cancel reads", () => {
    expect(whisperOf(skip({})).text).toBe("changed status Blocked → Cancelled")
  })

  it("stays in the history once the Todo is brought back, which says why it moved", () => {
    expect(buildActivity({ events: [skip({ skippedFor: "TSK-7" }), back], runs: [] }).map((item) => item.id)).toEqual(["e2", "e3"])
    expect(whisperOf(back).text).toBe("brought it back, as nothing it must come after is skipped now")
  })

  it("reads a reopening by hand, or an undone close, as the plain move it is", () => {
    const moved = (fromStatus: "cancelled" | "done", detail: Record<string, unknown>) =>
      whisperOf(event("e4", "status_change", "2026-03-06T11:00:00.000Z", { fromStatus, toStatus: "backlog", detail })).text
    expect(moved("cancelled", {})).toBe("changed status Cancelled → To do")
    expect(moved("done", { undoneClose: "e2" })).toBe("changed status Done → To do")
  })

  it("leaves the Todo stopped for what it was stopped for before", () => {
    const blocked = event("e1", "status_change", "2026-03-06T08:00:00.000Z", { fromStatus: "backlog", toStatus: "blocked", detail: { note: "waiting on a key" } })
    expect(stopReasonOf([blocked, skip({ skippedFor: "TSK-7" }), back], "blocked")).toMatchObject({ note: "waiting on a key", event: { id: "e1" } })
  })
})
