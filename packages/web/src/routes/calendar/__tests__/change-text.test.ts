import { describe, expect, it } from "vitest"
import type { RecentChangeWire } from "@/lib/calendar-api"
import { changeWords, namedWho, recentRows, setText, whyNotUndoable } from "../runs/change-text"
import { recentChange } from "./fixtures"

/** FR-072: what somebody else changed, in words, whichever part of the calendar it was. */

const words = (patch: Partial<RecentChangeWire>) => changeWords(recentChange(patch), { zone: "UTC", calendar: "Europe/Paris" })
const block = { todoId: "TSK-1", start: "2026-03-06T08:00:00.000Z", end: "2026-03-06T09:00:00.000Z", source: "placer", pinned: false, doneMin: 0 }
const busy = { title: "Roofer", start: "2026-03-06T08:00:00.000Z", end: "2026-03-06T09:00:00.000Z", allDay: false, repeat: null, bufferBeforeMin: null, bufferAfterMin: null }

describe("a change in words", () => {
  it.each<[string, Partial<RecentChangeWire>, object]>([
    ["a moved block", {}, { title: "Write the plan", from: "Fri 6 Mar, 08:00–09:00", to: "Fri 6 Mar, 14:00–15:00 · Pinned" }],
    ["a block's done time", { before: block, after: { ...block, doneMin: 30 } }, { title: "Write the plan", to: "30m done, was 0m" }],
    ["an added block", { before: null, after: block }, { title: "Write the plan", to: "Added · Fri 6 Mar, 08:00–09:00" }],
    ["a removed block", { before: block, after: null }, { title: "Write the plan", from: "Fri 6 Mar, 08:00–09:00", to: "Removed" }],
    ["renamed busy time", { entity: "busy", before: busy, after: { ...busy, title: "Plumber", bufferAfterMin: 15 } }, { title: "Plumber", to: "Was “Roofer” · Buffers changed" }],
    ["a day freed of repeating busy time", { entity: "busy", before: { ...busy, repeat: { freq: "weekly", interval: 1 } }, after: { ...busy, repeat: { freq: "weekly", interval: 1, except: ["2026-03-13"] } } }, { title: "Roofer", to: "Freed Fri 13 Mar" }],
    ["a freed day given back", { entity: "busy", before: { ...busy, repeat: { freq: "weekly", interval: 1, except: ["2026-03-13"] } }, after: { ...busy, repeat: { freq: "weekly", interval: 1 } } }, { title: "Roofer", to: "Restored Fri 13 Mar" }],
    ["a note added to a Block time", { entity: "busy", before: { ...busy, kind: "block", title: null, note: null }, after: { ...busy, kind: "block", title: null, note: "deep work" } }, { title: "Block time", to: "Note added" }],
    ["a note changed", { entity: "busy", before: { ...busy, note: "a" }, after: { ...busy, note: "b" } }, { title: "Roofer", to: "Note changed" }],
    ["a note cleared", { entity: "busy", before: { ...busy, note: "a" }, after: { ...busy, note: null } }, { title: "Roofer", to: "Note removed" }],
    ["whole days an earlier release called Time off", { entity: "busy", before: null, after: { ...busy, title: "Time off", allDay: true, start: "2026-03-08T23:00:00.000Z", end: "2026-03-09T23:00:00.000Z" } }, { title: "Days off", to: "Added · Mon 9 Mar, all day" }],
    ["busy time with no title", { entity: "busy", before: null, after: { ...busy, title: null } }, { title: "Busy", to: "Added · Fri 6 Mar, 08:00–09:00" }],
    ["busy time given a title", { entity: "busy", before: { ...busy, title: null }, after: busy }, { title: "Roofer", to: "Was “Busy”" }],
    // Midnight to midnight where the calendar is, which is not where the reader is.
    ["a whole day's busy time", { entity: "busy", before: null, after: { ...busy, allDay: true, start: "2026-03-08T23:00:00.000Z", end: "2026-03-10T23:00:00.000Z" } }, { title: "Roofer", to: "Added · Mon 9 Mar to Tue 10 Mar, all day" }],
    ["a day off", { entity: "override", before: null, after: { date: "2026-03-09", kind: "off", ranges: [] } }, { title: "Mon 9 Mar", from: "Usual hours", to: "No tasks" }],
    ["a day given back", { entity: "override", before: { date: "2026-03-09", kind: "block", ranges: [["00:00", "13:00"], ["15:00", "24:00"]] }, after: null }, { title: "Mon 9 Mar", from: "Open 00:00–13:00, 15:00–24:00", to: "Usual hours" }],
    ["a schedule's hours", { entity: "schedule", before: { name: "Work", timeZone: null, weekly: {} }, after: { name: "Work", timeZone: null, weekly: { mon: [["09:00", "10:00"]] } } }, { title: "Schedule “Work”", to: "Hours changed" }],
    ["a Todo's fields", { entity: "todo_schedule", before: { estimateMin: 30, estimateKind: "default", fixedStart: null }, after: { estimateMin: 90, estimateKind: "confirmed", fixedStart: "2026-03-09T09:00:00.000Z" } },
      { title: "Write the plan", to: "Estimate ~30m → 1h 30m · Fixed time none → Mon 9 Mar, 09:00" }],
    ["a preferred time given", { entity: "todo_schedule", before: { preferredTime: null, preferredFlexMin: null }, after: { preferredTime: "12:30", preferredFlexMin: 120 } },
      { title: "Write the plan", to: "Preferred time none → around 12:30 · Preferred time may move by none → 2 hours" }],
    ["a preferred time that replaces a fixed one", { entity: "todo_schedule", before: { fixedStart: "2026-03-09T09:00:00.000Z", preferredTime: null }, after: { fixedStart: null, preferredTime: "12:30" } },
      { title: "Write the plan", to: "Fixed time Mon 9 Mar, 09:00 → none · Preferred time none → around 12:30" }],
    ["a Todo a repeating one made", { entity: "todo_schedule", actor: "calendar", source: "api", before: null, after: { seriesId: "ser_1", autoSchedule: true, fixedStart: null } }, { title: "Write the plan", to: "Added by its repeating Todo" }],
    ["one made at a fixed time", { entity: "todo_schedule", actor: "calendar", source: "api", before: null, after: { seriesId: "ser_1", autoSchedule: true, fixedStart: "2026-03-09T09:00:00.000Z" } }, { title: "Write the plan", to: "Added by its repeating Todo · Fixed time Mon 9 Mar, 09:00" }],
    ["one made from a Google event", { entity: "todo_schedule", before: null, after: { fixedStart: "2026-03-09T09:00:00.000Z", fixedDurationMin: 30, fromEvent: true } }, { title: "Write the plan", to: "Made from a Google event · Fixed time Mon 9 Mar, 09:00" }],
    ["an ignored event", { entity: "event", title: "Standup", todoId: undefined, before: { ignored: false }, after: { ignored: true } }, { title: "Standup", to: "Google event ignored when planning" }],
    ["an event counted again", { entity: "event", title: "Standup", todoId: undefined, before: { ignored: true }, after: { ignored: false } }, { title: "Standup", to: "Google event counted again when planning" }],
    ["an event since gone from Google", { entity: "event", title: null, todoId: undefined, before: { ignored: false }, after: { ignored: true } }, { title: "A Google event", to: "Google event ignored when planning" }],
    ["an unlinked event", { entity: "event", before: { todoId: "TSK-1" }, after: { todoId: null } }, { title: "Write the plan", to: "Unlinked from its Google event" }],
    ["one linked again", { entity: "event", before: { todoId: null }, after: { todoId: "TSK-1" } }, { title: "Write the plan", to: "Linked to its Google event again" }],
    ["an estimate's mark alone", { entity: "todo_schedule", before: { estimateKind: "suggested" }, after: { estimateKind: "confirmed" } }, { title: "Write the plan", to: "Estimate confirmed" }],
    ["the config file", { entity: "config", before: { version: "a" }, after: { version: "b" } }, { title: "The scheduler's config file", to: "Edited" }],
    ["a repeating Todo", { entity: "series", before: null, after: { template: { title: "Water the plants" } } }, { title: "Water the plants", to: "Added" }],
    ["a repeating Todo edited", { entity: "series", before: { template: { title: "Water the plants" }, ended: false }, after: { template: { title: "Water the garden" }, ended: false } }, { title: "Water the garden", to: "Changed" }],
    ["a repeating Todo deleted", { entity: "series", before: { template: { title: "Water the plants" }, ended: false }, after: { template: { title: "Water the plants" }, ended: true } }, { title: "Water the plants", to: "Deleted" }],
    ["a skipped Todo of one", { entity: "series", before: null, after: { board: "home", skipped: "TSK-1", outcome: "skipped" } }, { title: "Write the plan", to: "Skipped" }],
    ["a skipped Todo since deleted", { entity: "series", title: null, before: null, after: { board: "home", skipped: "TSK-1", outcome: "skipped" } }, { title: "A repeating Todo", to: "Skipped" }],
    ["a Todo closed with its repeating one", { entity: "series", todoId: "OPS-7", title: "Water the plants", before: null, after: { closedWithSeries: "OPS-7", outcome: "skipped_by_person" } }, { title: "Water the plants", to: "Closed with its repeating Todo" }],
  ])("says %s", (_name, patch, said) => expect(words(patch)).toEqual(said))
})

