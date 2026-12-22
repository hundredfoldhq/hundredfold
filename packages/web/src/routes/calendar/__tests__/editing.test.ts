import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BusyWire } from "@/lib/calendar-api"
import { busyForm, busyInput } from "../editors/busy-form"
import { overrideText } from "../editors/override"
import { targetIn, type DragSpec } from "../grid/drag"
import { writeDrop } from "../grid/use-drop"

const calls = vi.hoisted(() => ({ patchBlock: vi.fn(), createBlock: vi.fn(), getTodoSchedule: vi.fn(), patchTodoSchedule: vi.fn() }))
vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  patchBlock: calls.patchBlock,
  createBlock: calls.createBlock,
}))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: calls.getTodoSchedule, patchTodoSchedule: calls.patchTodoSchedule }))

const spec = (patch: Partial<DragSpec>): DragSpec => ({ kind: "move", id: "wb_1", todoId: "TSK-1", title: "Write it", length: 60, grab: 0, ...patch })
// A column from 08:00 to 18:00, 600 px tall: a pixel a minute.
const column = { day: "2026-03-05", top: 100, height: 600, from: 480, to: 1080 }
const at = (dragged: DragSpec, y: number) => targetIn(dragged, column, y)

beforeEach(() => vi.clearAllMocks())

describe("where a drag lands", () => {
  it("keeps the hold point under the pointer and snaps to a quarter hour", () => {
    expect(at(spec({ grab: 30 }), 100 + 157)).toEqual({ day: "2026-03-05", minute: 600, length: 60 })
  })

  it("never leaves the day", () => {
    expect(at(spec({}), -900).minute).toBe(0)
    expect(at(spec({}), 5000).minute).toBe(1380)
  })

  it("pulls only the end when resizing, to no less than a step", () => {
    expect(at(spec({ kind: "resize", grab: 600 }), 100 + 210)).toEqual({ day: "2026-03-05", minute: 600, length: 90 })
    expect(at(spec({ kind: "resize", grab: 600 }), 100).length).toBe(15)
  })
})

describe("what a drop writes", () => {
  const target = { day: "2026-03-05", minute: 600, length: 45 }

  it("moves a block to the instants of the reader's zone", async () => {
    await writeDrop(undefined, "America/Los_Angeles", spec({ length: 45 }), target)
    expect(calls.patchBlock).toHaveBeenCalledWith("wb_1", { start: "2026-03-05T18:00:00.000Z", end: "2026-03-05T18:45:00.000Z" })
  })

  it("sends only the end of a resize", async () => {
    await writeDrop(undefined, "UTC", spec({ kind: "resize", grab: 600 }), target)
    expect(calls.patchBlock).toHaveBeenCalledWith("wb_1", { end: "2026-03-05T10:45:00.000Z" })
  })

  it("places a Todo, and marks the length of one with no estimate as suggested", async () => {
    calls.getTodoSchedule.mockResolvedValue({ estimateMin: null, version: 7 })
    await writeDrop("@operator", "UTC", spec({ kind: "place", id: "TSK-1", length: 30 }), { ...target, length: 30 })
    expect(calls.createBlock).toHaveBeenCalledWith("@operator", "TSK-1", "2026-03-05T10:00:00.000Z", "2026-03-05T10:30:00.000Z")
    expect(calls.patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { estimateMin: 30, estimateKind: "suggested", expectedVersion: 7 })
  })

  it("leaves an estimate that is there alone", async () => {
    calls.getTodoSchedule.mockResolvedValue({ estimateMin: 120, version: 7 })
    await writeDrop(undefined, "UTC", spec({ kind: "place" }), target)
    expect(calls.patchTodoSchedule).not.toHaveBeenCalled()
  })
})

describe("a day's override", () => {
  it("is still read as what it was, in words that do not name what the app no longer writes", () => {
    const day = (kind: "off" | "start_later" | "stop_early" | "block", ranges: Array<[string, string]>) => ({ date: "2026-03-05", kind, ranges, reason: null })
    expect(overrideText(day("off", []))).toBe("No tasks")
    expect(overrideText(day("start_later", [["11:00", "24:00"]]))).toBe("Opens at 11:00")
    expect(overrideText(day("stop_early", [["00:00", "15:00"]]))).toBe("Closes at 15:00")
    expect(overrideText(day("block", [["00:00", "13:00"], ["15:00", "24:00"]]))).toBe("Time blocked")
  })
})

