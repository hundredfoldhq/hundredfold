import { describe, expect, it } from "vitest"
import type { NoteChange } from "../api"
import { byDay, historyItems, whatWasDone, who, type Words } from "../history-words"

const change = (id: string, more: Partial<NoteChange> = {}): NoteChange => ({
  id, by: "Ada Fox", agent: false, startedAt: "2026-03-02T10:00:00.000Z", endedAt: null, kind: "edit",
  blocks: [], undoneBy: null, undoable: true, version: null, ...more,
})

const words: Words = { name: (one) => (one.agent ? "Release agent" : one.by), edited: () => "changed 1 line" }

describe("a note's history as one line of time", () => {
  it("is newest first, with a version under the change it was kept before", () => {
    const changes = [change("first", { startedAt: "2026-03-01T09:00:00.000Z" }), change("second")]
    const versions = [{ id: "v1", at: "2026-03-02T10:00:00.000Z" }]
    expect(historyItems(changes, versions).map((item) => item.id)).toEqual(["second", "v1", "first"])
  })

  it("puts the later listed of two changes at one moment first", () => {
    expect(historyItems([change("one"), change("two")], []).map((item) => item.id)).toEqual(["two", "one"])
  })

  it("is cut into days", () => {
    const items = historyItems([change("old", { startedAt: "2026-02-27T12:00:00.000Z" }), change("new")], [])
    const days = byDay(items, new Date("2026-03-02T12:00:00.000Z"))
    expect(days.map((day) => [day.label, day.items.length])).toEqual([["Today", 1], [expect.stringContaining("27"), 1]])
  })
})

describe("what a change is said to be", () => {
  it("calls the reader You", () => {
    expect(who(change("a", { you: true }), words)).toBe("You")
    expect(who(change("a"), words)).toBe("Ada Fox")
    expect(who(change("a", { agent: true, by: "release-agent" }), words)).toBe("Release agent")
  })

  it("says whose change an undo took back", () => {
    const undo = change("u", { kind: "undo", you: true, by: "Kit Reed" })
    const taken = (more: Partial<NoteChange>) => whatWasDone(undo, [change("x", { undoneBy: "u", ...more }), undo], words)
    expect(taken({})).toBe("took back Ada Fox’s change")
    expect(taken({ by: "Kit Reed", you: true })).toBe("took back your own change")
    expect(taken({ kind: "restore", agent: true, by: "release-agent" })).toBe("took back Release agent’s restore")
    // The undo has itself been taken back since: nothing says what it took.
    expect(whatWasDone(undo, [undo], words)).toBe("took back a change")
  })

  it("names a restore, a new note and an edit", () => {
    const of = (kind: NoteChange["kind"]) => whatWasDone(change("a", { kind }), [], words)
    expect([of("restore"), of("made"), of("edit")]).toEqual(["restored an earlier version", "made the note", "changed 1 line"])
  })
})