it("names the calendar for what it did with a repeating Todo, and leaves a person or agent to be named", () => {
  expect(namedWho(recentChange({ actor: "calendar", source: "api" }))).toBe("The calendar")
  expect(namedWho(recentChange({ actor: "placer", source: "placer" }))).toBe("The planner")
  expect(namedWho(recentChange())).toBeNull()
})

it("takes one automatic pass as one row, and each person's change as its own", () => {
  const placer = (id: string, patch: Partial<RecentChangeWire> = {}) => recentChange({ id, actor: "placer", source: "placer", undoable: false, ...patch })
  const rows = recentRows([recentChange({ id: "a" }), recentChange({ id: "b" }), placer("c"), placer("d", { before: null }), placer("e", { at: "2026-03-06T09:00:00.000Z" })])
  expect(rows.map((row) => (row.kind === "one" ? row.change.id : row.changes.map(({ id }) => id)))).toEqual(["a", "b", ["c", "d"], "e"])
  expect(setText([placer("c"), placer("d", { before: null }), placer("f", { entity: "todo_schedule" })])).toBe("1 block added, 1 moved, 1 other change")
})

it("folds the Todos repeating ones made one after another, and nothing else with them", () => {
  const made = (id: string, patch: Partial<RecentChangeWire> = {}) => recentChange({ id, at: `2026-03-0${id}T00:00:00.000Z`, entity: "todo_schedule", actor: "calendar", source: "api", before: null, after: { seriesId: "ser_1", autoSchedule: true }, undoable: false, ...patch })
  const skip = made("7", { entity: "series", after: { skipped: "TSK-1", outcome: "skipped" } })
  const byHand = made("5", { source: "tool", actor: "alice" })
  const rows = recentRows([made("9"), made("8"), skip, made("6"), byHand, made("4"), made("3"), made("2")])
  expect(rows.map((row) => (row.kind === "one" ? row.change.id : row.changes.map(({ id }) => id)))).toEqual([["9", "8"], "7", "6", "5", ["4", "3", "2"]])
  expect(setText([made("4"), made("3"), made("2")])).toBe("3 Todos added by repeating Todos")
})