describe("the busy block form", () => {
  const stored: BusyWire = {
    id: "busy_1", kind: "unavailable", note: null, title: "School run", start: "2026-03-09T15:00:00.000Z", end: "2026-03-09T15:30:00.000Z", allDay: false,
    repeat: { freq: "weekly", interval: 2, days: ["mon"] }, bufferBeforeMin: 20, bufferAfterMin: null,
    seriesStart: "2026-03-02T15:00:00.000Z", seriesEnd: "2026-03-02T15:30:00.000Z",
  }

  it("leaves the days left out of a repeat to the gateway", () => {
    const freed: BusyWire = { ...stored, repeat: { ...stored.repeat!, except: ["2026-03-16"] } }
    expect(busyInput(busyForm(freed, "2026-03-16", "UTC"), freed, "UTC")).toMatchObject({ repeat: stored.repeat })
    expect(busyInput(busyForm(freed, "2026-03-16", "UTC"), freed, "UTC")).not.toHaveProperty("repeat.except")
  })

  it("edits a repeating block at its series' times and keeps its rule", () => {
    const form = busyForm(stored, "", "UTC")
    expect(form).toMatchObject({ day: "2026-03-02", start: "15:00", end: "15:30", repeat: "weekly", before: "20", after: "default" })
    expect(busyInput(form, stored, "UTC")).toMatchObject({ repeat: stored.repeat, bufferBeforeMin: 20, bufferAfterMin: null, start: "2026-03-02T15:00:00.000Z" })
    expect(busyInput({ ...form, repeat: "daily" }, stored, "UTC")).toMatchObject({ repeat: { freq: "daily", interval: 1 } })
  })

  it("sends times as instants in the reader's zone, and whole days as dates", () => {
    const form = { ...busyForm(undefined, "2026-03-05", "America/Los_Angeles"), title: "Dentist" }
    expect(busyInput(form, undefined, "America/Los_Angeles")).toMatchObject({ start: "2026-03-05T21:00:00.000Z", end: "2026-03-05T22:00:00.000Z" })
    expect(busyInput({ ...form, allDay: true, lastDay: "2026-03-06" }, undefined, "America/Los_Angeles", "days_off")).toMatchObject({ start: "2026-03-05", end: "2026-03-06", allDay: true })
    expect(busyInput({ ...form, start: "23:00", end: "01:00" }, undefined, "UTC")).toMatchObject({ end: "2026-03-06T01:00:00.000Z" })
  })

  it("says what is missing", () => {
    const form = busyForm(undefined, "2026-03-05", "UTC")
    expect(typeof busyInput({ ...form, title: "x", end: form.start }, undefined, "UTC")).toBe("string")
  })

  it("needs no title: none is sent as none, never as the word shown for it", () => {
    const form = busyForm(undefined, "2026-03-05", "UTC")
    expect(busyInput({ ...form, title: "  " }, undefined, "UTC")).toMatchObject({ title: null })
    expect(busyForm({ ...stored, title: null }, "", "UTC").title).toBe("")
  })

  it("leaves the title out when it was not edited, so words the gateway keeps are not published or cleared", () => {
    const moved = (block: BusyWire) => ({ ...busyForm(block, "", "UTC"), start: "16:00", end: "16:30" })
    // One that reads the title sends it back as it was: left out. One shown none: left out, not sent as null.
    expect("title" in (busyInput(moved(stored), stored, "UTC") as object)).toBe(false)
    const hidden = { ...stored, title: null }
    expect("title" in (busyInput(moved(hidden), hidden, "UTC") as object)).toBe(false)
    expect(busyInput(moved(hidden), hidden, "UTC")).toMatchObject({ start: "2026-03-02T16:00:00.000Z" })
  })

  it("sends a title that was edited, or taken away", () => {
    const form = busyForm(stored, "", "UTC")
    expect(busyInput({ ...form, title: "Pickup" }, stored, "UTC")).toMatchObject({ title: "Pickup" })
    expect(busyInput({ ...form, title: " " }, stored, "UTC")).toMatchObject({ title: null })
  })
})

