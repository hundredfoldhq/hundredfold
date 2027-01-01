import { describe, expect, it } from "vitest"
import { MemoryApiError, type MemoryLineWire } from "@/lib/memory-api"
import { leftAfter, mergeEdit, NO_CHANGE, pickedKind, typedText } from "../edit-draft"
import { failureWords } from "../entry-actions"
import { activityWhy, activityWords, byDay, excerpt, historyWords, storeNamer } from "../history"

const line = (action: MemoryLineWire["action"], extra: Partial<MemoryLineWire> = {}): MemoryLineWire => ({
  id: action, at: "2026-01-06T11:48:00.000Z", action, entryId: "one", store: "board:support", target: null, actor: null,
  sessionId: null, todoId: null, rule: null, detail: null, ...extra,
})
const name = storeNamer([{ id: "board:support", name: "Support" }, { id: "company", name: "Company" }])

describe("a line in words", () => {
  it("names a move's stores, and only those the viewer is told of", () => {
    const out = line("move", { target: "company", detail: { direction: "out" } })
    expect(historyWords(out, name)).toBe("moved it from Support to Company")
    // The line under the store it went to, for someone who may not read the one it left.
    const into = line("move", { target: "another store", detail: { direction: "in" } })
    expect(historyWords(into, name)).toBe("moved it to Support from another store")
    expect(activityWords(into, name)).toBe("moved an entry to Support from another store")
  })

  it("says what a refused request tried, never its text", () => {
    const write = line("refused", { target: "company", rule: "store_not_available", detail: { kind: "write" } })
    expect(activityWords(write, name)).toBe("tried to write to Company")
    expect(activityWhy(write, name)).toBe("That store was not available to them.")
    expect(activityWords(line("refused", { detail: { kind: "archive" } }), name)).toBe("tried to archive an entry")
    expect(activityWords(line("refused", { detail: { kind: "something new" } }), name)).toBe("tried to use memory")
  })

  it("tells a change of kind from a change of words", () => {
    expect(historyWords(line("edit", { detail: { before: "a", after: "a", kind: { before: "fact", after: "log" } } }), name))
      .toBe("changed it from a fact to a log")
    expect(historyWords(line("edit", { detail: { before: "a", after: "b" } }), name)).toBe("edited the text")
  })

  it("shows where two long texts differ, not their shared opening", () => {
    const before = "Nightly export: tenants with many shipments time out unless rows are streamed in pages of 1,000."
    expect(excerpt({ before, after: before.replace("1,000", "500") }, 2))
      .toEqual({ before: "… pages of 1,000.", after: "… pages of 500." })
    expect(excerpt({ before: "one two three four five", after: "one two six three four five" }, 1))
      .toEqual({ before: "… two three …", after: "… two six three …" })
    expect(excerpt({ before: "a b", after: "c d" }, 2)).toEqual({ before: "a b", after: "c d" })
  })

  it("files lines under their days", () => {
    const now = new Date(2026, 0, 7, 12)
    const at = (day: number) => line("write", { id: `${day}`, at: new Date(2026, 0, day, 9).toISOString() })
    expect(byDay([at(7), at(6), at(6), at(2)], now).map(({ day, lines }) => [day, lines.length]))
      .toEqual([["Today", 1], ["Yesterday", 2], ["2 Jan", 1]])
  })
})

describe("why a change did not happen", () => {
  it("does not say it failed when nobody can tell", () => {
    expect(failureWords({ type: "delete", version: 1 }, new TypeError("network"))).toBe("The gateway did not answer, so it may not have been deleted.")
    expect(failureWords({ type: "pin", pinned: false }, new MemoryApiError(502, "Bad gateway"))).toBe("The gateway did not answer, so it may not have been unpinned.")
    expect(failureWords({ type: "move", store: "company", storeName: "Company", version: 1 }, new MemoryApiError(409, "That department is archived.", "store_closed")))
      .toBe("It was not moved. That department is archived.")
  })
})

describe("an edit that is not saved", () => {
  const entry = { text: "read", kind: "fact" as const }

  it("clashes only when both changed the words to different ones", () => {
    const mine = typedText(NO_CHANGE, entry, "mine")
    expect(mergeEdit(mine, entry)).toMatchObject({ clash: false, patch: { text: "mine" } })
    expect(mergeEdit(mine, { text: "theirs", kind: "fact" })).toMatchObject({ clash: true, text: "mine" })
    expect(mergeEdit(mine, { text: "mine", kind: "fact" })).toMatchObject({ clash: false, patch: {} })
    // They changed the words and only the kind was picked here: theirs stay.
    expect(mergeEdit(pickedKind(NO_CHANGE, entry, "log"), { text: "theirs", kind: "fact" }))
      .toMatchObject({ clash: false, text: "theirs", patch: { kind: "log" } })
  })

  it("forgets what is typed back to what was read", () => {
    expect(typedText(typedText(NO_CHANGE, entry, "mine"), entry, "read")).toEqual(NO_CHANGE)
    // Typed back over words since changed by another, it is still a wish to put them back.
    const back = typedText(typedText(NO_CHANGE, entry, "mine"), { text: "theirs", kind: "fact" }, "read")
    expect(mergeEdit(back, { text: "theirs", kind: "fact" })).toMatchObject({ clash: true, text: "read" })
  })

  it("keeps only what was typed after a save was sent", () => {
    const sent = typedText(NO_CHANGE, entry, "mine")
    expect(leftAfter(sent, { text: "mine" }, { text: "mine", kind: "fact" })).toBeNull()
    const more = typedText(sent, entry, "mine, more")
    expect(leftAfter(more, { text: "mine" }, { text: "mine", kind: "fact" })).toEqual({ text: { was: "mine", now: "mine, more" }, kind: null })
  })
})
