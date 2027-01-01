import { beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import type { NoteChange } from "../api"
import { byAgent, did, keepSeen, lastSeen, markStyles, runStarts, SEEN_MOST, seenUpTo, touched, unseen } from "../marks"

const NOW = Date.parse("2030-03-02T12:00:00.000Z")

const change = (id: string, more: Partial<NoteChange> = {}): NoteChange => ({
  id, by: "release-agent", agent: true, startedAt: "2030-03-02T11:00:00.000Z", endedAt: "2030-03-02T11:00:00.000Z",
  kind: "edit", blocks: [], undoneBy: null, undoable: true, version: null, ...more,
})

const ids = (changes: NoteChange[]) => changes.map((one) => one.id)

/** A page of three lines, the second with one under it. */
function note(): Y.Doc {
  const doc = new Y.Doc()
  const blocks = doc.getMap<Y.Map<unknown>>("blocks")
  const add = (id: string, flavour: string, children: string[] = []) => {
    const block = new Y.Map<unknown>()
    block.set("sys:flavour", flavour)
    block.set("sys:children", Y.Array.from(children))
    blocks.set(id, block)
  }
  add("card", "affine:note", ["one", "two", "three"])
  add("page", "affine:page", ["surface", "card"])
  add("surface", "affine:surface")
  add("one", "affine:paragraph")
  add("two", "affine:list", ["under"])
  add("under", "affine:list")
  add("three", "affine:paragraph")
  return doc
}

describe("which changes are new", () => {
  const changes = [
    change("a"),
    change("mine", { agent: false, by: "Ada Fox" }),
    change("b"),
    change("taken", { undoneBy: "u" }),
    change("made", { kind: "made" }),
    change("c"),
  ]

  it("is the agents' changes after the last one seen that are still in effect", () => {
    expect(ids(unseen(changes, "a", NOW))).toEqual(["b", "c"])
    expect(ids(unseen(changes, "c", NOW))).toEqual([])
  })

  it("with nothing remembered, or something no longer listed, is the last day's", () => {
    const old = change("old", { startedAt: "2030-03-01T11:00:00.000Z" })
    expect(ids(unseen([old, change("a")], undefined, NOW))).toEqual(["a"])
    expect(ids(unseen([old, change("a")], "gone", NOW))).toEqual(["a"])
  })

  it("remembers no further than the first change still to be seen", () => {
    expect(seenUpTo(changes, new Set())).toBe("c")
    expect(seenUpTo(changes, new Set(["c"]))).toBe("made")
    expect(seenUpTo(changes, new Set(["a"]))).toBeUndefined()
  })

  it("has one entry for each agent", () => {
    const found = byAgent([change("a"), change("b", { by: "other" }), change("c")])
    expect(found.map((one) => [one.agent, ids(one.changes)])).toEqual([["release-agent", ["a", "c"]], ["other", ["b"]]])
  })
})

describe("what was changed", () => {
  it("counts the lines that are there, in the order of the note, and those that are not", () => {
    const found = touched(note(), [change("a", { blocks: ["card", "three", "gone"] }), change("b", { blocks: ["one", "three"] })])
    expect(found).toEqual({ lines: ["one", "three"], removed: 1, other: null })
    expect(did(found)).toBe("changed 2 lines, removed 1")
  })

  it("says so of a title, the canvas, and removals alone", () => {
    expect(did(touched(note(), [change("a", { blocks: ["page"] })]))).toBe("changed the title")
    expect(did(touched(note(), [change("a", { blocks: ["surface"] })]))).toBe("changed the canvas")
    expect(did(touched(note(), [change("a", { blocks: ["x"] })]))).toBe("removed 1 line")
    expect(did(touched(note(), [change("a", { blocks: ["one"] })]))).toBe("changed 1 line")
  })

  it("puts the agent's picture beside the first of each run", () => {
    expect(runStarts(["one", "two", "under", "three"], new Set(["one", "two", "three"]))).toEqual(["one", "three"])
    // happy-dom has no CSS.escape.
    vi.stubGlobal("CSS", { escape: (value: string) => value })
    const styles = markStyles("n1", ["one", "two"], [{ ids: ["one", "two"], emoji: "🚢" }, { ids: [], emoji: "x" }])
    expect(styles).toContain('[data-note-tab="n1"] .human-note [data-block-id="one"]::after{content:"🚢"')
    expect(styles).not.toContain('[data-block-id="two"]::after')
    expect(styles).not.toContain('content:"x"')
    vi.unstubAllGlobals()
  })
})

describe("what the browser remembers", () => {
  beforeEach(() => { localStorage.clear() })

  it("is one change id for each reader and note, the oldest dropped", () => {
    keepSeen("ada", "n0", "first")
    for (let index = 1; index <= SEEN_MOST; index++) keepSeen("ada", `n${index}`, "c")
    expect(lastSeen("ada", "n0")).toBeUndefined()
    expect(lastSeen("ada", "n1")).toBe("c")
    expect(lastSeen("bo", "n1")).toBeUndefined()
    expect(Object.keys(JSON.parse(localStorage.getItem("hundredfold:notes-seen")!))).toHaveLength(SEEN_MOST)
  })

  it("does without storage that fails or holds something else", () => {
    localStorage.setItem("hundredfold:notes-seen", "not json")
    expect(lastSeen("ada", "n1")).toBeUndefined()
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full") })
    expect(() => keepSeen("ada", "n1", "c")).not.toThrow()
    full.mockRestore()
  })
})