it("says why a change has no Undo without claiming an edit that may not have happened", () => {
  const why = (patch: Partial<RecentChangeWire>) => whyNotUndoable(recentChange({ undoable: false, ...patch }), "operator")
  expect(why({})).toContain("undone already, or its Todo is closed")
  expect(why({ entity: "busy" })).toBe("Can't be undone: it has changed since or was undone already.")
  for (const patch of [{ entity: "config" }, { entity: "todo_schedule", before: { seriesId: null } }] as const) expect(why(patch)).toContain("This kind of change")
})

it("says what to do about a Todo made from an event, and why an unlinked one can't go back", () => {
  const why = (patch: Partial<RecentChangeWire>) => whyNotUndoable(recentChange({ undoable: false, ...patch }), "member")
  expect(why({ entity: "todo_schedule", before: null, after: { fromEvent: true } })).toBe("Can't be undone here. Unlink the event if it still has one, and close the Todo if you don't want it.")
  expect(why({ entity: "event", before: { todoId: "TSK-1" }, after: { todoId: null } })).toContain("the event or its Todo has changed since")
  expect(why({ entity: "event", todoId: undefined, before: { ignored: false }, after: { ignored: true } })).toBe("Can't be undone: it has changed since or was undone already.")
})

it("says how to put a repeating Todo's change right by hand, for a skip, a deletion and an edit", () => {
  const why = (after: Record<string, unknown>, viewer: "operator" | "member" = "operator") => whyNotUndoable(recentChange({ undoable: false, entity: "series", after }), viewer)
  expect(why({ skipped: "OPS-7", outcome: "skipped" })).toContain("reopen the Todo")
  expect(why({ template: { title: "x" }, ended: true })).toContain("Make it again")
  expect(why({ template: { title: "x" }, ended: false })).toContain("Edit the repeating Todo")
  expect(why({ closedWithSeries: "OPS-7" })).toBe("Can't be undone here. Make the repeating Todo again, or reopen just this Todo.")
  // Opening that one again is the operator's alone.
  expect(why({ closedWithSeries: "OPS-7" }, "member")).toBe("Can't be undone here. Make the repeating Todo again.")
})
