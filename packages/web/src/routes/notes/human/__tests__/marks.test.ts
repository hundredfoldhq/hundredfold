import { beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import type { NoteChange } from "../api"
import { anything, byAgent, did, hadDone, inOrder, keepSeen, lastSeen, markStyles, runStarts, SEEN_MOST, seenUpTo, stopKey, stopWords, touched, unseen } from "../marks"

const NOW = Date.parse("2030-03-02T12:00:00.000Z")

const change = (id: string, more: Partial<NoteChange> = {}): NoteChange => ({
  id, by: "release-agent", agent: true, startedAt: "2030-03-02T11:00:00.000Z", endedAt: "2030-03-02T11:00:00.000Z",
  kind: "edit", blocks: [], things: [], undoneBy: null, undoable: true, version: null, ...more,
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

  it("is nothing from before a restore that stands", () => {
    const restore = change("r", { agent: false, by: "Ada Fox", kind: "restore" })
    expect(ids(unseen([change("a"), restore, change("b")], undefined, NOW))).toEqual(["b"])
    expect(ids(unseen([change("a"), { ...restore, undoneBy: "u" }, change("b")], undefined, NOW))).toEqual(["a", "b"])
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

const of = (changes: NoteChange[], all: NoteChange[] = changes) => {
  const doc = note()
  return touched(doc, changes, all, inOrder(doc))
}

describe("what was changed", () => {
  it("counts the lines that are there, in the order of the note, and those that are not", () => {
    const found = of([change("a", { blocks: ["card", "three", "gone"] }), change("b", { blocks: ["one", "three"] })])
    expect(found).toEqual({ lines: ["one", "three"], removed: 1, gone: 0, other: null })
    expect(did(found)).toBe("changed 2 lines, removed 1")
  })

  it("says so of a title, the canvas, and removals alone", () => {
    expect(did(of([change("a", { blocks: ["page"] })]))).toBe("changed the title")
    expect(did(of([change("a", { blocks: ["surface"] })]))).toBe("changed the canvas")
    expect(did(of([change("a", { blocks: ["x"] })]))).toBe("removed 1 line")
    expect(did(of([change("a", { blocks: ["one"] })]))).toBe("changed 1 line")
  })

  it("says the canvas, and no line, of what was made or moved there, of a change that says nothing of it", () => {
    const doc = note()
    const blocks = doc.getMap<Y.Map<unknown>>("blocks")
    const add = (id: string, flavour: string, parent: string, props: Record<string, unknown> = {}) => {
      blocks.set(id, new Y.Map<unknown>([["sys:flavour", flavour], ["sys:children", new Y.Array<string>()], ...Object.entries(props)]))
      ;(blocks.get(parent)!.get("sys:children") as Y.Array<string>).push([id])
    }
    add("frame", "affine:frame", "surface")
    add("picture", "affine:image", "surface")
    add("loose", "affine:note", "page", { "prop:displayMode": "edgeless" })
    add("empty", "affine:paragraph", "loose", { "prop:text": new Y.Text() })
    const said = (...named: string[]) => {
      const found = touched(doc, [change("a", { blocks: named, things: undefined })], [], inOrder(doc))
      return [did(found), found.lines]
    }
    const canvas = ["changed the canvas", []]
    expect(said("frame")).toEqual(canvas)
    expect(said("picture", "frame")).toEqual(canvas)
    // Moved, and then made with nothing written in it yet.
    expect(said("card")).toEqual(canvas)
    expect(said("loose", "empty")).toEqual(canvas)
    expect(said("frame", "card", "one")).toEqual(["changed 1 line", ["one"]])
    // A line written on a card is a line, and marked on it.
    ;(blocks.get("empty")!.get("prop:text") as Y.Text).insert(0, "on the card")
    expect(said("loose", "empty")).toEqual(["changed 1 line", ["empty"]])
  })

  it("counts no line for what a change says is none, gone or there", () => {
    const told = (blocks: string[], things: string[]) => did(of([change("a", { blocks, things })]))
    expect(told(["a-frame"], ["a-frame"])).toBe("changed the canvas")
    expect(told(["a-card", "its-line"], ["a-card", "its-line"])).toBe("changed the canvas")
    expect(told(["a-frame", "one"], ["a-frame"])).toBe("changed 1 line")
    expect(told(["a-frame", "a-line"], ["a-frame"])).toBe("removed 1 line")
    // An empty line of a card that stays is a line, though the card is on the canvas alone.
    const doc = note()
    doc.getMap<Y.Map<unknown>>("blocks").get("card")!.set("prop:displayMode", "edgeless")
    expect(touched(doc, [change("a", { blocks: ["card", "one"], things: ["card"] })], [], inOrder(doc)).lines).toEqual(["one"])
  })

  it("says no number of lines where a block is gone that an older change cannot be told of", () => {
    const old = change("a", { blocks: ["one", "x"], things: undefined })
    const doc = note()
    const found = touched(doc, [old], [old], inOrder(doc))
    expect(did(found)).toBe("changed the note")
    expect(did(found, true)).toBe("changed the note")
    expect(hadDone(doc, [old], inOrder(doc), false)).toBe("changed the note")
    expect(anything(found)).toBe(true)
    // Its lines that are there are still marked.
    expect(found.lines).toEqual(["one"])
    // A later change that names the block says what it is.
    expect(did(of([old, change("b", { blocks: ["x"], things: ["x"] })]))).toBe("changed 1 line")
  })

  it("does not lay a person's own removal on somebody else, asked of their change", () => {
    const mine = change("a", { agent: false, by: "Ada Fox", blocks: ["gone"] })
    expect(of([mine])).toMatchObject({ removed: 1, gone: 0 })
  })

  it("does not lay somebody else's removal on the agent", () => {
    const mine = change("a", { blocks: ["x", "card"] })
    const person = (more: Partial<NoteChange>) => change("p", { agent: false, by: "Ada Fox", blocks: ["x"], ...more })
    // Taken out by a change begun after the agent's.
    const after = of([mine], [mine, person({ startedAt: "2030-03-02T11:30:00.000Z", endedAt: null })])
    expect(after).toMatchObject({ removed: 0, gone: 0 })
    expect(anything(after)).toBe(false)
    // By one that was open across it, either may have.
    const across = of([mine], [person({ startedAt: "2030-03-02T10:59:00.000Z", endedAt: null }), mine])
    expect(across).toMatchObject({ removed: 0, gone: 1 })
    expect(did(across)).toBe("touched 1 line that is gone")
    // One that was over before it cannot have.
    expect(of([mine], [person({ startedAt: "2030-03-02T09:00:00.000Z", endedAt: "2030-03-02T09:05:00.000Z" }), mine])).toMatchObject({ removed: 1, gone: 0 })
    expect(did(of([change("a", { blocks: ["one", "x"] })], [person({ startedAt: "2030-03-02T10:59:00.000Z", endedAt: null }), change("a", { blocks: ["one", "x"] })]))).toBe("changed 1 line. 1 line it touched is gone")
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

describe("stopping", () => {
  const named = () => "Release agent"

  it("holds one named agent, or says that it holds every agent without a name", () => {
    expect(stopKey("release-agent")).toBe("release-agent")
    expect(stopWords("release-agent", named)).toMatchObject({ stop: "Stop Release agent", letBack: "Let Release agent back" })
    expect(stopKey("An agent")).toBe("@unnamed")
    expect(stopWords("@unnamed", named)).toMatchObject({ stop: "Stop unnamed agents", letBack: "Let unnamed agents back" })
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