describe("each kind of blocked time", () => {
  const form = (kind: "block" | "event" | "unavailable" | "days_off", fields: object = {}) => ({ ...busyForm(undefined, "2026-03-05", "UTC", kind), ...fields })

  it("is made as the kind it was opened as, with the times it was opened with", () => {
    expect(busyForm(undefined, "2026-03-05", "UTC", "block", { day: "2026-03-05", start: "09:30", end: "10:15" })).toMatchObject({ day: "2026-03-05", start: "09:30", end: "10:15" })
    // A click with no end is half an hour's worth of the form's own default: an hour.
    expect(busyForm(undefined, "2026-03-05", "UTC", "block", { day: "2026-03-05", start: "16:00" })).toMatchObject({ start: "16:00", end: "17:00" })
    expect(busyForm(undefined, "2026-03-05", "UTC", "block", { day: "2026-03-05", start: "23:30" })).toMatchObject({ start: "23:30", end: "23:55" })
    expect(busyInput(form("unavailable", { title: "Dentist" }), undefined, "UTC", "unavailable")).toMatchObject({ kind: "unavailable", title: "Dentist" })
    expect(busyInput(form("event", { title: "Standup" }), undefined, "UTC", "event")).toMatchObject({ kind: "event", title: "Standup" })
  })

  it("is a stretch of one day with no repeat and no buffers, for a Block time", () => {
    const made = busyInput(form("block", { repeat: "daily", before: "15", after: "15" }), undefined, "UTC", "block")
    expect(made).toMatchObject({ kind: "block", repeat: null, bufferBeforeMin: null, bufferAfterMin: null, allDay: false })
    expect(typeof busyInput(form("block", { start: "22:00", end: "02:00" }), undefined, "UTC", "block")).toBe("string")
    // Another kind may run into the next day.
    expect(busyInput(form("unavailable", { start: "22:00", end: "02:00" }), undefined, "UTC", "unavailable")).toMatchObject({ end: "2026-03-06T02:00:00.000Z" })
  })

  it("needs a title for a Fixed event, unless it is one whose title this person was never shown, and keeps the default buffers", () => {
    expect(busyInput(form("event"), undefined, "UTC", "event")).toBe("A fixed event needs a title")
    expect(busyInput(form("event", { title: "  " }), undefined, "UTC", "event")).toBe("A fixed event needs a title")
    const unseen: BusyWire = { id: "busy_2", kind: "event", note: null, title: null, start: "2026-03-05T10:00:00.000Z", end: "2026-03-05T11:00:00.000Z", allDay: false, repeat: null, bufferBeforeMin: null, bufferAfterMin: null, seriesStart: "2026-03-05T10:00:00.000Z", seriesEnd: "2026-03-05T11:00:00.000Z" }
    const moved = { ...busyForm(unseen, "", "UTC", "event"), start: "12:00", end: "13:00" }
    expect(busyInput(moved, unseen, "UTC", "event")).toMatchObject({ start: "2026-03-05T12:00:00.000Z", bufferBeforeMin: null, bufferAfterMin: null })
    expect("title" in (busyInput(moved, unseen, "UTC", "event") as object)).toBe(false)
    expect(busyInput(form("event", { title: "Standup", repeat: "weekly", before: "15" }), undefined, "UTC", "event")).toMatchObject({ repeat: { freq: "weekly" }, bufferBeforeMin: null })
  })

  it("sends a note only when it was edited: one this person was not shown is kept, and an emptied one is cleared", () => {
    const stored: BusyWire = { id: "busy_3", kind: "block", note: "deep work", title: null, start: "2026-03-05T10:00:00.000Z", end: "2026-03-05T11:00:00.000Z", allDay: false, repeat: null, bufferBeforeMin: 0, bufferAfterMin: 0, seriesStart: "2026-03-05T10:00:00.000Z", seriesEnd: "2026-03-05T11:00:00.000Z" }
    const edit = busyForm(stored, "", "UTC", "block")
    expect(edit.note).toBe("deep work")
    expect("note" in (busyInput(edit, stored, "UTC", "block") as object)).toBe(false)
    expect(busyInput({ ...edit, note: " reading " }, stored, "UTC", "block")).toMatchObject({ note: "reading" })
    expect(busyInput({ ...edit, note: "" }, stored, "UTC", "block")).toMatchObject({ note: null })
    const unseen = { ...stored, note: null }
    expect("note" in (busyInput(busyForm(unseen, "", "UTC", "block"), unseen, "UTC", "block") as object)).toBe(false)
    expect("note" in (busyInput(form("block"), undefined, "UTC", "block") as object)).toBe(false)
    expect(busyInput(form("block", { note: "deep work" }), undefined, "UTC", "block")).toMatchObject({ note: "deep work" })
  })
})
